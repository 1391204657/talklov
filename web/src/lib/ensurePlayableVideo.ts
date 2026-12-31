import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { SUPABASE_URL } from "@/lib/supabase/config";
import { makePlayableMp4 } from "@/lib/playableVideo";

const BUCKET = "chat-media";
const PATH_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[^/]+$/i;

export function chatMediaPath(raw: string): string | null {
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

export async function ensurePlayableVideoUrl(
  raw: string,
  userId: string
): Promise<{ url: string } | { error: string; status: number }> {
  const admin = getSupabaseAdmin();
  if (!admin) return { error: "服务未配置", status: 503 };

  const path = chatMediaPath(raw);
  if (!path) return { error: "无效的视频地址", status: 400 };

  const conversationId = path.split("/")[0];
  const { data: conv } = await admin
    .from("conversations")
    .select("id, initiator_id, recipient_id")
    .eq("id", conversationId)
    .maybeSingle();
  if (!conv || (conv.initiator_id !== userId && conv.recipient_id !== userId)) {
    return { error: "无权播放此视频", status: 403 };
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
    return { url: original.publicUrl };
  }

  const rawBytes = new Uint8Array(await downloaded.data.arrayBuffer());
  const playable = makePlayableMp4(rawBytes);
  if (!playable.changed) {
    const readyPath = sourcePath === playPath ? playPath : path;
    const { data: ready } = admin.storage.from(BUCKET).getPublicUrl(readyPath);
    return { url: ready.publicUrl };
  }

  const copy = new Uint8Array(playable.bytes.byteLength);
  copy.set(playable.bytes);
  const uploaded = await admin.storage.from(BUCKET).upload(playPath, copy, {
    contentType: "video/mp4",
    upsert: true,
  });
  if (uploaded.error) {
    console.error("[ensurePlayableVideo] upload", uploaded.error.message);
    const { data: original } = admin.storage.from(BUCKET).getPublicUrl(path);
    return { url: original.publicUrl };
  }
  return { url: playUrl };
}
