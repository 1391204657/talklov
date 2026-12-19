/**
 * Optional same-origin media proxy for Supabase Storage URLs.
 * Set NEXT_PUBLIC_PROXY_MEDIA=1 in Vercel once a CDN (e.g. EdgeOne) sits in front
 * of talklov.com so avatars, chat images, and voice clips all ride the CDN route.
 */
const PROXY_ENABLED = process.env.NEXT_PUBLIC_PROXY_MEDIA === "1";

export function needsMediaProxy(url: string | null | undefined): boolean {
  if (!PROXY_ENABLED || !url) return false;
  if (!url.startsWith("https://")) return false;
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host.endsWith(".supabase.co") || host.endsWith(".supabase.in");
  } catch {
    return false;
  }
}

export function proxiedMediaUrl(url: string | null | undefined): string {
  if (!url) return "";
  return needsMediaProxy(url)
    ? `/api/media/proxy?u=${encodeURIComponent(url)}`
    : url;
}

export function proxiedMediaList(urls: string[] | null | undefined): string[] {
  if (!urls?.length) return [];
  return urls.filter(Boolean).map((u) => proxiedMediaUrl(u));
}
