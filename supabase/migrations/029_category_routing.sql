-- 029: routing sheet for each requester category row.
-- Values: HUB, IR, Central Sort, TNL (the send box is locked to that one box), Tech, Accounts, KAM (the responder ticks the boxes).
-- Needs approval before it is applied to Supabase.
ALTER TABLE public.category_master
  ADD COLUMN IF NOT EXISTS routing_sheet TEXT
  CHECK (routing_sheet IN ('HUB','IR','Central Sort','TNL','Tech','Accounts','KAM'));
