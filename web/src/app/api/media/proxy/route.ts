import { NextRequest, NextResponse } from "next/server";
import { SUPABASE_URL } from "@/lib/supabase/config";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const ALLOWED_HOST_SUFFIXES = [
  ".supabase.co",
  ".supabase.in",
  ".storage.googleapis.com",
];

function isAllowedUrl(raw: string): URL | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:") return null;
    const host = u.hostname.toLowerCase();
    const ok =
      ALLOWED_HOST_SUFFIXES.some((s) => host.endsWith(s)) ||
      (SUPABASE_URL
        ? host === new URL(SUPABASE_URL).hostname.toLowerCase()
        : false);
    return ok ? u : null;
  } catch {
    return null;
  }
}

/**
 * Proxy remote media (esp. Supabase Storage) through talklov.com.
 * Same path for every region; helps when direct storage is slow/flaky.
 */
export async function GET(req: NextRequest) {
  return proxy(req);
}

export async function HEAD(req: NextRequest) {
  const res = await proxy(req);
  return new NextResponse(null, { status: res.status, headers: res.headers });
}

async function proxy(req: NextRequest) {
  const raw = req.nextUrl.searchParams.get("u") || "";
  const target = isAllowedUrl(raw);
  if (!target) {
    return NextResponse.json({ error: "Invalid media URL" }, { status: 400 });
  }

  const range = req.headers.get("range");
  const reqHeaders: Record<string, string> = {
    Accept: "image/*,audio/*,*/*",
  };
  if (range) reqHeaders.Range = range;

  try {
    const upstream = await fetch(target.toString(), {
      headers: reqHeaders,
      ...(range
        ? { cache: "no-store" as const }
        : { cache: "force-cache" as const, next: { revalidate: 86400 } }),
      signal: AbortSignal.timeout(15_000),
    });
    if ((!upstream.ok && upstream.status !== 206) || !upstream.body) {
      return NextResponse.json(
        { error: `Upstream ${upstream.status}` },
        { status: 502 }
      );
    }
    const contentType =
      upstream.headers.get("content-type") || "application/octet-stream";
    const headers: Record<string, string> = {
      "Content-Type": contentType,
      "Cache-Control":
        "public, max-age=86400, s-maxage=604800, stale-while-revalidate=2592000",
      "X-Content-Type-Options": "nosniff",
      "Accept-Ranges": upstream.headers.get("accept-ranges") || "bytes",
    };
    const contentLength = upstream.headers.get("content-length");
    if (contentLength) headers["Content-Length"] = contentLength;
    const contentRange = upstream.headers.get("content-range");
    if (contentRange) headers["Content-Range"] = contentRange;

    return new NextResponse(upstream.body, {
      status: upstream.status,
      headers,
    });
  } catch (e) {
    console.warn("[api/media/proxy]", e);
    return NextResponse.json({ error: "Proxy failed" }, { status: 502 });
  }
}
