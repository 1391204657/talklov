import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServer } from "@/lib/supabase/server";
import { getSupabaseAdmin } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 30;

const BUCKET = "chat-voice";
const MAX_BYTES = 4_200_000;

function resolveAudioFormat(
  rawType: string,
  fileName: string
): { ext: string; contentType: string } | null {
  const base = rawType.split(";")[0]?.trim().toLowerCase() || "";
  if (base === "audio/mp4" || base === "audio/m4a" || base === "audio/x-m4a") {
    return { ext: "m4a", contentType: "audio/mp4" };
  }
  if (base === "audio/aac") return { ext: "aac", contentType: "audio/aac" };
  if (base === "audio/webm") return { ext: "webm", contentType: "audio/webm" };
  if (base === "audio/ogg") return { ext: "ogg", contentType: "audio/ogg" };
  if (base === "audio/mpeg" || base === "audio/mp3") {
    return { ext: "mp3", contentType: "audio/mpeg" };
  }
  if (base === "audio/wav" || base === "audio/x-wav") {
    return { ext: "wav", contentType: "audio/wav" };
  }
  if (!base || base === "application/octet-stream") {
    if (/\.(m4a|mp4)$/i.test(fileName)) {
      return { ext: "m4a", contentType: "audio/mp4" };
    }
    return { ext: "webm", contentType: "audio/webm" };
  }
  return null;
}

function isBucketMissingError(err: { message?: string; statusCode?: string | number }): boolean {
  const msg = (err.message || "").toLowerCase();
  return (
    String(err.statusCode ?? "") === "404" ||
    msg.includes("bucket not found") ||
    msg.includes("does not exist")
  );
}

/**
 * Upload a recorded voice clip to Supabase Storage and insert the corresponding
 * `messages` row server-side so both participants receive it reliably via Realtime.
 */
export async function POST(req: NextRequest) {
  try {
    const sb = await getSupabaseServer();
    const admin = getSupabaseAdmin();
    if (!sb || !admin) {
      return NextResponse.json({ error: "服务未配置，请稍后重试" }, { status: 503 });
    }

    const {
      data: { user },
    } = await sb.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: "请先登录" }, { status: 401 });
    }

    let form: FormData;
    try {
      form = await req.formData();
    } catch {
      return NextResponse.json({ error: "无效的语音上传请求" }, { status: 400 });
    }

    const file = form.get("file");
    const conversationId = String(form.get("conversationId") || "").trim();
    const rawDuration = Number(form.get("durationSec") || 1);
    const durationSec = Number.isFinite(rawDuration)
      ? Math.min(600, Math.max(1, Math.round(rawDuration)))
      : 1;

    if (!conversationId) {
      return NextResponse.json({ error: "缺少会话 ID" }, { status: 400 });
    }
    if (!(file instanceof Blob) || file.size === 0) {
      return NextResponse.json({ error: "语音内容为空，请重录" }, { status: 400 });
    }
    if (file.size > MAX_BYTES) {
      return NextResponse.json({ error: "语音文件过大，请录短一点再试" }, { status: 413 });
    }

    const fileName = file instanceof File ? file.name : "";
    const format = resolveAudioFormat(file.type || "", fileName);
    if (!format) {
      return NextResponse.json({ error: "不支持的语音格式" }, { status: 400 });
    }

    const { data: conv, error: convErr } = await admin
      .from("conversations")
      .select("id, initiator_id, recipient_id, status")
      .eq("id", conversationId)
      .maybeSingle();

    if (convErr || !conv) {
      return NextResponse.json({ error: "会话不存在" }, { status: 404 });
    }
    const isParticipant =
      conv.initiator_id === user.id || conv.recipient_id === user.id;
    if (!isParticipant) {
      return NextResponse.json({ error: "无权在此会话发送消息" }, { status: 403 });
    }
    if (conv.status !== "accepted") {
      return NextResponse.json(
        { error: "对方接受打招呼后才能发送语音" },
        { status: 403 }
      );
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    const path = `${conversationId}/${user.id}/${Date.now()}_${randomUUID().slice(0, 8)}.${format.ext}`;

    let { error: uploadErr } = await admin.storage
      .from(BUCKET)
      .upload(path, bytes, { contentType: format.contentType, upsert: false });

    if (uploadErr && isBucketMissingError(uploadErr)) {
      const { error: createErr } = await admin.storage.createBucket(BUCKET, {
        public: true,
        fileSizeLimit: 10 * 1024 * 1024,
      });
      if (createErr && !createErr.message.toLowerCase().includes("already exists")) {
        console.error("[api/chat/voice] createBucket failed:", createErr.message);
        return NextResponse.json({ error: "语音存储初始化失败" }, { status: 500 });
      }
      const retry = await admin.storage
        .from(BUCKET)
        .upload(path, bytes, { contentType: format.contentType, upsert: false });
      uploadErr = retry.error;
    }

    if (uploadErr) {
      console.error("[api/chat/voice] upload failed:", uploadErr.message);
      return NextResponse.json({ error: "语音上传失败，请重试" }, { status: 500 });
    }

    const { data: pub } = admin.storage.from(BUCKET).getPublicUrl(path);
    const audioUrl = pub.publicUrl;

    const { data: inserted, error: insertErr } = await admin
      .from("messages")
      .insert({
        conversation_id: conversationId,
        sender_id: user.id,
        kind: "voice",
        content: "[语音消息]",
        audio_url: audioUrl,
        duration_sec: durationSec,
      })
      .select("*")
      .single();

    if (insertErr || !inserted) {
      console.error("[api/chat/voice] insert failed:", insertErr?.message);
      await admin.storage.from(BUCKET).remove([path]).catch(() => {});
      return NextResponse.json({ error: "语音保存失败，请重试" }, { status: 500 });
    }

    return NextResponse.json({ ok: true, message: inserted });
  } catch (err) {
    console.error("[api/chat/voice] unexpected:", err);
    return NextResponse.json({ error: "语音发送失败，请重试" }, { status: 500 });
  }
}
