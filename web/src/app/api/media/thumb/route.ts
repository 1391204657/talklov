import { NextRequest, NextResponse } from "next/server";
import sharp from "sharp";
import { SUPABASE_URL } from "@/lib/supabase/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_HOST_SUFFIXES = [
  ".supabase.co",
  ".supabase.in",
  ".storage.googleapis.com",
];

const MAX_BYTES = 8 * 1024 * 1024;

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

function clampWidth(raw: string | null): number {
  const n = Number(raw || 480);
  if (!Number.isFinite(n)) return 480;
  return Math.min(720, Math.max(96, Math.round(n)));
}

export async function GET(req: NextRequest) {
  const raw = req.nextUrl.searchParams.get("u") || "";
  const target = isAllowedUrl(raw);
  if (!target) {
    return NextResponse.json({ error: "Invalid media URL" }, { status: 400 });
  }
  const width = clampWidth(req.nextUrl.searchParams.get("w"));

  try {
    const upstream = await fetch(target.toString(), {
      headers: { Accept: "image/*" },
      cache: "force-cache",
      next: { revalidate: 86400 },
      signal: AbortSignal.timeout(12_000),
      redirect: "follow",
    });
    if (!isAllowedUrl(upstream.url)) {
      return NextResponse.json({ error: "Invalid media URL" }, { status: 400 });
    }
    if (!upstream.ok) {
      return NextResponse.json(
        { error: `Upstream ${upstream.status}` },
        { status: 502 }
      );
    }
    const buf = Buffer.from(await upstream.arrayBuffer());
    if (buf.byteLength === 0 || buf.byteLength > MAX_BYTES) {
      return NextResponse.json({ error: "Image too large" }, { status: 413 });
    }

    const out = await sharp(buf, { failOn: "none" })
      .rotate()
      .resize({ width, withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer();

    return new NextResponse(new Uint8Array(out), {
      status: 200,
      headers: {
        "Content-Type": "image/webp",
        "Cache-Control":
          "public, max-age=86400, s-maxage=604800, stale-while-revalidate=2592000",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Thumb failed";
    console.warn("[api/media/thumb]", e);
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
