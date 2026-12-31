import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServer } from "@/lib/supabase/server";
import { ensurePlayableVideoUrl } from "@/lib/ensurePlayableVideo";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  try {
    const sb = await getSupabaseServer();
    if (!sb) {
      return NextResponse.json({ error: "服务未配置" }, { status: 503 });
    }
    const {
      data: { user },
    } = await sb.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: "请先登录" }, { status: 401 });
    }

    const raw = req.nextUrl.searchParams.get("u") || "";
    const result = await ensurePlayableVideoUrl(raw, user.id);
    if ("error" in result) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }
    return NextResponse.json({ ok: true, url: result.url });
  } catch (err) {
    console.error("[api/media/playable]", err);
    return NextResponse.json({ error: "视频准备失败" }, { status: 500 });
  }
}
