import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServer } from "@/lib/supabase/server";
import { getSupabaseAdmin } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 30;

const BUCKET = "chat-media";
const MAX_BYTES = 4_200_000;

function parseImageDataUrl(
  dataUrl: string
): { bytes: Uint8Array; ext: string; contentType: string } | null {
  const m = /^data:(image\/(?:jpeg|jpg|png|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i.exec(
    dataUrl.trim()
  );
  if (!m) return null;
  const rawType = m[1].toLowerCase();
  const contentType = rawType === "image/jpg" ? "image/jpeg" : rawType;
  const ext =
    contentType === "image/png"
      ? "png"
      : contentType === "image/webp"
        ? "webp"
        : contentType === "image/gif"
          ? "gif"
          : "jpg";
  const bin = Buffer.from(m[2].replace(/\s+/g, ""), "base64");
  if (bin.length < 32 || bin.length > MAX_BYTES) return null;
  return { bytes: new Uint8Array(bin), ext, contentType };
}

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

/**
 * Upload a compressed chat photo to Supabase Storage and persist the message row
 * so both participants see it reliably (and after reloading the chat).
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

    let body: { conversationId?: string; imageDataUrl?: string } = {};
    try {
      body = (await req.json()) as { conversationId?: string; imageDataUrl?: string };
    } catch {
      return NextResponse.json({ error: "无效的图片请求" }, { status: 400 });
    }

    const conversationId = String(body.conversationId || "").trim();
    const imageDataUrl = String(body.imageDataUrl || "");
    if (!conversationId) {
      return NextResponse.json({ error: "缺少会话 ID" }, { status: 400 });
    }
    const parsed = parseImageDataUrl(imageDataUrl);
    if (!parsed) {
      return NextResponse.json(
        { error: "图片格式不支持或超过 4MB，请换一张再试" },
        { status: 400 }
      );
    }

    const { data: conv, error: convErr } = await admin
      .from("conversations")
      .select("id, initiator_id, recipient_id, status")
      .eq("id", conversationId)
      .maybeSingle();

    if (convErr || !conv) {
      return NextResponse.json({ error: "会话不存在" }, { status: 404 });
    }
    if (conv.initiator_id !== user.id && conv.recipient_id !== user.id) {
      return NextResponse.json({ error: "无权在此会话发送消息" }, { status: 403 });
    }
    if (conv.status !== "accepted") {
      return NextResponse.json(
        { error: "对方接受打招呼后才能发送图片" },
        { status: 403 }
      );
    }

    const path = `${conversationId}/${user.id}/${Date.now()}_${randomUUID().slice(0, 8)}.${parsed.ext}`;

    let { error: uploadErr } = await admin.storage
      .from(BUCKET)
      .upload(path, parsed.bytes, { contentType: parsed.contentType, upsert: false });

    if (uploadErr && isBucketMissingError(uploadErr)) {
      const { error: createErr } = await admin.storage.createBucket(BUCKET, {
        public: true,
        fileSizeLimit: 10 * 1024 * 1024,
      });
      if (createErr && !createErr.message.toLowerCase().includes("already exists")) {
        console.error("[api/chat/image] createBucket failed:", createErr.message);
        return NextResponse.json({ error: "图片存储初始化失败" }, { status: 500 });
      }
      const retry = await admin.storage
        .from(BUCKET)
        .upload(path, parsed.bytes, { contentType: parsed.contentType, upsert: false });
      uploadErr = retry.error;
    }

    if (uploadErr) {
      console.error("[api/chat/image] upload failed:", uploadErr.message);
      return NextResponse.json({ error: "图片上传失败，请重试" }, { status: 500 });
    }

    const { data: pub } = admin.storage.from(BUCKET).getPublicUrl(path);
    const imageUrl = pub.publicUrl;

    // Prefer native kind='image' + media_url (after migrate_chat_images.sql).
    // Fall back to kind='text' + audio_url carrying the image URL until migrated
    // so image sending works immediately without manual SQL first.
    let { data: inserted, error: insertErr } = await admin
      .from("messages")
      .insert({
        conversation_id: conversationId,
        sender_id: user.id,
        kind: "image",
        content: "[图片]",
        media_url: imageUrl,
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
          content: "[图片]",
          audio_url: imageUrl,
        })
        .select("*")
        .single();
      inserted = fallback.data;
      insertErr = fallback.error;
    }

    if (insertErr || !inserted) {
      console.error("[api/chat/image] insert failed:", insertErr?.message);
      await admin.storage.from(BUCKET).remove([path]).catch(() => {});
      return NextResponse.json({ error: "图片保存失败，请重试" }, { status: 500 });
    }

    return NextResponse.json({ ok: true, message: inserted });
  } catch (err) {
    console.error("[api/chat/image] unexpected:", err);
    return NextResponse.json({ error: "图片发送失败，请重试" }, { status: 500 });
  }
}
