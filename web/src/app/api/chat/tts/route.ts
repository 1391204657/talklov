import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServer } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 30;

function getTtsConfig(): { apiKey: string; baseUrl: string; model: string; voice: string } | null {
  const ttsKey = process.env.TTS_API_KEY?.trim();
  const ttsBase = (process.env.TTS_BASE_URL || "https://api.openai.com/v1")
    .trim()
    .replace(/\/+$/, "");
  if (ttsKey) {
    return {
      apiKey: ttsKey,
      baseUrl: ttsBase,
      model: process.env.TTS_MODEL?.trim() || "tts-1",
      voice: process.env.TTS_VOICE?.trim() || "nova",
    };
  }
  const aiKey = process.env.AI_API_KEY?.trim();
  const aiBase = (process.env.AI_BASE_URL || "https://api.openai.com/v1")
    .trim()
    .replace(/\/+$/, "");
  if (aiKey && aiBase.includes("openai.com")) {
    return {
      apiKey: aiKey,
      baseUrl: aiBase,
      model: process.env.TTS_MODEL?.trim() || "tts-1",
      voice: process.env.TTS_VOICE?.trim() || "nova",
    };
  }
  return null;
}

/**
 * Server-side TTS returning audio/mpeg so iOS Safari / standalone PWA can play
 * via <audio> (Playback session, audible even when the iPhone silent switch is on).
 *
 * GET /api/chat/tts?mode=status -> { enabled: boolean }
 * GET /api/chat/tts?text=...    -> audio/mpeg (authenticated)
 */
export async function GET(req: NextRequest) {
  const cfg = getTtsConfig();
  const mode = req.nextUrl.searchParams.get("mode");
  if (mode === "status") {
    return NextResponse.json(
      { enabled: Boolean(cfg) },
      { headers: { "Cache-Control": "private, max-age=300" } }
    );
  }

  if (!cfg) {
    return NextResponse.json({ error: "TTS not configured" }, { status: 503 });
  }

  const sb = await getSupabaseServer();
  if (!sb) {
    return NextResponse.json({ error: "Not configured" }, { status: 503 });
  }
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const text = (req.nextUrl.searchParams.get("text") || "").trim().slice(0, 500);
  if (!text) {
    return NextResponse.json({ error: "Missing text" }, { status: 400 });
  }

  try {
    const upstream = await fetch(`${cfg.baseUrl}/audio/speech`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cfg.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: cfg.model,
        voice: cfg.voice,
        input: text,
        response_format: "mp3",
      }),
      signal: AbortSignal.timeout(20_000),
    });

    if (!upstream.ok) {
      const detail = await upstream.text().catch(() => "");
      console.error("[api/chat/tts] upstream error:", upstream.status, detail.slice(0, 200));
      return NextResponse.json({ error: "TTS failed" }, { status: 502 });
    }

    const buf = await upstream.arrayBuffer();
    return new NextResponse(buf, {
      status: 200,
      headers: {
        "Content-Type": "audio/mpeg",
        "Content-Length": String(buf.byteLength),
        "Cache-Control": "private, max-age=3600",
      },
    });
  } catch (err) {
    console.error("[api/chat/tts] unexpected:", err);
    return NextResponse.json({ error: "TTS failed" }, { status: 502 });
  }
}
