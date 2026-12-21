import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServer } from "@/lib/supabase/server";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { findConversationBetween } from "@/lib/conversationMerge";

export const dynamic = "force-dynamic";

/** Return the single thread with this person, merging reverse duplicates first. */
export async function GET(req: NextRequest) {
  try {
    const sb = await getSupabaseServer();
    const admin = getSupabaseAdmin();
    if (!sb || !admin) {
      return NextResponse.json({ error: "Not configured" }, { status: 503 });
    }
    const {
      data: { user },
    } = await sb.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const otherId = (req.nextUrl.searchParams.get("otherId") || "").trim();
    if (!otherId) {
      return NextResponse.json({ error: "Missing otherId" }, { status: 400 });
    }
    const conversation = await findConversationBetween(admin, user.id, otherId);
    return NextResponse.json({ conversation });
  } catch (e) {
    console.error("[api/chat/conversation]", e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "resolve failed" },
      { status: 500 }
    );
  }
}
