import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServer } from "@/lib/supabase/server";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { SUPABASE_URL } from "@/lib/supabase/config";
import { makePlayableMp4 } from "@/lib/playableVideo";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

const BUCKET = "chat-media";
const PATH_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[^/]+$/i;

function chatMediaPath(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:") return null;
    const host = url.hostname.toLowerCase();
    const expected = SUPABASE_URL ? new URL(SUPABASE_URL).hostname.toLowerCase() : "";
    if (expected && host !== expected && !host.endsWith(".supabase.co")) return null;
    const marker = `/storage/v1/object/public/${BUCKET}/`;
    const at = url.pathname.indexOf(marker);
    if (at < 0) return null;
    const path = decodeURIComponent(url.pathname.slice(at + marker.length));
    if (!PATH_RE.test(path) || path.includes("..")) return null;
    return path;
  } catch {
    return null;
  }
}

function playPathFor(path: string): string {
  if (path.toLowerCase().endsWith(".play.mp4")) return path;
  return path.replace(/\.[a-z0-9]+$/i, "") + ".play.mp4";
}

/**
 * Return a normal storage URL whose AAC track Edge can play.
 * The chat player must not switch to a blob URL: Android Edge often
 * drops AAC audio from blob: sources.
 */
export async function GET(req: NextRequest) {
  try {
    const sb = await getSupabaseServer();
    const admin = getSupabaseAdmin();
    if (!sb || !admin) {
      return NextResponse.json({ error: "服务未配置" }, { status: 503 });
    }
    const {
      data: { user },
    } = await sb.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: "请先登录" }, { status: 401 });
    }

    const raw = req.nextUrl.searchParams.get("u") || "";
    const path = chatMediaPath(raw);
    if (!path) {
      return NextResponse.json({ error: "无效的视频地址" }, { status: 400 });
    }

    const conversationId = path.split("/")[0];
    const { data: conv } = await admin
      .from("conversations")
      .select("id, initiator_id, recipient_id")
      .eq("id", conversationId)
      .maybeSingle();
    if (!conv || (conv.initiator_id !== user.id && conv.recipient_id !== user.id)) {
      return NextResponse.json({ error: "无权播放此视频" }, { status: 403 });
    }

    const playPath = playPathFor(path);
    const { data: pub } = admin.storage.from(BUCKET).getPublicUrl(playPath);
    const playUrl = pub.publicUrl;

    let sourcePath = path;
    let downloaded = await admin.storage.from(BUCKET).download(path);
    if (path !== playPath) {
      const existingPlay = await admin.storage.from(BUCKET).download(playPath);
      if (existingPlay.data) {
        sourcePath = playPath;
        downloaded = existingPlay;
      }
    }

    if (!downloaded.data) {
      const { data: original } = admin.storage.from(BUCKET).getPublicUrl(path);
      return NextResponse.json({ ok: true, url: original.publicUrl });
    }

    const rawBytes = new Uint8Array(await downloaded.data.arrayBuffer());
    const playable = makePlayableMp4(rawBytes);
    if (!playable.changed) {
      const readyPath = sourcePath === playPath ? playPath : path;
      const { data: ready } = admin.storage.from(BUCKET).getPublicUrl(readyPath);
      return NextResponse.json({ ok: true, url: ready.publicUrl });
    }

    const copy = new Uint8Array(playable.bytes.byteLength);
    copy.set(playable.bytes);
    const uploaded = await admin.storage.from(BUCKET).upload(playPath, copy, {
      contentType: "video/mp4",
      upsert: true,
    });
    if (uploaded.error) {
      console.error("[api/media/playable] upload", uploaded.error.message);
      const { data: original } = admin.storage.from(BUCKET).getPublicUrl(path);
      return NextResponse.json({ ok: true, url: original.publicUrl });
    }
    return NextResponse.json({ ok: true, url: playUrl });
  } catch (err) {
    console.error("[api/media/playable]", err);
    return NextResponse.json({ error: "视频准备失败" }, { status: 500 });
  }
}
