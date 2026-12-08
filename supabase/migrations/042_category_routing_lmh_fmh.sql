-- 042: LMH (Last Mile) and FMH (Pickup hub) routing values (Category Master refresh, 5 Dec 2026).
-- Both still route to the HUB sheet (locked box); the distinct value tells the form which Hive
-- lookup the CarryBee Hive to Tracker extension runs: LMH -> Last Mile, FMH -> Pickup hub.
-- Needs approval before it is applied to Supabase (DDL).
ALTER TABLE public.category_master
  DROP CONSTRAINT IF EXISTS category_master_routing_sheet_check,
  ADD CONSTRAINT category_master_routing_sheet_check
  CHECK (routing_sheet IN ('HUB','LMH','FMH','IR','Central Sort','TNL','Tech','Accounts','KAM'));
