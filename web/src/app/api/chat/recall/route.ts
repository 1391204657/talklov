import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServer } from "@/lib/supabase/server";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import {
  RECALL_SENTINEL,
  isMessageRecalled,
  recallStillOpen,
} from "@/lib/messageRecall";

export const dynamic = "force-dynamic";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function missingRecallColumn(message: string | undefined): boolean {
  const msg = (message || "").toLowerCase();
  return msg.includes("recalled_at");
}

export async function POST(req: NextRequest) {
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

    let body: { messageId?: string } = {};
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "无效请求" }, { status: 400 });
    }
    const messageId = (body.messageId || "").trim();
    if (!UUID_RE.test(messageId)) {
      return NextResponse.json({ error: "无效的消息" }, { status: 400 });
    }

    const { data: row, error: loadErr } = await admin
      .from("messages")
      .select("*")
      .eq("id", messageId)
      .maybeSingle();
    if (loadErr || !row) {
      return NextResponse.json({ error: "消息不存在" }, { status: 404 });
    }
    if (row.sender_id !== user.id) {
      return NextResponse.json({ error: "只能撤回自己的消息" }, { status: 403 });
    }

    const { data: conv } = await admin
      .from("conversations")
      .select("id,initiator_id,recipient_id,status")
      .eq("id", row.conversation_id)
      .maybeSingle();
    if (
      !conv ||
      conv.status !== "accepted" ||
      (conv.initiator_id !== user.id && conv.recipient_id !== user.id)
    ) {
      return NextResponse.json({ error: "无权撤回" }, { status: 403 });
    }

    if (isMessageRecalled(row)) {
      return NextResponse.json({ ok: true, message: row });
    }
    if (!recallStillOpen(row.created_at as string)) {
      return NextResponse.json(
        { error: "超过2分钟的消息不能撤回" },
        { status: 400 }
      );
    }

    const cleared = {
      content: RECALL_SENTINEL,
      audio_url: null,
      media_url: null,
      translation: null,
      recalled_at: new Date().toISOString(),
    };
    let updated = await admin
      .from("messages")
      .update(cleared)
      .eq("id", messageId)
      .eq("sender_id", user.id)
      .select("*")
      .single();

    if (updated.error && missingRecallColumn(updated.error.message)) {
      const { recalled_at: _ignored, ...withoutColumn } = cleared;
      updated = await admin
        .from("messages")
        .update(withoutColumn)
        .eq("id", messageId)
        .eq("sender_id", user.id)
        .select("*")
        .single();
    }

    if (updated.error || !updated.data) {
      console.error("[api/chat/recall]", updated.error?.message);
      return NextResponse.json({ error: "撤回失败，请重试" }, { status: 500 });
    }
    return NextResponse.json({ ok: true, message: updated.data });
  } catch (err) {
    console.error("[api/chat/recall]", err);
    return NextResponse.json({ error: "撤回失败，请重试" }, { status: 500 });
  }
}
