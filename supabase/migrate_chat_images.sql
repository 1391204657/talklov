-- Allow image (and video) chat messages and store media URL cleanly.
-- Safe to run multiple times; /api/chat/image also falls back cleanly if run later.
alter table public.messages drop constraint if exists messages_kind_check;
alter table public.messages
  add constraint messages_kind_check
  check (kind in ('text', 'voice', 'image', 'video'));

alter table public.messages add column if not exists media_url text;
