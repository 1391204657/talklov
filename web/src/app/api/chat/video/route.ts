import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServer } from "@/lib/supabase/server";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { makePlayableMp4 } from "@/lib/playableVideo";

function videoExt(contentType: string): string {
  if (contentType === "video/webm") return "webm";
  if (contentType === "video/quicktime") return "mov";
  if (contentType === "video/3gpp") return "3gp";
  return "mp4";
}

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

const BUCKET = "chat-media";
const MAX_BYTES = 50 * 1024 * 1024;
const MAX_SEC = 30;

const ALLOWED_TYPES = new Set([
  "video/mp4",
  "video/webm",
  "video/quicktime",
  "video/3gpp",
]);

function isBucketMissingError(err: {
  message?: string;
  statusCode?: string | number;
}): boolean {
  const msg = (err.message || "").toLowerCase();
  return (
    String(err.statusCode ?? "") === "404" ||
    msg.includes("bucket not found") ||
    msg.includes("does not exist")
  );
}

function isSchemaNotMigratedError(err: {
  code?: string;
  message?: string;
} | null): boolean {
  if (!err) return false;
  const code = String(err.code || "");
  const msg = (err.message || "").toLowerCase();
  return (
    code === "23514" ||
    code === "42703" ||
    code === "PGRST204" ||
    msg.includes("media_url") ||
    msg.includes("messages_kind_check")
  );
}

async function ensureBucket(
  admin: NonNullable<ReturnType<typeof getSupabaseAdmin>>
) {
  const { data: buckets } = await admin.storage.listBuckets();
  const existing = buckets?.find((b) => b.name === BUCKET);
  if (!existing) {
    const { error } = await admin.storage.createBucket(BUCKET, {
      public: true,
      fileSizeLimit: MAX_BYTES,
    });
    if (error && !error.message.toLowerCase().includes("already exists")) {
      throw new Error(error.message);
    }
    return;
  }
  await admin.storage.updateBucket(BUCKET, {
    public: true,
    fileSizeLimit: MAX_BYTES,
  });
}

async function requireConversation(
  admin: NonNullable<ReturnType<typeof getSupabaseAdmin>>,
  conversationId: string,
  userId: string
) {
  const { data: conv, error } = await admin
    .from("conversations")
    .select("id, initiator_id, recipient_id, status")
    .eq("id", conversationId)
    .maybeSingle();
  if (error || !conv) return { error: "会话不存在", status: 404 as const };
  if (conv.initiator_id !== userId && conv.recipient_id !== userId) {
    return { error: "无权在此会话发送消息", status: 403 as const };
  }
  if (conv.status !== "accepted") {
    return { error: "对方接受打招呼后才能发送视频", status: 403 as const };
  }
  return { conv };
}

/**
 * Sign a direct-to-storage upload, then persist the chat row.
 * The video bytes never pass through Vercel, so a 4s phone clip is not
 * blocked by the serverless request-size limit.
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

    let body: {
      step?: string;
      conversationId?: string;
      contentType?: string;
      size?: number;
      durationSec?: number;
      path?: string;
    } = {};
    try {
      body = (await req.json()) as typeof body;
    } catch {
      return NextResponse.json({ error: "无效的视频请求" }, { status: 400 });
    }

    const conversationId = String(body.conversationId || "").trim();
    if (!conversationId) {
      return NextResponse.json({ error: "缺少会话 ID" }, { status: 400 });
    }
    const gate = await requireConversation(admin, conversationId, user.id);
    if ("error" in gate) {
      return NextResponse.json({ error: gate.error }, { status: gate.status });
    }

    const durationSec = Number(body.durationSec || 1);
    const duration = Number.isFinite(durationSec)
      ? Math.min(MAX_SEC, Math.max(1, Math.round(durationSec)))
      : 1;

    if (body.step === "sign") {
      const contentType = String(body.contentType || "").split(";")[0].trim().toLowerCase();
      const size = Number(body.size || 0);
      if (!ALLOWED_TYPES.has(contentType)) {
        return NextResponse.json({ error: "不支持的视频格式" }, { status: 400 });
      }
      if (!Number.isFinite(size) || size < 32 || size > MAX_BYTES) {
        return NextResponse.json(
          { error: "视频请控制在 50MB 以内" },
          { status: 413 }
        );
      }
      if (duration > MAX_SEC) {
        return NextResponse.json({ error: "视频请控制在 30 秒以内" }, { status: 400 });
      }

      try {
        await ensureBucket(admin);
      } catch (e) {
        console.error("[api/chat/video] bucket", e);
        return NextResponse.json({ error: "视频存储初始化失败" }, { status: 500 });
      }

      const path = `${conversationId}/${user.id}/${Date.now()}_${randomUUID().slice(0, 8)}.${videoExt(contentType)}`;
      const { data, error } = await admin.storage
        .from(BUCKET)
        .createSignedUploadUrl(path);
      if (error || !data?.signedUrl) {
        console.error("[api/chat/video] sign", error?.message);
        return NextResponse.json({ error: "视频上传准备失败" }, { status: 500 });
      }
      return NextResponse.json({
        ok: true,
        path,
        signedUrl: data.signedUrl,
        token: data.token,
      });
    }

    if (body.step === "complete") {
      const path = String(body.path || "").trim();
      const prefix = `${conversationId}/${user.id}/`;
      if (!path.startsWith(prefix) || path.includes("..")) {
        return NextResponse.json({ error: "无效的视频路径" }, { status: 400 });
      }

      const { data: signed, error: existErr } = await admin.storage
        .from(BUCKET)
        .createSignedUrl(path, 30);
      if (existErr || !signed?.signedUrl) {
        return NextResponse.json({ error: "视频还没上传完成，请重试" }, { status: 400 });
      }

      let storedPath = path;
      const downloaded = await admin.storage.from(BUCKET).download(path);
      if (downloaded.error || !downloaded.data) {
        console.error("[api/chat/video] remux download", downloaded.error?.message);
      } else {
        const raw = new Uint8Array(await downloaded.data.arrayBuffer());
        const playable = makePlayableMp4(raw);
        if (playable.changed) {
          const playPath = path.replace(/\.[a-z0-9]+$/i, "") + ".play.mp4";
          const copy = new Uint8Array(playable.bytes.byteLength);
          copy.set(playable.bytes);
          const uploadedPlayable = await admin.storage.from(BUCKET).upload(playPath, copy, {
            contentType: "video/mp4",
            upsert: true,
          });
          if (uploadedPlayable.error) {
            console.error("[api/chat/video] remux upload", uploadedPlayable.error.message);
          } else {
            storedPath = playPath;
          }
        }
      }

      const { data: pub } = admin.storage.from(BUCKET).getPublicUrl(storedPath);
      const videoUrl = pub.publicUrl;

      let { data: inserted, error: insertErr } = await admin
        .from("messages")
        .insert({
          conversation_id: conversationId,
          sender_id: user.id,
          kind: "video",
          content: "[视频]",
          media_url: videoUrl,
          duration_sec: duration,
        })
        .select("*")
        .single();

      if (insertErr && isSchemaNotMigratedError(insertErr)) {
        const fallback = await admin
          .from("messages")
          .insert({
            conversation_id: conversationId,
            sender_id: user.id,
            kind: "text",
            content: "[视频]",
            audio_url: videoUrl,
            duration_sec: duration,
          })
          .select("*")
          .single();
        inserted = fallback.data;
        insertErr = fallback.error;
      }

      if (insertErr || !inserted) {
        console.error("[api/chat/video] insert", insertErr?.message);
        return NextResponse.json({ error: "视频保存失败，请重试" }, { status: 500 });
      }
      return NextResponse.json({ ok: true, message: inserted });
    }

    return NextResponse.json({ error: "无效的视频请求" }, { status: 400 });
  } catch (err) {
    console.error("[api/chat/video] unexpected:", err);
    return NextResponse.json({ error: "视频发送失败，请重试" }, { status: 500 });
  }
}
