-- One chat per pair, regardless of who sent the first hello.
-- Run after duplicate reverse conversations have been merged.
create unique index if not exists conversations_unique_unordered_pair
  on public.conversations (
    least(initiator_id, recipient_id),
    greatest(initiator_id, recipient_id)
  );
