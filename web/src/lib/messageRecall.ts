export const RECALL_WINDOW_MS = 2 * 60 * 1000;
export const RECALL_SENTINEL = "[[recalled]]";

export function isMessageRecalled(row: {
  content?: string | null;
  recalled_at?: string | null;
}): boolean {
  return Boolean(row.recalled_at) || row.content === RECALL_SENTINEL;
}

export function recallStillOpen(createdAt?: string | null, now = Date.now()): boolean {
  if (!createdAt) return true;
  const sent = new Date(createdAt).getTime();
  if (Number.isNaN(sent)) return true;
  return now - sent <= RECALL_WINDOW_MS;
}
