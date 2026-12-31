-- Chat recall: sender can mark a recent message as withdrawn for both sides.
alter table public.messages add column if not exists recalled_at timestamptz;

alter table public.messages replica identity full;
