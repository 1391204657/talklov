import type { SupabaseClient } from "@supabase/supabase-js";

type ConversationRow = {
  id: string;
  initiator_id: string;
  recipient_id: string;
  status: string;
  created_at: string;
  last_message_at: string | null;
};

function pairKey(a: string, b: string): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

async function messageCount(
  admin: SupabaseClient,
  conversationId: string
): Promise<number> {
  const { count } = await admin
    .from("messages")
    .select("id", { count: "exact", head: true })
    .eq("conversation_id", conversationId);
  return count ?? 0;
}

async function mergePair(
  admin: SupabaseClient,
  rows: ConversationRow[]
): Promise<void> {
  if (rows.length < 2) return;

  const ranked = await Promise.all(
    rows.map(async (row) => ({
      row,
      messages: await messageCount(admin, row.id),
    }))
  );
  ranked.sort((a, b) => {
    const aAccepted = a.row.status === "accepted" ? 1 : 0;
    const bAccepted = b.row.status === "accepted" ? 1 : 0;
    if (aAccepted !== bAccepted) return bAccepted - aAccepted;
    if (a.messages !== b.messages) return b.messages - a.messages;
    return a.row.created_at.localeCompare(b.row.created_at);
  });

  const canonical = ranked[0].row;
  const extras = ranked.slice(1).map((item) => item.row);
  const accepted = rows.some((row) => row.status === "accepted");
  const lastMessageAt = rows
    .map((row) => row.last_message_at)
    .filter((value): value is string => Boolean(value))
    .sort()
    .at(-1);

  for (const extra of extras) {
    await admin
      .from("messages")
      .update({ conversation_id: canonical.id })
      .eq("conversation_id", extra.id);
    await admin
      .from("icebreakers")
      .update({ conversation_id: canonical.id })
      .eq("conversation_id", extra.id);
    await admin
      .from("calls")
      .update({ conversation_id: canonical.id })
      .eq("conversation_id", extra.id);
    await admin
      .from("reports")
      .update({ conversation_id: canonical.id })
      .eq("conversation_id", extra.id);
    const { error } = await admin.from("conversations").delete().eq("id", extra.id);
    if (error) {
      console.warn("[conversationMerge] delete", extra.id, error.message);
    }
  }

  await admin
    .from("conversations")
    .update({
      status: accepted ? "accepted" : canonical.status,
      last_message_at: lastMessageAt ?? canonical.last_message_at,
    })
    .eq("id", canonical.id);
}

/** Collapse A→B and B→A threads so each pair has one chat. */
export async function mergeDuplicateConversationsForUser(
  admin: SupabaseClient,
  userId: string
): Promise<void> {
  const { data, error } = await admin
    .from("conversations")
    .select("id,initiator_id,recipient_id,status,created_at,last_message_at")
    .or(`initiator_id.eq.${userId},recipient_id.eq.${userId}`);
  if (error || !data?.length) return;

  const groups = new Map<string, ConversationRow[]>();
  for (const row of data as ConversationRow[]) {
    const key = pairKey(row.initiator_id, row.recipient_id);
    const list = groups.get(key) ?? [];
    list.push(row);
    groups.set(key, list);
  }

  for (const rows of groups.values()) {
    if (rows.length > 1) await mergePair(admin, rows);
  }
}

export async function findConversationBetween(
  admin: SupabaseClient,
  me: string,
  otherId: string
): Promise<{ id: string; status: string } | null> {
  await mergeDuplicateConversationsForUser(admin, me);
  const { data, error } = await admin
    .from("conversations")
    .select("id,status,initiator_id,recipient_id,last_message_at")
    .or(
      `and(initiator_id.eq.${me},recipient_id.eq.${otherId}),and(initiator_id.eq.${otherId},recipient_id.eq.${me})`
    )
    .order("last_message_at", { ascending: false, nullsFirst: false })
    .limit(5);
  if (error || !data?.length) return null;
  const accepted = data.find((row) => row.status === "accepted");
  const row = accepted ?? data[0];
  return { id: row.id as string, status: row.status as string };
}

export function dedupeConversationsByPeer<T extends { otherId: string }>(
  rows: T[]
): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const row of rows) {
    if (seen.has(row.otherId)) continue;
    seen.add(row.otherId);
    out.push(row);
  }
  return out;
}
