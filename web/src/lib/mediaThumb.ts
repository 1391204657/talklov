/** Same-origin thumbnails for list/card photos. Full profile views keep the original. */

const LOCAL_AVATAR = /^\/avatars\/([a-z0-9]+)-([123])\.(?:jpe?g|png|webp)$/i;

function remoteThumb(url: string, width: number): string | null {
  try {
    const host = new URL(url).hostname.toLowerCase();
    const ok =
      host.endsWith(".supabase.co") ||
      host.endsWith(".supabase.in") ||
      host.endsWith(".storage.googleapis.com");
    if (!ok) return null;
    return `/api/media/thumb?u=${encodeURIComponent(url)}&w=${width}`;
  } catch {
    return null;
  }
}

/** Return a smaller URL when one exists; otherwise the original. */
export function thumbUrl(url: string | null | undefined, width = 480): string {
  if (!url) return "";
  const local = url.match(LOCAL_AVATAR);
  if (local) return `/avatars/thumbs/${local[1]}-${local[2]}.webp`;

  if (url.startsWith("/api/media/proxy?")) {
    try {
      const inner = new URL(url, "https://talklov.com").searchParams.get("u");
      if (inner) return thumbUrl(inner, width) || url;
    } catch {
      return url;
    }
  }

  if (url.startsWith("https://")) {
    return remoteThumb(url, width) ?? url;
  }
  return url;
}
