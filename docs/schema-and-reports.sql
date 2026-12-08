
-- ============================================================
-- ==== 001_init.sql ====
-- ============================================================
-- ============================================================================
-- Carrybee Escalation Tracker — full schema + reporting views
-- Generated 2026-12-05 from supabase/migrations/001–041 and lib/ reporting code.
--
-- PART 1 — SCHEMA REPLAY: every migration file, verbatim, in filename order.
--          Run once against a fresh PostgreSQL database:
--            psql "$DATABASE_URL" -f docs/schema-and-reports.sql
--          Not idempotent (mirrors the migrations themselves) — run on a fresh
--          database only. Includes the migrations' own data backfills/seeds.
--          Note: 038_analytics_route_indexes.sql was applied to production on
--          2026-12-05 after review (three partial route-analytics indexes).
--
-- PART 2 — REPORTING VIEWS: one view per reporting format (daily email report,
--          dashboard six-metric cards, hub league, leaderboards, analytics
--          pages, division layer-response mirror). Views are range-agnostic —
--          filter submitted_at at query time. The JS engine (lib/analytics.js,
--          lib/analyticsRules.js) remains the authority for feedback / CM-pick /
--          follow-up rule scoring and for per-user segment scoping; the views
--          mirror the plain duration, count and first-comment/pick/resolution
--          metrics so reports can be queried directly in SQL.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- PART 1 — SCHEMA REPLAY (migrations 001 → 041)
-- ----------------------------------------------------------------------------

-- CarryBee Issue Escalation Tracker — initial schema (M1+M2)
-- DB is single source of truth. All timestamps stored UTC, displayed Asia/Dhaka.

-- ============ hub_master ============
CREATE TABLE IF NOT EXISTS public.hub_master (
  hub_name TEXT PRIMARY KEY,
  zone TEXT NOT NULL CHECK (zone IN ('ISD','OSD','CTG')),
  division TEXT NOT NULL,
  regional_lead TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ============ category_master ============
CREATE TABLE IF NOT EXISTS public.category_master (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  category TEXT NOT NULL,
  sub_category TEXT NOT NULL,
  side TEXT NOT NULL DEFAULT 'requester' CHECK (side IN ('requester','ops')),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (category, sub_category, side)
);

-- ============ users_roles ============
CREATE TABLE IF NOT EXISTS public.users_roles (
  email TEXT PRIMARY KEY,
  display_name TEXT,
  role TEXT NOT NULL CHECK (role IN ('requester','hub_ops','regional_lead','admin','management')),
  zone TEXT CHECK (zone IN ('ISD','OSD','CTG')),
  region TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ============ escalations ============
CREATE TABLE IF NOT EXISTS public.escalations (
  issue_id TEXT PRIMARY KEY,
  -- Requester block
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  email TEXT NOT NULL,
  consignment_id TEXT,
  merchant_name TEXT,
  channel TEXT NOT NULL CHECK (channel IN ('KAM','MX')),
  zone TEXT NOT NULL CHECK (zone IN ('ISD','OSD','CTG')),
  concern_hub TEXT NOT NULL REFERENCES public.hub_master(hub_name),
  issue_status TEXT NOT NULL DEFAULT 'Open' CHECK (issue_status IN ('Open','Reopened','Closed')),
  issue_category TEXT NOT NULL,
  issue_sub_category TEXT NOT NULL,
  issue_details TEXT NOT NULL CHECK (char_length(issue_details) >= 20),
  kam_name TEXT,
  week TEXT NOT NULL,
  priority_scale TEXT NOT NULL CHECK (priority_scale IN ('P1','P2','P3','P4')),
  kam_feedback_status TEXT NOT NULL DEFAULT 'Not Shared' CHECK (kam_feedback_status IN ('Not Shared','Shared with Merchant','Merchant Confirmed','Merchant Disputed')),
  -- Ops block
  layer1_response TEXT,
  layer2_response TEXT,
  layer3_response TEXT,
  issue_pick_time TIMESTAMPTZ,
  ops_issue_status TEXT NOT NULL DEFAULT 'New' CHECK (ops_issue_status IN ('New','Picked','In Progress','On Hold','Resolved','Unresolved')),
  remarks TEXT,
  regional_lead TEXT,
  division TEXT,
  issue_response_datetime TIMESTAMPTZ,
  ops_status TEXT NOT NULL DEFAULT 'Pending' CHECK (ops_status IN ('Pending','In Progress','Completed','Dropped')),
  validation TEXT CHECK (validation IN ('Valid','Invalid','Duplicate','Insufficient Info')),
  ops_category TEXT,
  -- System / sync
  duplicate_of TEXT REFERENCES public.escalations(issue_id),
  row_version INTEGER NOT NULL DEFAULT 1,
  last_synced_at TIMESTAMPTZ,
  sheet_spreadsheet_id TEXT,
  sheet_row_number INTEGER,
  is_archived BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_consignment_or_merchant CHECK (NULLIF(TRIM(COALESCE(consignment_id,'')), '') IS NOT NULL OR NULLIF(TRIM(COALESCE(merchant_name,'')), '') IS NOT NULL),
  CONSTRAINT chk_remarks_for_unresolved CHECK (ops_issue_status <> 'Unresolved' OR NULLIF(TRIM(COALESCE(remarks,'')), '') IS NOT NULL),
  CONSTRAINT chk_remarks_for_invalid_duplicate_dropped CHECK (
    NOT (validation IN ('Invalid','Duplicate') OR ops_status = 'Dropped')
    OR NULLIF(TRIM(COALESCE(remarks,'')), '') IS NOT NULL
  )
);

CREATE INDEX IF NOT EXISTS idx_esc_created ON public.escalations (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_esc_zone ON public.escalations (zone);
CREATE INDEX IF NOT EXISTS idx_esc_channel ON public.escalations (channel);
CREATE INDEX IF NOT EXISTS idx_esc_issue_status ON public.escalations (issue_status);
CREATE INDEX IF NOT EXISTS idx_esc_ops_status ON public.escalations (ops_issue_status);
CREATE INDEX IF NOT EXISTS idx_esc_ops_status2 ON public.escalations (ops_status);
CREATE INDEX IF NOT EXISTS idx_esc_priority ON public.escalations (priority_scale);
CREATE INDEX IF NOT EXISTS idx_esc_week ON public.escalations (week);
CREATE INDEX IF NOT EXISTS idx_esc_consignment ON public.escalations (consignment_id);
CREATE INDEX IF NOT EXISTS idx_esc_email ON public.escalations (email);
CREATE INDEX IF NOT EXISTS idx_esc_hub ON public.escalations (concern_hub);
CREATE INDEX IF NOT EXISTS idx_esc_validation ON public.escalations (validation);
CREATE INDEX IF NOT EXISTS idx_esc_archived ON public.escalations (is_archived);

-- ============ audit_log (append-only) ============
CREATE TABLE IF NOT EXISTS public.audit_log (
  id BIGSERIAL PRIMARY KEY,
  issue_id TEXT NOT NULL REFERENCES public.escalations(issue_id) ON DELETE RESTRICT,
  field_name TEXT NOT NULL,
  old_value TEXT,
  new_value TEXT,
  actor_email TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('form','tracker','sheet','system','admin','reconciliation')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_audit_issue ON public.audit_log (issue_id, created_at DESC);

-- ============ sync_log ============
CREATE TABLE IF NOT EXISTS public.sync_log (
  id BIGSERIAL PRIMARY KEY,
  direction TEXT NOT NULL CHECK (direction IN ('db_to_sheet','sheet_to_db','reconciliation')),
  issue_id TEXT,
  spreadsheet_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('queued','sending','success','failed','dead_letter')),
  error_message TEXT,
  retries INTEGER NOT NULL DEFAULT 0,
  payload JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_sync_status ON public.sync_log (status, created_at);

-- ============ app_config ============
CREATE TABLE IF NOT EXISTS public.app_config (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL,
  description TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ============ issue counter for ESC-YYYYMMDD-#### ============
CREATE TABLE IF NOT EXISTS public.issue_counter (
  day DATE PRIMARY KEY,
  seq INTEGER NOT NULL DEFAULT 0
);

CREATE OR REPLACE FUNCTION public.next_issue_id()
RETURNS TEXT
LANGUAGE plpgsql
AS $$
DECLARE
  v_day DATE := CURRENT_DATE;
  v_seq INTEGER;
  v_id TEXT;
BEGIN
  INSERT INTO public.issue_counter(day, seq) VALUES (v_day, 1)
  ON CONFLICT (day) DO UPDATE SET seq = public.issue_counter.seq + 1
  RETURNING seq INTO v_seq;
  v_id := 'ESC-' || TO_CHAR(v_day, 'YYYYMMDD') || '-' || LPAD(v_seq::TEXT, 4, '0');
  RETURN v_id;
END;
$$;

-- updated_at trigger
CREATE OR REPLACE FUNCTION public.touch_updated_at()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN NEW.updated_at = NOW(); RETURN NEW; END; $$;

DROP TRIGGER IF EXISTS trg_esc_touch ON public.escalations;
CREATE TRIGGER trg_esc_touch BEFORE UPDATE ON public.escalations
FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

DROP TRIGGER IF EXISTS trg_hub_touch ON public.hub_master;
CREATE TRIGGER trg_hub_touch BEFORE UPDATE ON public.hub_master
FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

DROP TRIGGER IF EXISTS trg_user_touch ON public.users_roles;
CREATE TRIGGER trg_user_touch BEFORE UPDATE ON public.users_roles
FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

-- RLS is enabled with no anon/authenticated policies. The application accesses data only
-- through server routes using the service-role key; the browser uses Supabase Auth only.
ALTER TABLE public.escalations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hub_master ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.category_master ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.users_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sync_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.issue_counter ENABLE ROW LEVEL SECURITY;

-- Default config (all thresholds configurable, never hard-coded)
INSERT INTO public.app_config(key, value, description) VALUES
  ('sla', '{"pick_hours":4,"first_response_hours":24,"resolution_hours":72}'::jsonb, 'SLA thresholds in hours'),
  ('sheets', '{"ISD":"1fseMs55zUnwNXeS73yO6mRUk0Or4mipphg3clS2wzLU","OSD":"10gHOAFJYA8jL7ykbhYUiBu-YsixOnmzJ3v5UbwNpK7g","CTG":"1K-FQ3SvBtvO6_HFuiRGkpgzUF-nJF7N7vNxbMl2L7GQ"}'::jsonb, 'Zone -> spreadsheet ID'),
  ('validation', '{"consignment_id_regex":"^[A-Z0-9-]{6,30}$","reopen_days":7,"archive_days":90}'::jsonb, 'Consignment regex (TBC), reopen window, archive window'),
  ('divisions', '["Dhaka","Chattogram","Khulna","Rajshahi","Barishal","Sylhet","Rangpur","Mymensingh"]'::jsonb, 'Division master list')
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, description = EXCLUDED.description;

-- ============================================================
-- ==== 002_layer_response.sql ====
-- ============================================================
-- 002: replace Ops comments with 3-layer response cells (HUB Incharge -> Cluster Lead -> Regional Lead)
-- Each layer cell is free text. SLA: 2h per layer, cumulative (L1 red @2h, L2 red @4h, L3 red @6h).

ALTER TABLE public.escalations
  ADD COLUMN IF NOT EXISTS layer1_response TEXT,   -- Layer 1: HUB Incharge
  ADD COLUMN IF NOT EXISTS layer2_response TEXT,   -- Layer 2: Cluster Lead
  ADD COLUMN IF NOT EXISTS layer3_response TEXT;   -- Layer 3: Regional Lead

-- Keep any existing hub replies: fold old Comments 1 + 2 into Layer 1 (they were hub-side replies)
-- REPLAY GUARD: comments_1/comments_2 predate migration 001 (live-only legacy
-- columns), so a fresh database does not have them — skip the backfill there.
DO $replay$
BEGIN
UPDATE public.escalations
SET layer1_response = NULLIF(TRIM(CONCAT_WS(E'\n', comments_1, comments_2)), '')
WHERE layer1_response IS NULL
  AND (NULLIF(TRIM(COALESCE(comments_1,'')),'') IS NOT NULL OR NULLIF(TRIM(COALESCE(comments_2,'')),'') IS NOT NULL);
EXCEPTION WHEN undefined_column THEN
  RAISE NOTICE '002 backfill skipped: comments_1/comments_2 not present (fresh database)';
END $replay$;

ALTER TABLE public.escalations DROP COLUMN IF EXISTS comments_1;
ALTER TABLE public.escalations DROP COLUMN IF EXISTS comments_2;

INSERT INTO public.app_config(key, value, description) VALUES
  ('response_layers', '{"hours_per_layer":2,"mode":"cumulative","layers":[{"n":1,"label":"HUB Incharge"},{"n":2,"label":"Cluster Lead"},{"n":3,"label":"Regional Lead"}]}'::jsonb, 'Per-layer response SLA (hours) and layer names')
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, description = EXCLUDED.description;

-- ============================================================
-- ==== 003_directory_columns.sql ====
-- ============================================================
-- 003: columns for the HUB Directory and Issue Category list (data loaded by scripts/load-directory.js)
ALTER TABLE public.hub_master
  ADD COLUMN IF NOT EXISTS cluster_lead  TEXT,
  ADD COLUMN IF NOT EXISTS outbound_poc  TEXT,
  ADD COLUMN IF NOT EXISTS pickup_poc    TEXT,
  ADD COLUMN IF NOT EXISTS inbound_poc   TEXT;

ALTER TABLE public.category_master
  ADD COLUMN IF NOT EXISTS issue_type TEXT,   -- Critical / Regular / Urgent
  ADD COLUMN IF NOT EXISTS sla_isd    INT,
  ADD COLUMN IF NOT EXISTS sla_osd    INT,
  ADD COLUMN IF NOT EXISTS sla_ctg    INT;

-- ============================================================
-- ==== 004_team_roles.sql ====
-- ============================================================
-- Team login roles (from "Team Members FOR ISSUES ESCALATION LOGIN" sheet).
-- Auth is Google SSO (no EPID passwords). Accounts are keyed by email.
ALTER TABLE public.users_roles ADD COLUMN IF NOT EXISTS teams TEXT[] NOT NULL DEFAULT '{}';

ALTER TABLE public.users_roles DROP CONSTRAINT IF EXISTS users_roles_role_check;
ALTER TABLE public.users_roles ADD CONSTRAINT users_roles_role_check
  CHECK (role IN ('requester','hub_ops','regional_lead','admin','management','team_lead','cm_lead','cm_member','mx'));

-- ============================================================
-- ==== 005_followups_sla_settings.sql ====
-- ============================================================
-- 005: follow-ups (KAM + CM 1st/2nd/3rd) and SLA settings.
-- Saved views are browser-local by spec, so no table for them.

CREATE TABLE IF NOT EXISTS public.followups (
  id BIGSERIAL PRIMARY KEY,
  issue_id TEXT NOT NULL REFERENCES public.escalations(issue_id) ON DELETE RESTRICT,
  level SMALLINT NOT NULL CHECK (level BETWEEN 0 AND 3),  -- 0 = KAM followup, 1..3 = CM followups
  actor_email TEXT NOT NULL,
  done_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  note TEXT,
  UNIQUE (issue_id, level)
);
CREATE INDEX IF NOT EXISTS idx_followups_issue ON public.followups (issue_id);
ALTER TABLE public.followups ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.sla_settings (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by TEXT
);
INSERT INTO public.sla_settings (key, value) VALUES
  ('comment_hours', '2'),
  ('kam_followup_hours', '2.5'),
  ('cm_first_followup_hours', '2.5'),
  ('cm_gap_hours', '[2, 2]')
ON CONFLICT (key) DO NOTHING;
ALTER TABLE public.sla_settings ENABLE ROW LEVEL SECURITY;

-- ============================================================
-- ==== 006_business_master.sql ====
-- ============================================================
-- 006: business master for the MX form. A business ID or name resolves to the business name and its KAM.
-- Loaded from the business list once it is supplied (see scripts/load-business.js). Empty = every MX issue gets KAM 'CM'.
CREATE TABLE IF NOT EXISTS public.business_master (
  business_id   TEXT PRIMARY KEY,
  business_name TEXT NOT NULL,
  kam_name      TEXT,
  is_active     BOOLEAN NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_business_name_lower ON public.business_master (lower(business_name));
ALTER TABLE public.business_master ENABLE ROW LEVEL SECURITY;

-- ============================================================
-- ==== 007_kam_feedback.sql ====
-- ============================================================
-- 007: KAM feedback workflow.
-- Feedback starts as Pending (auto). Owner gives Resolved / Not Resolved / Improper Remarks within 24h of raising.
-- If missed: justification (max 2), each one reopens a 24h window. If the window after the 2nd justification is missed,
-- the issue is a Feedback failure, raised to the Team Lead (feedback_escalated_at).
ALTER TABLE public.escalations DROP CONSTRAINT IF EXISTS escalations_kam_feedback_status_check;
UPDATE public.escalations SET kam_feedback_status = CASE kam_feedback_status
  WHEN 'Merchant Confirmed' THEN 'Resolved'
  WHEN 'Merchant Disputed' THEN 'Not Resolved'
  ELSE 'Pending' END;
ALTER TABLE public.escalations ALTER COLUMN kam_feedback_status SET DEFAULT 'Pending';
ALTER TABLE public.escalations ADD CONSTRAINT escalations_kam_feedback_status_check
  CHECK (kam_feedback_status IN ('Pending','Resolved','Not Resolved','Improper Remarks'));
ALTER TABLE public.escalations ADD COLUMN IF NOT EXISTS feedback_due_at TIMESTAMPTZ;
ALTER TABLE public.escalations ADD COLUMN IF NOT EXISTS feedback_justifications SMALLINT NOT NULL DEFAULT 0
  CHECK (feedback_justifications BETWEEN 0 AND 2);
ALTER TABLE public.escalations ADD COLUMN IF NOT EXISTS feedback_given_at TIMESTAMPTZ;
ALTER TABLE public.escalations ADD COLUMN IF NOT EXISTS feedback_escalated_at TIMESTAMPTZ;
UPDATE public.escalations SET feedback_due_at = submitted_at + INTERVAL '24 hours' WHERE feedback_due_at IS NULL;
ALTER TABLE public.escalations ALTER COLUMN feedback_due_at SET NOT NULL;

CREATE TABLE IF NOT EXISTS public.kam_feedback_justifications (
  id BIGSERIAL PRIMARY KEY,
  issue_id TEXT NOT NULL REFERENCES public.escalations(issue_id) ON DELETE RESTRICT,
  round SMALLINT NOT NULL CHECK (round BETWEEN 1 AND 2),
  justification TEXT NOT NULL CHECK (char_length(justification) >= 20),
  submitted_by TEXT NOT NULL,
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (issue_id, round)
);
ALTER TABLE public.kam_feedback_justifications ENABLE ROW LEVEL SECURITY;

-- ============================================================
-- ==== 008_cm_pick_sla.sql ====
-- ============================================================
-- CM pick SLA for MX issues assigned to CM (KAM = 'CM').
-- Pick deadline from raise: P1 10 min, P2 15 min, P3 20 min (P4 treated as 20 min).
-- Any late or missed pick needs a justification, asked twice; no justification in its 24h window -> Feedback failure for the CM lead.

ALTER TABLE public.escalations
  ADD COLUMN IF NOT EXISTS cm_assigned BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS pick_due_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS pick_missed BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS pick_justifications SMALLINT NOT NULL DEFAULT 0 CHECK (pick_justifications BETWEEN 0 AND 2),
  ADD COLUMN IF NOT EXISTS pick_justify_due_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS pick_escalated_at TIMESTAMPTZ;

-- Flag CM-assigned MX issues. Picks change kam_name, so also check the audit trail for an earlier 'CM'.
UPDATE public.escalations e
SET cm_assigned = TRUE
WHERE e.channel = 'MX'
  AND (upper(btrim(e.kam_name)) = 'CM'
       OR EXISTS (SELECT 1 FROM public.audit_log a
                  WHERE a.issue_id = e.issue_id AND a.field_name = 'kam_name' AND upper(btrim(a.old_value)) = 'CM'));

UPDATE public.escalations
SET pick_due_at = submitted_at + (CASE priority_scale WHEN 'P1' THEN 10 WHEN 'P2' THEN 15 ELSE 20 END) * INTERVAL '1 minute'
WHERE cm_assigned AND pick_due_at IS NULL;

UPDATE public.escalations
SET pick_missed = COALESCE(issue_pick_time > pick_due_at, FALSE),
    pick_justify_due_at = pick_due_at + INTERVAL '24 hours'
WHERE cm_assigned;

CREATE TABLE IF NOT EXISTS public.pick_justifications (
  id BIGSERIAL PRIMARY KEY,
  issue_id TEXT NOT NULL REFERENCES public.escalations(issue_id) ON DELETE RESTRICT,
  round SMALLINT NOT NULL CHECK (round BETWEEN 1 AND 2),
  justification TEXT NOT NULL CHECK (char_length(justification) >= 20),
  submitted_by TEXT NOT NULL,
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (issue_id, round)
);
ALTER TABLE public.pick_justifications ENABLE ROW LEVEL SECURITY;

CREATE INDEX IF NOT EXISTS idx_escalations_pick_failure
  ON public.escalations (pick_justify_due_at) WHERE cm_assigned AND pick_justifications < 2;

-- ============================================================
-- ==== 009_issue_id_format.sql ====
-- ============================================================
-- 009: Issue ID format CB-DD-MM-XXXX (XXXX = 4 random characters from A-Z and 2-9, no 0/O/1/I).
-- Uniqueness: a candidate is re-drawn if it already exists in public.escalations (up to 20 tries).
-- Existing IDs are NOT changed here. The rename of the six existing IDs is in 010_issue_id_rename_2026_11_14.sql.
-- Applied to the live database on 2026-11-14.

CREATE OR REPLACE FUNCTION public.next_issue_id()
RETURNS TEXT
LANGUAGE plpgsql
AS $$
DECLARE
  v_day  DATE := (NOW() AT TIME ZONE 'Asia/Dhaka')::DATE;
  v_chars TEXT := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_tail TEXT;
  v_id   TEXT;
  v_try  INTEGER := 0;
BEGIN
  LOOP
    v_tail := '';
    FOR i IN 1..4 LOOP
      v_tail := v_tail || substr(v_chars, 1 + floor(random() * length(v_chars))::INTEGER, 1);
    END LOOP;
    v_id := 'CB-' || TO_CHAR(v_day, 'DD-MM') || '-' || v_tail;
    EXIT WHEN NOT EXISTS (SELECT 1 FROM public.escalations WHERE issue_id = v_id);
    v_try := v_try + 1;
    IF v_try >= 20 THEN
      RAISE EXCEPTION 'Could not allocate a unique Issue ID after % tries', v_try;
    END IF;
  END LOOP;
  RETURN v_id;
END;
$$;

-- ============================================================
-- ==== 010_issue_id_rename_2026_11_14.sql ====
-- ============================================================
-- 010: One-time rename of existing Issue IDs to CB-DD-MM-XXXX (confirmed by user 2026-11-14).
-- Applied to the live database on 2026-11-14. Mapping: /home/user/backups/issue-id-rename-2026-11-14/id_map.json
-- Re-points every text reference in one transaction, and recreates the FKs with ON UPDATE CASCADE.
-- Sheet column A (Active!A2) was updated in the three zone sheets in the same session.

BEGIN;

CREATE TEMP TABLE id_map (old_id TEXT PRIMARY KEY, new_id TEXT UNIQUE NOT NULL) ON COMMIT DROP;
INSERT INTO id_map (old_id, new_id) VALUES
  ('ESC-20261114-0001', 'CB-14-11-2G4U'),
  ('ESC-20261114-0002', 'CB-14-11-B5TA'),
  ('ESC-20261114-0003', 'CB-14-11-P2YL'),
  ('ESC-20261114-0004', 'CB-14-11-MTUP'),
  ('ESC-20261114-0005', 'CB-14-11-7HM5'),
  ('ESC-20261114-0006', 'CB-14-11-AYDZ');

ALTER TABLE public.audit_log DROP CONSTRAINT audit_log_issue_id_fkey;
ALTER TABLE public.followups DROP CONSTRAINT followups_issue_id_fkey;
ALTER TABLE public.kam_feedback_justifications DROP CONSTRAINT kam_feedback_justifications_issue_id_fkey;
ALTER TABLE public.pick_justifications DROP CONSTRAINT pick_justifications_issue_id_fkey;
ALTER TABLE public.escalations DROP CONSTRAINT escalations_duplicate_of_fkey;

UPDATE public.escalations e SET issue_id = m.new_id FROM id_map m WHERE e.issue_id = m.old_id;
UPDATE public.escalations e SET duplicate_of = m.new_id FROM id_map m WHERE e.duplicate_of = m.old_id;
UPDATE public.audit_log a SET issue_id = m.new_id FROM id_map m WHERE a.issue_id = m.old_id;
UPDATE public.followups f SET issue_id = m.new_id FROM id_map m WHERE f.issue_id = m.old_id;
UPDATE public.kam_feedback_justifications k SET issue_id = m.new_id FROM id_map m WHERE k.issue_id = m.old_id;
UPDATE public.pick_justifications p SET issue_id = m.new_id FROM id_map m WHERE p.issue_id = m.old_id;
UPDATE public.sync_log s SET issue_id = m.new_id FROM id_map m WHERE s.issue_id = m.old_id;

ALTER TABLE public.audit_log ADD CONSTRAINT audit_log_issue_id_fkey
  FOREIGN KEY (issue_id) REFERENCES public.escalations(issue_id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public.followups ADD CONSTRAINT followups_issue_id_fkey
  FOREIGN KEY (issue_id) REFERENCES public.escalations(issue_id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public.kam_feedback_justifications ADD CONSTRAINT kam_feedback_justifications_issue_id_fkey
  FOREIGN KEY (issue_id) REFERENCES public.escalations(issue_id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public.pick_justifications ADD CONSTRAINT pick_justifications_issue_id_fkey
  FOREIGN KEY (issue_id) REFERENCES public.escalations(issue_id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public.escalations ADD CONSTRAINT escalations_duplicate_of_fkey
  FOREIGN KEY (duplicate_of) REFERENCES public.escalations(issue_id) ON UPDATE CASCADE;

COMMIT;

-- ============================================================
-- ==== 011_sheet_status_lists_2026_11_14.sql ====
-- ============================================================
-- 2026-11-14: align Ops Status and Validation with the sheet dropdowns; add completed_at for Issue Resolution SLA.
BEGIN;
UPDATE public.escalations SET ops_status = 'Not possible' WHERE ops_status = 'Dropped';
UPDATE public.escalations SET validation = 'No proper info' WHERE validation = 'Insufficient Info';
ALTER TABLE public.escalations DROP CONSTRAINT IF EXISTS escalations_ops_status_check;
ALTER TABLE public.escalations ADD CONSTRAINT escalations_ops_status_check
  CHECK (ops_status IN ('Pending','In progress','Completed','Not possible','Critical issue'));
ALTER TABLE public.escalations DROP CONSTRAINT IF EXISTS escalations_validation_check;
ALTER TABLE public.escalations ADD CONSTRAINT escalations_validation_check
  CHECK (validation IN ('Valid','Invalid','Duplicate','No proper info'));
ALTER TABLE public.escalations ADD COLUMN IF NOT EXISTS completed_at timestamptz;
COMMIT;

-- ============================================================
-- ==== 012_remarks_check_not_possible.sql ====
-- ============================================================
-- 2026-11-14: remarks are required for Invalid, Duplicate and Not possible.
-- Replaces the Dropped rule from 001 (Dropped was renamed to Not possible in 011).
BEGIN;
ALTER TABLE public.escalations DROP CONSTRAINT IF EXISTS chk_remarks_for_invalid_duplicate_dropped;
ALTER TABLE public.escalations ADD CONSTRAINT chk_remarks_for_invalid_duplicate_dropped
  CHECK (
    NOT (validation IN ('Invalid', 'Duplicate') OR ops_status = 'Not possible')
    OR NULLIF(TRIM(BOTH FROM COALESCE(remarks, '')), '') IS NOT NULL
  );
COMMIT;

-- ============================================================
-- ==== 013_notifications.sql ====
-- ============================================================
-- Notifications for hub responses (bell icon in the app header).
-- Written by the sheet webhook when a hub edits a layer response, status, validation or remarks.
CREATE TABLE IF NOT EXISTS notifications (
  id bigserial PRIMARY KEY,
  recipient_email text NOT NULL,
  issue_id text REFERENCES escalations(issue_id) ON UPDATE CASCADE ON DELETE CASCADE,
  kind text NOT NULL DEFAULT 'hub_response',
  title text NOT NULL,
  body text,
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz
);
CREATE INDEX IF NOT EXISTS notifications_recipient_idx ON notifications (recipient_email, read_at, created_at DESC);

-- ============================================================
-- ==== 014_business_upload.sql ====
-- ============================================================
-- 014: KAM funnel upload (super admin). Replaces business_master from a CSV or a Google Sheet.
-- Full-list semantics: merchants missing from the upload are deactivated and their KAM is set to 'CM'.
-- upload log: one row per apply (and per failed apply). change log: one row per field changed in business_master.
CREATE TABLE IF NOT EXISTS public.business_upload_log (
  id              BIGSERIAL PRIMARY KEY,
  uploaded_by     TEXT NOT NULL,
  source          TEXT NOT NULL CHECK (source IN ('csv','sheet')),
  source_ref      TEXT,
  status          TEXT NOT NULL CHECK (status IN ('running','done','failed')),
  rows_in_file    INTEGER NOT NULL DEFAULT 0,
  usable          INTEGER NOT NULL DEFAULT 0,
  duplicate_ids   INTEGER NOT NULL DEFAULT 0,
  no_kam          INTEGER NOT NULL DEFAULT 0,
  added           INTEGER NOT NULL DEFAULT 0,
  kam_changed     INTEGER NOT NULL DEFAULT 0,
  deactivated     INTEGER NOT NULL DEFAULT 0,
  error           TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at     TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_business_upload_created ON public.business_upload_log (created_at DESC);

CREATE TABLE IF NOT EXISTS public.business_master_changes (
  id           BIGSERIAL PRIMARY KEY,
  upload_id    BIGINT NOT NULL REFERENCES public.business_upload_log(id) ON DELETE CASCADE,
  business_id  TEXT NOT NULL,
  field_name   TEXT NOT NULL,
  old_value    TEXT,
  new_value    TEXT,
  changed_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_business_changes_upload ON public.business_master_changes (upload_id);

ALTER TABLE public.business_upload_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.business_master_changes ENABLE ROW LEVEL SECURITY;

-- ============================================================
-- ==== 015_masters_audit.sql ====
-- ============================================================
-- 015: audit log for Admin & Masters adds (hub, category, user, setting). Super admin only.
-- Separate from audit_log, which is tied to escalations (issue_id).
CREATE TABLE IF NOT EXISTS public.masters_audit_log (
  id           BIGSERIAL PRIMARY KEY,
  entity       TEXT NOT NULL CHECK (entity IN ('hub','category','user','setting')),
  entity_key   TEXT NOT NULL,
  action       TEXT NOT NULL CHECK (action IN ('add')),
  actor_email  TEXT NOT NULL,
  details      JSONB NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_masters_audit_created ON public.masters_audit_log (created_at DESC);

ALTER TABLE public.masters_audit_log ENABLE ROW LEVEL SECURITY;

-- ============================================================
-- ==== 016_kam_aliases.sql ====
-- ============================================================
-- 016: KAM name aliases. An MX issue whose kam_name matches a KAM's display name or alias
-- is visible to that KAM, and the KAM can give feedback on it (lib/roles.js isNamedKam).
-- Links approved by the user on 18 Nov 2026. Safe to re-run.
ALTER TABLE public.users_roles ADD COLUMN IF NOT EXISTS kam_aliases text[] NOT NULL DEFAULT '{}';

UPDATE public.users_roles SET kam_aliases = CASE email
  WHEN 'sazzad.haider@carrybee.com'      THEN ARRAY['Mohammad Sazzad Haider']
  WHEN 'ibrahim.emu@carrybee.com'        THEN ARRAY['Md. Ibrahim Emu']
  WHEN 'sohel.rana@carrybee.com'         THEN ARRAY['MD Sohel Rana']
  WHEN 'ibrahim.mojumder@carrybee.com'   THEN ARRAY['Md. Ibrahim Mo Jumder']
  WHEN 'rakib.c@carrybee.com'            THEN ARRAY['Rakib']
  WHEN 'mahmud.hasan@carrybee.com'       THEN ARRAY['Mahmud Hasan']
  WHEN 'mahmudul.hasan@carrybee.com'     THEN ARRAY['Md .Mahmudul Hasan', 'Mahmudul (Inbound)']
  WHEN 'jaber.aunto@carrybee.com'        THEN ARRAY['Jaber Aunto']
  ELSE kam_aliases END
WHERE email IN (
  'sazzad.haider@carrybee.com','ibrahim.emu@carrybee.com','sohel.rana@carrybee.com',
  'ibrahim.mojumder@carrybee.com','rakib.c@carrybee.com','mahmud.hasan@carrybee.com',
  'mahmudul.hasan@carrybee.com','jaber.aunto@carrybee.com');

-- ============================================================
-- ==== 017_ops_issues_table.sql ====
-- ============================================================
-- Ops Issues tab: separate table (not escalations). Applied to project kssypfibhlmoxucabhdu as "ops_issues_table".
create table if not exists public.ops_issues (
  issue_id text primary key default next_issue_id(),
  consignment_id text,
  merchant_name text,
  issue_category text,
  issue_sub_category text,
  hub_feedback text,
  kam_name text,
  issue_status text,
  validation text,
  kam_feedback text,
  sheet_spreadsheet_id text,
  sheet_row_number integer,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Same as escalations: RLS on, no policies. The app uses the service role.
alter table public.ops_issues enable row level security;

-- ============================================================
-- ==== 018_cm_owner.sql ====
-- ============================================================
-- CM owner for CM-assigned MX issues (round-robin, set at raise by app/api/escalations/route.js).
-- Additive only: a nullable column and an index. Existing rows stay NULL.
-- Checked 18 Nov 2026: no CM-assigned issues exist yet, so there is nothing to backfill.
ALTER TABLE escalations ADD COLUMN IF NOT EXISTS cm_owner_email text;
CREATE INDEX IF NOT EXISTS escalations_cm_owner_idx ON escalations (cm_owner_email) WHERE cm_owner_email IS NOT NULL;

-- ============================================================
-- ==== 020_final_response.sql ====
-- ============================================================
-- Final Response: the hub's final answer on an issue, entered in the hub response sheet (column T, after Layer 3).
-- Ops Status cannot be Completed without it (see lib/finalResponse.js). Additive only: nullable text.
ALTER TABLE escalations ADD COLUMN IF NOT EXISTS final_response text;

-- ============================================================
-- ==== 021_ops_issue_lifecycle.sql ====
-- ============================================================
-- Ops Issues lifecycle: Raised -> Picked -> In Progress -> Resolved | Not Resolved, plus KAM validation.
-- Additive only: nullable columns on public.ops_issues (table created by 017). No backfill needed: the table had 0 rows when this was written.
-- NOT APPLIED. Apply only after approval. Deploy order: apply this migration before the code that reads these columns.
-- Status values are enforced in the app (lib/opsLifecycle.mjs), not by a CHECK. A CHECK would make one typed sheet value fail the whole sync.

alter table public.ops_issues
  add column if not exists raised_at timestamptz,        -- set when the sync first sees the row (status Raised)
  add column if not exists pick_due_at timestamptz,      -- raised_at + 30 minutes
  add column if not exists picked_at timestamptz,
  add column if not exists picked_by text,               -- KAM email
  add column if not exists in_progress_at timestamptz,
  add column if not exists resolve_due_at timestamptz,   -- raised_at + 24 hours
  add column if not exists closed_at timestamptz,        -- Resolved or Not Resolved
  add column if not exists closed_by text,
  add column if not exists validated_at timestamptz,
  add column if not exists validated_by text;

-- Open issues by due date, for the overdue view.
create index if not exists ops_issues_open_pick_due_idx on public.ops_issues (pick_due_at) where picked_at is null;
create index if not exists ops_issues_resolve_due_idx on public.ops_issues (resolve_due_at) where closed_at is null;

-- ============================================================
-- ==== 022_ops_issues_hub_name.sql ====
-- ============================================================
-- Ops Issues: HUB Name (chosen from the zone's active hubs in hub_master, dropdown in the sheet).
-- Written by the sync job from sheet column G (HUB Name). Nullable: existing rows have no hub until it is picked.
alter table public.ops_issues add column if not exists hub_name text;

-- ============================================================
-- ==== 023_ir_escalation.sql ====
-- ============================================================
-- IR Issue Escalation: KAM routing checkboxes (HUB / IR / Sort-TNL), IR mail subject and attachment,
-- and the IR sheet columns 11-16 (Drive Link, Status From KAM, Assigned IR Member, Feedback from IR,
-- Feedback from IR Lead, IR Status). IR Pick SLA and IR Resolve SLA are calculated in the app from
-- submitted_at, ir_picked_at and ir_resolved_at. Applied to the production project (kssypfibhlmoxucabhdu) with the Supabase connector.

alter table public.escalations
  add column if not exists route_hub boolean not null default true,
  add column if not exists route_ir boolean not null default false,
  add column if not exists route_sort_tnl boolean not null default false,
  add column if not exists mail_subject text,
  add column if not exists drive_link text,
  add column if not exists attachment_name text,
  add column if not exists ir_kam_status text,
  add column if not exists ir_assigned_member text,
  add column if not exists ir_feedback text,
  add column if not exists ir_lead_feedback text,
  add column if not exists ir_status text,
  add column if not exists ir_picked_at timestamptz,
  add column if not exists ir_resolved_at timestamptz,
  add column if not exists ir_sheet_row integer;

-- Existing rows all went to a hub response sheet, so route_hub stays true (the default) for them.

alter table public.escalations drop constraint if exists escalations_ir_status_check;
alter table public.escalations add constraint escalations_ir_status_check
  check (ir_status is null or ir_status in ('Open', 'Picked', 'In Progress', 'Resolved'));

create index if not exists escalations_route_ir_idx on public.escalations (route_ir) where route_ir;

-- ============================================================
-- ==== 024_ir_categories.sql ====
-- ============================================================
-- IR Issue Escalation: IR category list (separate from the requester list in category_master).
-- Used when the IR box is ticked alone. Source: IR-Category & Sub-Category.csv (2026-11-25).
-- issue_type gives the priority (Critical P1, Urgent P2, Regular P3). sla_days = IR resolve SLA in days.
-- Also adds escalations.ir_resolve_sla_days, copied from the category when the issue is raised.
-- Not applied yet: apply with the Supabase connector or the SQL editor on project kssypfibhlmoxucabhdu.

create table if not exists public.ir_category_master (
  id bigserial primary key,
  category text not null,
  sub_category text not null,
  issue_type text not null check (issue_type in ('Critical', 'Urgent', 'Regular')),
  sla_days integer not null check (sla_days > 0),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (category, sub_category)
);

alter table public.ir_category_master enable row level security;

insert into public.ir_category_master (category, sub_category, issue_type, sla_days) values
  ('Hijack / Robbery', 'Cash Hijacked During Delivery', 'Critical', 5),
  ('Hijack / Robbery', 'Parcel Hijacked During Delivery', 'Critical', 5),
  ('Hijack / Robbery', 'Parcel Hijacked During Return / Pickup', 'Critical', 5),
  ('Hijack / Robbery', 'Parcel Taken by Force', 'Critical', 5),
  ('Cash / COD Discrepancy', 'Cash Lost at Hub', 'Critical', 5),
  ('Cash / COD Discrepancy', 'Cash Lost During Delivery', 'Critical', 5),
  ('Cash / COD Discrepancy', 'Rider Ran Away with Cash', 'Critical', 5),
  ('Cash / COD Discrepancy', 'Wrong COD Amount Entered', 'Critical', 5),
  ('Cash / COD Discrepancy', 'Fake or Torn Note Received', 'Urgent', 3),
  ('Parcel Lost', 'Parcel Lost at Pickup', 'Urgent', 3),
  ('Parcel Lost', 'Parcel Lost at Hub', 'Urgent', 3),
  ('Parcel Lost', 'Parcel Lost on the Way (In Transit)', 'Urgent', 3),
  ('Parcel Lost', 'Parcel Lost at Central Sort', 'Urgent', 3),
  ('Parcel Lost', 'Parcel Lost at Last Mile', 'Critical', 4),
  ('Parcel Lost', 'Parcel Lost While Delivering', 'Critical', 4),
  ('Parcel Lost', 'Parcel Lost While Returning to Merchant', 'Urgent', 3),
  ('Parcel Lost', 'Parcel Stolen by Rider', 'Critical', 4),
  ('Parcel Lost', 'Empty Packet Received (Product Missing)', 'Critical', 4),
  ('Parcel Lost', 'Some Items Missing from Parcel', 'Critical', 4),
  ('Parcel Lost', 'Trackless Parcel', 'Urgent', 3),
  ('Parcel Damage', 'Parcel Damaged at Pickup', 'Urgent', 3),
  ('Parcel Damage', 'Parcel Damaged at Hub', 'Urgent', 3),
  ('Parcel Damage', 'Parcel Damaged on the Way (In Transit)', 'Urgent', 3),
  ('Parcel Damage', 'Parcel Damaged While Delivering', 'Urgent', 3),
  ('Parcel Damage', 'Parcel Damaged While Returning to Merchant', 'Urgent', 3),
  ('Parcel Damage', 'Parcel Damaged by Water / Liquid', 'Urgent', 3),
  ('Fraud & Misconduct', 'Customer Fraud', 'Regular', 2),
  ('Fraud & Misconduct', 'Fake Delivery (Shown Delivered but Not Delivered)', 'Regular', 2),
  ('Fraud & Misconduct', 'Rider Misbehaved', 'Regular', 2),
  ('Fraud & Misconduct', 'Suspicious Re-process Request', 'Urgent', 3),
  ('Wrong Delivery / Tagging', 'Wrong Tag on Parcel', 'Critical', 2),
  ('Wrong Delivery / Tagging', 'Wrong Parcel Info Entered', 'Critical', 2),
  ('Duplicate / No Entry', 'Duplicate Parcel Received', 'Critical', 1),
  ('Duplicate / No Entry', 'No Entry Parcel', 'Urgent', 3),
  ('Routing', 'Parcel Sent to Wrong Hub', 'Urgent', 3),
  ('Delayed Delivery', 'Delivery Late', 'Regular', 2),
  ('Delayed Delivery', 'Return to Merchant Late', 'Regular', 2),
  ('Merchant Service Issue', 'Pickup Not Done / Missed', 'Urgent', 3),
  ('Merchant Service Issue', 'Picked Up but Status Not Updated', 'Regular', 2),
  ('Merchant Service Issue', 'Product Changed / Swapped', 'Critical', 3),
  ('Merchant Service Issue', 'Closed Box Rule Violation', 'Regular', 2),
  ('Financial Adjustment', 'Penalty', 'Regular', 2),
  ('Financial Adjustment', 'Extra Charge Complaint', 'Regular', 2),
  ('Financial Adjustment', 'Weight Charge Correction', 'Regular', 2),
  ('Financial Adjustment', 'Adjustment Request', 'Regular', 2),
  ('Financial Adjustment', 'Money Deducted from Merchant', 'Critical', 4),
  ('Financial Adjustment', 'Money Added to Merchant', 'Critical', 4),
  ('Status / Info Update', 'Update Parcel / Merchant Info', 'Regular', 2),
  ('Status / Info Update', 'ID Cancellation Request', 'Urgent', 3),
  ('Status / Info Update', 'Reverse (Return) ID Request', 'Regular', 2),
  ('Status / Info Update', 'Reverse ID Created by Mistake', 'Regular', 2),
  ('Company Asset', 'Company Asset Lost (Bag, Device etc.)', 'Regular', 2),
  ('Parcel Lost', 'Parcel Lost on Processing', 'Urgent', 3),
  ('Re-processed request', 'Re-processed request', 'Regular', 2)
on conflict (category, sub_category) do nothing;

alter table public.escalations add column if not exists ir_resolve_sla_days integer;

-- ============================================================
-- ==== 025_sort_tnl_routes.sql ====
-- ============================================================
-- Central Sort and TNL routes (replaces the single Sort/TNL flag from 023 for new issues).
-- route_sort_tnl stays for rows created before this change; new writes do not set it.
alter table public.escalations
  add column if not exists route_central_sort boolean not null default false,
  add column if not exists route_tnl boolean not null default false,
  add column if not exists central_sort_sheet_row integer,
  add column if not exists tnl_sheet_row integer;

create index if not exists escalations_route_central_sort_idx on public.escalations (route_central_sort) where route_central_sort;
create index if not exists escalations_route_tnl_idx on public.escalations (route_tnl) where route_tnl;

-- ============================================================
-- ==== 026_mx_api.sql ====
-- ============================================================
-- MX API (MX CRM -> app): one row per external_id the MX CRM sends. Makes retries safe.
-- issue_id is empty while a request is being processed, and is set when the issue is saved.
-- Only the server (service role) reads or writes this table.
create table if not exists public.mx_api_requests (
  external_id   text primary key,
  request_hash  text not null,
  issue_id      text references public.escalations(issue_id),
  created_at    timestamptz not null default now()
);

create index if not exists mx_api_requests_issue_idx on public.mx_api_requests (issue_id);

alter table public.mx_api_requests enable row level security;

-- ============================================================
-- ==== 027_escalate_to_team.sql ====
-- ============================================================
-- Escalate to IR, Central Sort or TNL from a tracker card (approved 14 Nov 2026).
-- Adds who escalated an issue, to which team, and when. Nullable: existing rows are not escalated.
-- No index is added here; an index needs its own approval.

alter table public.escalations
  add column if not exists escalated_to text
    check (escalated_to in ('ir', 'central_sort', 'tnl')),
  add column if not exists escalated_at timestamptz,
  add column if not exists escalated_by text;

-- ============================================================
-- ==== 028_push_subscriptions.sql ====
-- ============================================================
-- Web Push for notifications (approved 28 Nov 2026, option "Web Push").
-- One row per browser or installed app that a signed-in user has allowed to receive alerts.
-- The server writes and reads this table with the service role. RLS is on with no policies, so anon and
-- signed-in client keys cannot read it. The unique endpoint is the only index; an index on user_email needs its own approval.

create table if not exists public.push_subscriptions (
  id bigserial primary key,
  user_email text not null,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  user_agent text,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);

alter table public.push_subscriptions enable row level security;

-- ============================================================
-- ==== 029_category_routing.sql ====
-- ============================================================
-- 029: routing sheet for each requester category row.
-- Values: HUB, IR, Central Sort, TNL (the send box is locked to that one box), Tech, Accounts, KAM (the responder ticks the boxes).
-- Needs approval before it is applied to Supabase.
ALTER TABLE public.category_master
  ADD COLUMN IF NOT EXISTS routing_sheet TEXT
  CHECK (routing_sheet IN ('HUB','IR','Central Sort','TNL','Tech','Accounts','KAM'));

-- ============================================================
-- ==== 030_google_sheet_rows_mirror.sql ====
-- ============================================================
-- Private raw mirror for every tab (including hidden lookup/helper tabs) in the OSD workbook.
-- The app's service-role server endpoint writes here; do not create anon/authenticated policies.
CREATE TABLE IF NOT EXISTS public.google_sheet_rows (
  spreadsheet_id text NOT NULL,
  sheet_id integer NOT NULL,
  sheet_title text NOT NULL,
  row_number integer NOT NULL CHECK (row_number > 0),
  headers jsonb NOT NULL DEFAULT '[]'::jsonb,
  row_values jsonb NOT NULL DEFAULT '[]'::jsonb,
  last_synced_at timestamptz NOT NULL DEFAULT now(),
  is_deleted boolean NOT NULL DEFAULT false,
  PRIMARY KEY (spreadsheet_id, sheet_id, row_number)
);

CREATE INDEX IF NOT EXISTS google_sheet_rows_tab_idx
  ON public.google_sheet_rows (spreadsheet_id, sheet_id, row_number);

ALTER TABLE public.google_sheet_rows ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE public.google_sheet_rows IS
  'Private raw mirror of Google Sheets rows, keyed by spreadsheet/sheet/row; server-side service role only.';

-- ============================================================
-- ==== 031_remove_pilot_public_policies.sql ====
-- ============================================================
-- Production hardening: the app reads/writes application data only in server routes
-- using the service-role key. Do not let anon/authenticated users access every row.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'escalations','hub_master','category_master','users_roles','audit_log',
    'sync_log','app_config','issue_counter','followups','sla_settings',
    'kam_feedback_justifications','pick_justifications','business_master',
    'business_upload_log','business_master_changes','masters_audit_log',
    'notifications','ops_issues','ir_category_master','mx_api_requests',
    'push_subscriptions','google_sheet_rows'
  ] LOOP
    IF to_regclass(format('public.%I', t)) IS NOT NULL THEN
      EXECUTE format('DROP POLICY IF EXISTS pilot_all ON public.%I', t);
    END IF;
  END LOOP;
END $$;

-- ============================================================
-- ==== 032_osd_issue_tables.sql ====
-- ============================================================
-- OSD-only operational tables. Authentication and the rest of the application stay in
-- the existing database; this project stores only OSD workbook rows and its mirror.
-- No anon/authenticated policies: the Worker uses its server-only service-role key.

CREATE TABLE IF NOT EXISTS public.osd_escalations (
  issue_id text PRIMARY KEY,
  submitted_at timestamptz,
  email text,
  consignment_id text,
  merchant_name text,
  channel text,
  zone text NOT NULL DEFAULT 'OSD',
  concern_hub text,
  issue_status text,
  issue_category text,
  issue_sub_category text,
  issue_details text,
  kam_name text,
  week text,
  priority_scale text,
  kam_feedback_status text,
  layer1_response text,
  layer2_response text,
  layer3_response text,
  final_response text,
  response_within text,
  ops_issue_status text,
  remarks text,
  regional_lead text,
  issue_response_datetime timestamptz,
  division text,
  ops_status text,
  validation text,
  ops_category text,
  row_version integer,
  last_synced_at timestamptz,
  completed_at timestamptz,
  issue_pick_sla text,
  issue_resolution_sla text,
  overall_validation text,
  import_batch text,
  layer1_response_time timestamptz,
  layer2_response_time timestamptz,
  layer3_response_time timestamptz,
  source_spreadsheet_id text NOT NULL,
  source_sheet_id integer NOT NULL,
  source_row_number integer NOT NULL CHECK (source_row_number > 0),
  raw_headers jsonb NOT NULL DEFAULT '[]'::jsonb,
  raw_values jsonb NOT NULL DEFAULT '[]'::jsonb,
  last_received_at timestamptz NOT NULL DEFAULT now(),
  is_deleted boolean NOT NULL DEFAULT false,
  UNIQUE (source_spreadsheet_id, source_sheet_id, source_row_number)
);
CREATE INDEX IF NOT EXISTS osd_escalations_status_idx ON public.osd_escalations (ops_issue_status, submitted_at DESC);
CREATE INDEX IF NOT EXISTS osd_escalations_hub_idx ON public.osd_escalations (concern_hub);
ALTER TABLE public.osd_escalations ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.osd_ops_issues (
  issue_id text PRIMARY KEY,
  raised_at timestamptz,
  consignment_id text,
  merchant_name text,
  issue_category text,
  issue_sub_category text,
  hub_feedback text,
  hub_name text,
  kam_name text,
  issue_status text,
  validation text,
  kam_feedback text,
  team_lead_feedback text,
  response_within text,
  issue_pick_sla text,
  issue_resolution_sla text,
  picked_at timestamptz,
  resolved_at timestamptz,
  source_spreadsheet_id text NOT NULL,
  source_sheet_id integer NOT NULL,
  source_row_number integer NOT NULL CHECK (source_row_number > 0),
  raw_headers jsonb NOT NULL DEFAULT '[]'::jsonb,
  raw_values jsonb NOT NULL DEFAULT '[]'::jsonb,
  last_received_at timestamptz NOT NULL DEFAULT now(),
  is_deleted boolean NOT NULL DEFAULT false,
  UNIQUE (source_spreadsheet_id, source_sheet_id, source_row_number)
);
CREATE INDEX IF NOT EXISTS osd_ops_issues_status_idx ON public.osd_ops_issues (issue_status, raised_at DESC);
CREATE INDEX IF NOT EXISTS osd_ops_issues_hub_idx ON public.osd_ops_issues (hub_name);
ALTER TABLE public.osd_ops_issues ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE public.osd_escalations IS 'Normalized operational rows from the OSD Active tab; private server-side access only.';
COMMENT ON TABLE public.osd_ops_issues IS 'Normalized operational rows from the OSD Ops Issues tab; private server-side access only.';

-- ============================================================
-- ==== 033_division_refresh_audit_source.sql ====
-- ============================================================
-- OSD -> division sheet mirror receipts audit the sheet write, not a DB mutation.
-- Keep them in audit_log for traceability while excluding them from field-change conflict evidence.
ALTER TABLE public.audit_log DROP CONSTRAINT IF EXISTS audit_log_source_check;
ALTER TABLE public.audit_log ADD CONSTRAINT audit_log_source_check
  CHECK (source IN ('form', 'tracker', 'sheet', 'system', 'admin', 'reconciliation', 'division_refresh'));

-- ============================================================
-- ==== 033_ops_issue_sla_values.sql ====
-- ============================================================
-- Division Ops Issues column M is the source for Team Lead Feedback. The
-- division N:P values are calculated from this field plus the lifecycle data,
-- stored on the DB record, and written to the sheet as static text.
alter table public.ops_issues
  add column if not exists team_lead_feedback text,
  add column if not exists response_within text,
  add column if not exists issue_pick_sla text,
  add column if not exists issue_resolution_sla text,
  -- Null for historical rows so deploying this change never backfills their
  -- sheet formulas/values. Set when a row is newly projected or becomes active
  -- after a lifecycle/feedback change.
  add column if not exists sla_projection_enabled_at timestamptz;

comment on column public.ops_issues.team_lead_feedback is
  'Team Lead Feedback from the origin Ops Issues sheet (division column M).';
comment on column public.ops_issues.response_within is
  'DB-calculated division Ops Issues Response Within value (sheet column N).';
comment on column public.ops_issues.issue_pick_sla is
  'DB-calculated division Ops Issues Issue Pick SLA value (sheet column O).';
comment on column public.ops_issues.issue_resolution_sla is
  'DB-calculated division Ops Issues Issue Resolution SLA value (sheet column P).';
comment on column public.ops_issues.sla_projection_enabled_at is
  'Forward-only cutover marker for writing calculated N:P values to a division Ops Issues row. Null preserves historical sheet formulas/values.';

-- ============================================================
-- ==== 034_allow_processing_sheet_queue.sql ====
-- ============================================================
-- The sheet queue claims a job by moving it from queued to processing while a
-- worker holds the per-sheet lease. Keep the legacy sending status for existing
-- integrations, but allow the processing state used by lib/sheetQueue.mjs.
begin;

alter table public.sync_log
  drop constraint if exists sync_log_status_check;

alter table public.sync_log
  add constraint sync_log_status_check
  check (status in ('queued', 'sending', 'processing', 'success', 'failed', 'dead_letter'));

commit;

-- ============================================================
-- ==== 034_ops_issues_team_lead_feedback.sql ====
-- ============================================================
-- Ops Issues tab column M (Team Lead Feedback), written by the division Ops Issues webhook
-- (/api/webhook/division-ops, lib/divisionOpsWrite.mjs).
--
-- This column was added by hand to the live project kssypfibhlmoxucabhdu on 1 Dec 2026; the file records it for
-- the repo. It is idempotent, so re-running it on a database that already has the column is a no-op.
-- The OSD mirror table (osd_ops_issues, migration 032, in the dedicated OSD project) already has this column.

alter table public.ops_issues add column if not exists team_lead_feedback text;

-- ============================================================
-- ==== 035_layer_response_times.sql ====
-- ============================================================
-- Per-layer response timestamps for the first text entered in each layer.
-- Source of truth: these DB columns. Active!AK:AM only mirrors them.
ALTER TABLE public.escalations
  ADD COLUMN IF NOT EXISTS layer1_response_time timestamptz,
  ADD COLUMN IF NOT EXISTS layer2_response_time timestamptz,
  ADD COLUMN IF NOT EXISTS layer3_response_time timestamptz;

-- Backfill from the earliest non-empty audit entry for each layer. Layer 1 can
-- fall back to the existing first-response timestamp when audit history is absent.
UPDATE public.escalations e
SET layer1_response_time = CASE WHEN e.layer1_response_time IS NULL THEN COALESCE((
      SELECT a.created_at FROM public.audit_log a
      WHERE a.issue_id = e.issue_id AND a.field_name = 'layer1_response'
        AND NULLIF(BTRIM(COALESCE(a.new_value, '')), '') IS NOT NULL
      ORDER BY a.created_at ASC LIMIT 1
    ), e.issue_response_datetime) ELSE e.layer1_response_time END,
    layer2_response_time = CASE WHEN e.layer2_response_time IS NULL THEN (
      SELECT a.created_at FROM public.audit_log a
      WHERE a.issue_id = e.issue_id AND a.field_name = 'layer2_response'
        AND NULLIF(BTRIM(COALESCE(a.new_value, '')), '') IS NOT NULL
      ORDER BY a.created_at ASC LIMIT 1
    ) ELSE e.layer2_response_time END,
    layer3_response_time = CASE WHEN e.layer3_response_time IS NULL THEN (
      SELECT a.created_at FROM public.audit_log a
      WHERE a.issue_id = e.issue_id AND a.field_name = 'layer3_response'
        AND NULLIF(BTRIM(COALESCE(a.new_value, '')), '') IS NOT NULL
      ORDER BY a.created_at ASC LIMIT 1
    ) ELSE e.layer3_response_time END
WHERE NULLIF(BTRIM(COALESCE(e.layer1_response, '')), '') IS NOT NULL
   OR NULLIF(BTRIM(COALESCE(e.layer2_response, '')), '') IS NOT NULL
   OR NULLIF(BTRIM(COALESCE(e.layer3_response, '')), '') IS NOT NULL;

CREATE OR REPLACE FUNCTION public.stamp_escalation_layer_response_times()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.layer1_response_time := CASE WHEN NULLIF(BTRIM(COALESCE(NEW.layer1_response, '')), '') IS NOT NULL THEN COALESCE(NEW.layer1_response_time, NEW.issue_response_datetime, NEW.updated_at, NOW()) ELSE NULL END;
    NEW.layer2_response_time := CASE WHEN NULLIF(BTRIM(COALESCE(NEW.layer2_response, '')), '') IS NOT NULL THEN COALESCE(NEW.layer2_response_time, NEW.updated_at, NOW()) ELSE NULL END;
    NEW.layer3_response_time := CASE WHEN NULLIF(BTRIM(COALESCE(NEW.layer3_response, '')), '') IS NOT NULL THEN COALESCE(NEW.layer3_response_time, NEW.updated_at, NOW()) ELSE NULL END;
    RETURN NEW;
  END IF;

  IF (NEW.layer1_response IS DISTINCT FROM OLD.layer1_response)
     AND NULLIF(BTRIM(COALESCE(NEW.layer1_response, '')), '') IS NOT NULL THEN
    NEW.layer1_response_time := COALESCE(OLD.layer1_response_time, NOW());
  ELSIF NULLIF(BTRIM(COALESCE(NEW.layer1_response, '')), '') IS NULL THEN
    NEW.layer1_response_time := NULL;
  ELSE
    NEW.layer1_response_time := COALESCE(NEW.layer1_response_time, OLD.layer1_response_time);
  END IF;

  IF (NEW.layer2_response IS DISTINCT FROM OLD.layer2_response)
     AND NULLIF(BTRIM(COALESCE(NEW.layer2_response, '')), '') IS NOT NULL THEN
    NEW.layer2_response_time := COALESCE(OLD.layer2_response_time, NOW());
  ELSIF NULLIF(BTRIM(COALESCE(NEW.layer2_response, '')), '') IS NULL THEN
    NEW.layer2_response_time := NULL;
  ELSE
    NEW.layer2_response_time := COALESCE(NEW.layer2_response_time, OLD.layer2_response_time);
  END IF;

  IF (NEW.layer3_response IS DISTINCT FROM OLD.layer3_response)
     AND NULLIF(BTRIM(COALESCE(NEW.layer3_response, '')), '') IS NOT NULL THEN
    NEW.layer3_response_time := COALESCE(OLD.layer3_response_time, NOW());
  ELSIF NULLIF(BTRIM(COALESCE(NEW.layer3_response, '')), '') IS NULL THEN
    NEW.layer3_response_time := NULL;
  ELSE
    NEW.layer3_response_time := COALESCE(NEW.layer3_response_time, OLD.layer3_response_time);
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_escalation_layer_response_times ON public.escalations;
CREATE TRIGGER trg_escalation_layer_response_times
BEFORE INSERT OR UPDATE ON public.escalations
FOR EACH ROW EXECUTE FUNCTION public.stamp_escalation_layer_response_times();

COMMENT ON COLUMN public.escalations.layer1_response_time IS 'First time Layer 1 response text was saved; mirrored to Active!AK.';
COMMENT ON COLUMN public.escalations.layer2_response_time IS 'First time Layer 2 response text was saved; mirrored to Active!AL.';
COMMENT ON COLUMN public.escalations.layer3_response_time IS 'First time Layer 3 response text was saved; mirrored to Active!AM.';

-- ============================================================
-- ==== 036_layer_response_times_backfill.sql ====
-- ============================================================
-- Finish the historical backfill that 035 could not prove for rows imported
-- before the trigger existed. Never replace an existing first-response time and
-- never invent a Layer 2/3 time when no audit evidence exists.
UPDATE public.escalations e
SET layer1_response_time = CASE WHEN e.layer1_response_time IS NULL THEN COALESCE((
      SELECT a.created_at FROM public.audit_log a
      WHERE a.issue_id = e.issue_id AND a.field_name = 'layer1_response'
        AND NULLIF(BTRIM(COALESCE(a.new_value, '')), '') IS NOT NULL
      ORDER BY a.created_at ASC LIMIT 1
    ), e.issue_response_datetime) ELSE e.layer1_response_time END,
    layer2_response_time = CASE WHEN e.layer2_response_time IS NULL THEN (
      SELECT a.created_at FROM public.audit_log a
      WHERE a.issue_id = e.issue_id AND a.field_name = 'layer2_response'
        AND NULLIF(BTRIM(COALESCE(a.new_value, '')), '') IS NOT NULL
      ORDER BY a.created_at ASC LIMIT 1
    ) ELSE e.layer2_response_time END,
    layer3_response_time = CASE WHEN e.layer3_response_time IS NULL THEN (
      SELECT a.created_at FROM public.audit_log a
      WHERE a.issue_id = e.issue_id AND a.field_name = 'layer3_response'
        AND NULLIF(BTRIM(COALESCE(a.new_value, '')), '') IS NOT NULL
      ORDER BY a.created_at ASC LIMIT 1
    ) ELSE e.layer3_response_time END
WHERE (NULLIF(BTRIM(COALESCE(e.layer1_response, '')), '') IS NOT NULL AND e.layer1_response_time IS NULL)
   OR (NULLIF(BTRIM(COALESCE(e.layer2_response, '')), '') IS NOT NULL AND e.layer2_response_time IS NULL)
   OR (NULLIF(BTRIM(COALESCE(e.layer3_response, '')), '') IS NOT NULL AND e.layer3_response_time IS NULL);

-- ============================================================
-- ==== 037_response_within_status.sql ====
-- ============================================================
-- DB-owned Response Within (division Active!U).
--
-- Rules approved for the division sheets:
--   * Asia/Dhaka office hours are 12:00-20:00, Sunday through Saturday.
--   * Layer 1/2/3 durations are 1/2/2 office hours, chained sequentially.
--   * The highest answered layer wins over Overdue.
--   * Its response timestamp decides Responded vs Responded late.
--   * Response text without a reliable timestamp is Responded.
--   * With no response, show the active layer deadline, then Overdue.

CREATE OR REPLACE FUNCTION public.add_dhaka_office_hours(p_start timestamptz, p_hours numeric)
RETURNS timestamptz
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $function$
DECLARE
  t timestamptz := p_start;
  remaining interval := p_hours * interval '1 hour';
  local_ts timestamp;
  current_minutes integer;
  window_end timestamptz;
BEGIN
  IF p_start IS NULL OR p_hours IS NULL THEN
    RETURN NULL;
  END IF;

  LOOP
    local_ts := t AT TIME ZONE 'Asia/Dhaka';
    current_minutes := EXTRACT(HOUR FROM local_ts)::integer * 60
      + EXTRACT(MINUTE FROM local_ts)::integer;

    IF current_minutes < 12 * 60 THEN
      t := (local_ts::date + TIME '12:00:00') AT TIME ZONE 'Asia/Dhaka';
      CONTINUE;
    END IF;
    IF current_minutes >= 20 * 60 THEN
      t := ((local_ts::date + 1) + TIME '12:00:00') AT TIME ZONE 'Asia/Dhaka';
      CONTINUE;
    END IF;

    window_end := (local_ts::date + TIME '20:00:00') AT TIME ZONE 'Asia/Dhaka';
    IF remaining <= window_end - t THEN
      RETURN t + remaining;
    END IF;

    remaining := remaining - (window_end - t);
    t := ((local_ts::date + 1) + TIME '12:00:00') AT TIME ZONE 'Asia/Dhaka';
  END LOOP;
END;
$function$;

CREATE OR REPLACE FUNCTION public.dhaka_office_hours_start(p_submitted_at timestamptz)
RETURNS timestamptz
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $function$
DECLARE
  local_ts timestamp;
  current_minutes integer;
BEGIN
  IF p_submitted_at IS NULL THEN
    RETURN NULL;
  END IF;
  local_ts := p_submitted_at AT TIME ZONE 'Asia/Dhaka';
  current_minutes := EXTRACT(HOUR FROM local_ts)::integer * 60
    + EXTRACT(MINUTE FROM local_ts)::integer;

  IF current_minutes >= 12 * 60 AND current_minutes < 20 * 60 THEN
    RETURN p_submitted_at;
  END IF;
  IF current_minutes >= 20 * 60 THEN
    RETURN ((local_ts::date + 1) + TIME '12:00:00') AT TIME ZONE 'Asia/Dhaka';
  END IF;
  RETURN (local_ts::date + TIME '12:00:00') AT TIME ZONE 'Asia/Dhaka';
END;
$function$;

CREATE OR REPLACE FUNCTION public.format_response_within_deadline(
  p_deadline timestamptz,
  p_submitted_at timestamptz,
  p_layer integer
)
RETURNS text
LANGUAGE sql
STABLE
SET search_path = public
AS $function$
  SELECT CASE
    WHEN p_deadline IS NULL OR p_submitted_at IS NULL OR p_layer IS NULL THEN NULL
    WHEN (p_deadline AT TIME ZONE 'Asia/Dhaka')::date = (p_submitted_at AT TIME ZONE 'Asia/Dhaka')::date
      THEN 'Layer ' || p_layer || ' - ' || to_char(p_deadline AT TIME ZONE 'Asia/Dhaka', 'FMHH12:MI AM')
    ELSE 'Layer ' || p_layer || ' - ' || to_char(p_deadline AT TIME ZONE 'Asia/Dhaka', 'FMDD Mon FMHH12:MI AM')
  END;
$function$;

CREATE OR REPLACE FUNCTION public.calculate_response_within(
  p_submitted_at timestamptz,
  p_layer1_response text,
  p_layer1_response_time timestamptz,
  p_layer2_response text,
  p_layer2_response_time timestamptz,
  p_layer3_response text,
  p_layer3_response_time timestamptz,
  p_now timestamptz DEFAULT now()
)
RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $function$
DECLARE
  v_now timestamptz := COALESCE(p_now, now());
  v_start timestamptz;
  v_layer1 timestamptz;
  v_layer2 timestamptz;
  v_layer3 timestamptz;
  v_highest integer := 0;
  v_response_time timestamptz;
  v_deadline timestamptz;
BEGIN
  IF NULLIF(BTRIM(COALESCE(p_layer3_response, '')), '') IS NOT NULL THEN
    v_highest := 3;
    v_response_time := p_layer3_response_time;
  ELSIF NULLIF(BTRIM(COALESCE(p_layer2_response, '')), '') IS NOT NULL THEN
    v_highest := 2;
    v_response_time := p_layer2_response_time;
  ELSIF NULLIF(BTRIM(COALESCE(p_layer1_response, '')), '') IS NOT NULL THEN
    v_highest := 1;
    v_response_time := p_layer1_response_time;
  END IF;

  IF p_submitted_at IS NULL THEN
    RETURN CASE WHEN v_highest > 0 THEN 'Responded' ELSE '' END;
  END IF;

  v_start := public.dhaka_office_hours_start(p_submitted_at);
  v_layer1 := public.add_dhaka_office_hours(v_start, 1);
  v_layer2 := public.add_dhaka_office_hours(v_layer1, 2);
  v_layer3 := public.add_dhaka_office_hours(v_layer2, 2);

  IF v_highest > 0 THEN
    v_deadline := CASE v_highest
      WHEN 1 THEN v_layer1
      WHEN 2 THEN v_layer2
      WHEN 3 THEN v_layer3
    END;
    IF v_response_time IS NULL THEN
      RETURN 'Responded';
    END IF;
    IF v_response_time <= v_deadline THEN
      RETURN 'Responded';
    END IF;
    RETURN 'Responded late';
  END IF;

  IF v_now <= v_layer1 THEN
    RETURN public.format_response_within_deadline(v_layer1, p_submitted_at, 1);
  END IF;
  IF v_now <= v_layer2 THEN
    RETURN public.format_response_within_deadline(v_layer2, p_submitted_at, 2);
  END IF;
  IF v_now <= v_layer3 THEN
    RETURN public.format_response_within_deadline(v_layer3, p_submitted_at, 3);
  END IF;
  RETURN 'Overdue';
END;
$function$;

-- Batch RPC used by the division-sheet mirror. One explicit p_now keeps every
-- row in a run on the same instant.
CREATE OR REPLACE FUNCTION public.get_escalation_response_within(
  p_issue_ids text[],
  p_now timestamptz DEFAULT now()
)
RETURNS TABLE(issue_id text, response_within text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
  SELECT
    e.issue_id,
    public.calculate_response_within(
      e.submitted_at,
      e.layer1_response,
      e.layer1_response_time,
      e.layer2_response,
      e.layer2_response_time,
      e.layer3_response,
      e.layer3_response_time,
      COALESCE(p_now, now())
    ) AS response_within
  FROM public.escalations e
  WHERE e.issue_id = ANY(p_issue_ids);
$function$;

REVOKE ALL ON FUNCTION public.add_dhaka_office_hours(timestamptz, numeric) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.dhaka_office_hours_start(timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.format_response_within_deadline(timestamptz, timestamptz, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.calculate_response_within(timestamptz, text, timestamptz, text, timestamptz, text, timestamptz, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_escalation_response_within(text[], timestamptz) FROM PUBLIC;

-- REPLAY GUARD: service_role is a Supabase-managed role; skip the grant on a
-- plain PostgreSQL database where the role does not exist.
DO $replay$
BEGIN
  GRANT EXECUTE ON FUNCTION public.get_escalation_response_within(text[], timestamptz) TO service_role;
EXCEPTION WHEN undefined_object THEN
  RAISE NOTICE '037 grant skipped: role service_role not present';
END $replay$;

COMMENT ON FUNCTION public.get_escalation_response_within(text[], timestamptz) IS 'Calculates division Active!U Response Within values from escalations using Asia/Dhaka 12:00-20:00 daily office hours.';

-- ============================================================
-- ==== 038_analytics_route_indexes.sql ====
-- ============================================================
-- Indexes for the paged route analytics reads. This file is SQL-only: do not apply it
-- until the migration is reviewed and approved for the target Supabase project.
CREATE INDEX IF NOT EXISTS escalations_route_ir_analytics_idx
  ON public.escalations (issue_id, submitted_at)
  WHERE route_ir = true;

CREATE INDEX IF NOT EXISTS escalations_route_central_sort_analytics_idx
  ON public.escalations (issue_id, submitted_at)
  WHERE route_central_sort = true;

CREATE INDEX IF NOT EXISTS escalations_route_tnl_analytics_idx
  ON public.escalations (issue_id, submitted_at)
  WHERE route_tnl = true;

-- ============================================================
-- ==== 038_cm_pick_justification_reasons.sql ====
-- ============================================================
-- CM pick justifications are selected from a fixed dropdown instead of free text.
-- Keep legacy free-text rows readable, but remove the old 20-character minimum so
-- every supported dropdown reason can be stored. The API validates new values.
ALTER TABLE public.pick_justifications
  DROP CONSTRAINT IF EXISTS pick_justifications_justification_check;

ALTER TABLE public.pick_justifications
  ADD CONSTRAINT pick_justifications_justification_check
  CHECK (char_length(btrim(justification)) > 0);

-- ============================================================
-- ==== 039_reescalation_columns.sql ====
-- ============================================================
-- Re-escalation tracking columns on escalations
alter table public.escalations
  add column if not exists times_issue_escalated integer not null default 0,
  add column if not exists reference_issue_id text,
  add column if not exists reescalation_reason text;

create index if not exists escalations_reference_issue_id_idx
  on public.escalations (reference_issue_id)
  where reference_issue_id is not null;

-- ============================================================
-- ==== 040_kam_feedback_outcomes.sql ====
-- ============================================================
-- KAM feedback: add the two new outcomes used by the tracker card and drawer.
ALTER TABLE public.escalations DROP CONSTRAINT IF EXISTS escalations_kam_feedback_status_check;
ALTER TABLE public.escalations ADD CONSTRAINT escalations_kam_feedback_status_check
  CHECK (kam_feedback_status IN (
    'Pending',
    'Resolved',
    'Not Resolved',
    'Improper Remarks',
    'Auto Resolved (HUB No Response)',
    'Not executed as requested'
  ));

-- ============================================================
-- ==== 041_feedback_justification_no_min_length.sql ====
-- ============================================================
-- KAM feedback justifications are required, but no longer have a 20-character minimum.
ALTER TABLE public.kam_feedback_justifications
  DROP CONSTRAINT IF EXISTS kam_feedback_justifications_justification_check;

ALTER TABLE public.kam_feedback_justifications
  ADD CONSTRAINT kam_feedback_justifications_justification_check
  CHECK (char_length(btrim(justification)) > 0);

-- ============================================================
-- ==== 042_category_routing_lmh_fmh.sql ====
-- ============================================================
-- 042: LMH (Last Mile) and FMH (Pickup hub) routing values (Category Master refresh, 5 Dec 2026).
-- Both still route to the HUB sheet (locked box); the distinct value tells the form which Hive
-- lookup the CarryBee Hive to Tracker extension runs: LMH -> Last Mile, FMH -> Pickup hub.
-- Needs approval before it is applied to Supabase (DDL).
ALTER TABLE public.category_master
  DROP CONSTRAINT IF EXISTS category_master_routing_sheet_check,
  ADD CONSTRAINT category_master_routing_sheet_check
  CHECK (routing_sheet IN ('HUB','LMH','FMH','IR','Central Sort','TNL','Tech','Accounts','KAM'));
-- ----------------------------------------------------------------------------
-- PART 2 — REPORTING VIEWS (one view per reporting format)
-- ----------------------------------------------------------------------------
-- Created after the schema replay above. Views are range-agnostic: filter
-- submitted_at (or the day column) at query time. Durations are hours and are
-- NULL when a timestamp is missing or inverted — the same guards
-- lib/analytics.js applies (PR #79). The JS engine remains the authority for
-- feedback / CM-pick / follow-up rule scoring and per-user segment scoping.

-- 1) Cohort: the same rows every JS report uses (archived and OLD- legacy
--    imports excluded — see lib/dailyReport.js).
CREATE OR REPLACE VIEW public.report_source AS
SELECT *
FROM public.escalations
WHERE NOT is_archived
  AND issue_id NOT LIKE 'OLD-%';

-- 2) Derived metric columns on the cohort.
CREATE OR REPLACE VIEW public.report_rows AS
SELECT e.*
  -- Mirrors lib/categorySla.js isResolutionComplete().
  , (e.issue_status = 'Closed'
     OR e.ops_issue_status = 'Resolved'
     OR lower(btrim(COALESCE(e.ops_status, ''))) = 'completed'
     OR e.completed_at IS NOT NULL) AS is_complete
  -- Duration cohorts: NULL when missing or end-before-start (durationHours).
  , CASE WHEN e.issue_response_datetime IS NOT NULL AND e.issue_response_datetime >= e.submitted_at
         THEN extract(epoch FROM (e.issue_response_datetime - e.submitted_at)) / 3600 END AS response_hours
  , CASE WHEN e.completed_at IS NOT NULL AND e.completed_at >= e.submitted_at
         THEN extract(epoch FROM (e.completed_at - e.submitted_at)) / 3600 END AS completion_hours
  , CASE WHEN e.feedback_given_at IS NOT NULL AND e.feedback_given_at >= e.submitted_at
         THEN extract(epoch FROM (e.feedback_given_at - e.submitted_at)) / 3600 END AS resolve_hours
  , CASE WHEN e.feedback_given_at IS NOT NULL AND e.completed_at IS NOT NULL
          AND e.feedback_given_at >= e.completed_at
         THEN extract(epoch FROM (e.feedback_given_at - e.completed_at)) / 3600 END AS kam_lag_hours
  -- Rule evidence: mirrors businessPickAt() (business_pick_time, else submitted
  -- for non-CM rows) and resolutionCompletionAt() (completed_at, else Updated At
  -- for status-completed rows). business_pick_time predates this repo's
  -- migrations, so read it through to_jsonb for portability.
  , CASE WHEN to_jsonb(e)->>'business_pick_time' IS NOT NULL
           THEN extract(epoch FROM ((to_jsonb(e)->>'business_pick_time')::timestamptz - e.submitted_at)) / 3600
         WHEN e.cm_assigned = FALSE THEN 0
    END AS pick_hours
  , CASE WHEN e.completed_at IS NOT NULL THEN e.completed_at
         WHEN (e.issue_status = 'Closed'
            OR e.ops_issue_status = 'Resolved'
            OR lower(btrim(COALESCE(e.ops_status, ''))) = 'completed')
         THEN e.updated_at
    END AS resolution_done_at
  -- Rule due times: lib/sla.js commentHours = 2h, analyticsRules pick = 4h,
  -- resolution SLA in days from category_master by zone (fallback 72h).
  , e.submitted_at + INTERVAL '2 hours' AS first_comment_due_at
  , e.submitted_at + INTERVAL '4 hours' AS business_pick_due_at
  , e.submitted_at + COALESCE((
      SELECT CASE e.zone
               WHEN 'ISD' THEN c.sla_isd
               WHEN 'OSD' THEN c.sla_osd
               WHEN 'CTG' THEN c.sla_ctg
             END * INTERVAL '1 day'
      FROM public.category_master c
      WHERE c.side = 'requester'
        AND c.is_active
        AND btrim(c.category) = btrim(e.issue_category)
        AND btrim(c.sub_category) = btrim(e.issue_sub_category)
        AND ((e.zone = 'ISD' AND c.sla_isd > 0)
          OR (e.zone = 'OSD' AND c.sla_osd > 0)
          OR (e.zone = 'CTG' AND c.sla_ctg > 0))
    ), INTERVAL '72 hours') AS resolution_due_at
FROM public.report_source e;

-- 3) Open-state flags on top of the metric columns (same classify() semantics
--    as lib/analyticsRules.js: pending/overdue need an open issue and no done).
CREATE OR REPLACE VIEW public.report_eval AS
SELECT r.*
  , (NOT r.is_complete AND r.issue_response_datetime IS NULL
     AND now() > r.first_comment_due_at) AS comment_overdue
  , (NOT r.is_complete AND r.pick_hours IS NULL
     AND now() > r.business_pick_due_at) AS pick_overdue
  , (NOT r.is_complete AND r.resolution_done_at IS NULL
     AND now() > r.resolution_due_at) AS resolution_overdue
  , ((NOT r.is_complete AND r.issue_response_datetime IS NULL
      AND now() > r.first_comment_due_at)
     OR (NOT r.is_complete AND r.pick_hours IS NULL
         AND now() > r.business_pick_due_at)
     OR (NOT r.is_complete AND r.resolution_done_at IS NULL
         AND now() > r.resolution_due_at)) AS sla_breached
  , floor(extract(epoch FROM (now() - r.submitted_at)) / 86400)::int AS open_days
FROM public.report_rows r;

-- 4) Burning issues — the daily report's attention list. JS reasons use the
--    rule-specific attention kinds (top 8 only); here every breached issue is
--    flagged with the generic 'SLA breach' reason instead.
CREATE OR REPLACE VIEW public.report_burning_issues AS
SELECT
  issue_id,
  email AS raiser_email,
  zone,
  concern_hub,
  issue_category,
  priority_scale,
  submitted_at,
  round(extract(epoch FROM (now() - submitted_at)) / 3600)::int AS age_hours,
  array_remove(ARRAY[
    CASE WHEN sla_breached THEN 'SLA breach' END,
    CASE WHEN priority_scale = 'P1' THEN 'P1 open' END,
    CASE WHEN now() - submitted_at > INTERVAL '48 hours' THEN 'Open over 48 hours' END
  ], NULL) AS reasons
FROM public.report_eval
WHERE NOT is_complete
  AND (sla_breached
    OR priority_scale = 'P1'
    OR now() - submitted_at > INTERVAL '48 hours')
ORDER BY (priority_scale = 'P1') DESC, age_hours DESC;

-- 5) Daily email report portfolio (buildDailyReport → portfolio block).
CREATE OR REPLACE VIEW public.report_daily_portfolio AS
SELECT
  count(*) AS total,
  count(*) FILTER (WHERE NOT is_complete) AS open,
  count(*) FILTER (WHERE is_complete) AS resolved,
  round(100.0 * count(*) FILTER (WHERE is_complete) / NULLIF(count(*), 0), 1) AS resolved_pct,
  count(*) FILTER (WHERE NOT is_complete AND priority_scale = 'P1') AS p1_open,
  count(*) FILTER (WHERE NOT is_complete AND priority_scale = 'P2') AS p2_open,
  count(*) FILTER (WHERE NOT is_complete AND pick_hours IS NULL) AS unpicked,
  count(*) FILTER (WHERE NOT is_complete AND issue_response_datetime IS NULL) AS awaiting_first_comment,
  -- Approximate current SLA overdue: the three duration rules only. Feedback,
  -- CM-pick and follow-up breaches stay in the JS engine.
  count(*) FILTER (WHERE sla_breached) AS breaches_approx,
  count(*) FILTER (WHERE (submitted_at AT TIME ZONE 'Asia/Dhaka')::date
                        = (now() AT TIME ZONE 'Asia/Dhaka')::date) AS today_new,
  (SELECT count(*) FROM public.report_burning_issues) AS burning_total,
  (SELECT count(*) FROM public.escalations
    WHERE NOT is_archived AND issue_id LIKE 'OLD-%'
      AND issue_status <> 'Closed' AND ops_issue_status <> 'Resolved') AS legacy_open
FROM public.report_eval;

-- 6) Report recipient plan (lib/dailyReport.js recipientPlan: admin and CM lead
--    see everything; team leads see their own teams).
CREATE OR REPLACE VIEW public.report_recipients AS
SELECT
  email,
  display_name AS name,
  CASE WHEN role IN ('admin', 'cm_lead') THEN 'all'
       WHEN role = 'team_lead' AND teams <> '{}' THEN 'teams'
  END AS scope,
  teams
FROM public.users_roles
WHERE is_active
  AND (role IN ('admin', 'cm_lead')
    OR (role = 'team_lead' AND teams <> '{}'));

-- 7) Daily report team sections (per-team rows the email renders).
CREATE OR REPLACE VIEW public.report_team_sections AS
WITH member_teams AS (
  SELECT u.email, t AS team
  FROM public.users_roles u
  CROSS JOIN LATERAL unnest(u.teams) AS t
  WHERE u.is_active AND u.teams <> '{}'
)
SELECT
  mt.team,
  (SELECT COALESCE(u.display_name, u.email) FROM public.users_roles u
    WHERE u.is_active AND u.role = 'team_lead' AND mt.team = ANY(u.teams)
    LIMIT 1) AS lead,
  count(*) AS issues,
  count(*) FILTER (WHERE NOT e.is_complete) AS open,
  count(*) FILTER (WHERE e.is_complete) AS resolved,
  round(100.0 * count(*) FILTER (WHERE e.is_complete) / NULLIF(count(*), 0), 1) AS resolved_pct,
  count(*) FILTER (WHERE NOT e.is_complete AND e.priority_scale = 'P1') AS p1_open,
  count(*) FILTER (WHERE e.sla_breached) AS breaches_approx,
  count(*) FILTER (WHERE NOT e.is_complete AND e.pick_hours IS NULL) AS unpicked,
  -- First-comment on-time = met / (met + late + overdue), like RuleScorecard.
  round(100.0 * count(*) FILTER (WHERE e.issue_response_datetime IS NOT NULL
                                 AND e.issue_response_datetime <= e.first_comment_due_at)
        / NULLIF(count(*) FILTER (WHERE e.issue_response_datetime IS NOT NULL
            OR (e.issue_response_datetime IS NULL AND NOT e.is_complete
                AND now() > e.first_comment_due_at)), 0), 1) AS response_sla_pct,
  count(*) FILTER (WHERE (e.submitted_at AT TIME ZONE 'Asia/Dhaka')::date
                        = (now() AT TIME ZONE 'Asia/Dhaka')::date) AS today_new,
  (SELECT count(*) FROM public.report_burning_issues b
     JOIN member_teams m2 ON m2.email = b.raiser_email
    WHERE m2.team = mt.team) AS burning_count
FROM member_teams mt
JOIN public.report_eval e ON e.email = mt.email
GROUP BY mt.team
ORDER BY mt.team;

-- 8) Metric #1 — avg time for KAM to resolve (feedback given − submitted),
--    with the KAM lag after Ops as the secondary number. One ALL row included.
CREATE OR REPLACE VIEW public.report_metric_kam_resolve AS
SELECT
  grouping(email) = 1 AS is_total,
  COALESCE(email, '(all KAMs)') AS kam_email,
  count(*) AS resolved_by_kam,
  round(avg(resolve_hours), 1) AS avg_resolve_hours,
  count(kam_lag_hours) AS lag_count,
  round(avg(kam_lag_hours), 1) AS avg_kam_lag_hours
FROM public.report_rows
WHERE resolve_hours IS NOT NULL
GROUP BY GROUPING SETS ((email), ())
ORDER BY is_total DESC, avg_resolve_hours DESC NULLS LAST;

-- 9) Metric #2 — Ops-KAM pick & close by KAM from ops_issues (two separate
--    numbers: avg pick in minutes, avg close in hours). Mirrors
--    buildKamOpsPerformance(): non-negative durations only.
CREATE OR REPLACE VIEW public.report_metric_ops_kam_pick_close AS
SELECT
  grouping(kam_name) = 1 AS is_total,
  COALESCE(kam_name, 'Not set') AS kam,
  count(*) AS issues,
  count(*) FILTER (WHERE raised_at IS NOT NULL AND picked_at IS NOT NULL
                   AND picked_at >= raised_at) AS picked,
  round(avg(extract(epoch FROM (picked_at - raised_at)) / 60)
        FILTER (WHERE raised_at IS NOT NULL AND picked_at IS NOT NULL
                AND picked_at >= raised_at), 1) AS avg_pick_mins,
  count(*) FILTER (WHERE raised_at IS NOT NULL AND closed_at IS NOT NULL
                   AND closed_at >= raised_at) AS closed,
  round(avg(extract(epoch FROM (closed_at - raised_at)) / 3600)
        FILTER (WHERE raised_at IS NOT NULL AND closed_at IS NOT NULL
                AND closed_at >= raised_at), 1) AS avg_close_hours
FROM public.ops_issues
GROUP BY GROUPING SETS ((kam_name), ())
ORDER BY is_total DESC, issues DESC;

-- 10) Metrics #3 and #4 — per-hub response and completion averages plus the
--     first-comment SLA rate (the league table's columns).
CREATE OR REPLACE VIEW public.report_hub_performance AS
SELECT
  concern_hub AS hub,
  min(zone) AS zone,
  count(*) AS total,
  count(response_hours) AS responded,
  round(avg(response_hours), 1) AS avg_response_hours,
  round((percentile_cont(0.5) WITHIN GROUP (ORDER BY response_hours)
         FILTER (WHERE response_hours IS NOT NULL))::numeric, 1) AS median_response_hours,
  count(completion_hours) AS completed,
  round(avg(completion_hours), 1) AS avg_completion_hours,
  round(100.0 * count(*) FILTER (WHERE issue_response_datetime IS NOT NULL
                                 AND issue_response_datetime <= first_comment_due_at)
        / NULLIF(count(*) FILTER (WHERE issue_response_datetime IS NOT NULL
            OR (issue_response_datetime IS NULL AND NOT is_complete
                AND now() > first_comment_due_at)), 0), 1) AS response_sla_pct
FROM public.report_rows
WHERE concern_hub IS NOT NULL
GROUP BY concern_hub;

-- 11) Metrics #5 and #6 — hub league: qualified hubs (≥5 issues with a median
--     response) ranked both ways. Top 10 = rank_fastest ≤ 10, worst 10 =
--     rank_slowest ≤ 10. Mirrors hubLeague in lib/analytics.js
--     (HUB_LEAGUE_MIN = 5, median response asc/desc, total desc tie-break).
CREATE OR REPLACE VIEW public.report_hub_league AS
SELECT
  h.*,
  row_number() OVER (ORDER BY h.median_response_hours ASC, h.total DESC) AS rank_fastest,
  row_number() OVER (ORDER BY h.median_response_hours DESC, h.total DESC) AS rank_slowest
FROM public.report_hub_performance h
WHERE h.total >= 5
  AND h.median_response_hours IS NOT NULL
ORDER BY rank_fastest;

-- 12) Leaderboard by raiser (KAM/MX segment rows of the dashboard switcher).
CREATE OR REPLACE VIEW public.report_leaderboard_kam AS
SELECT
  email,
  count(*) AS total,
  count(*) FILTER (WHERE NOT is_complete) AS open,
  count(*) FILTER (WHERE is_complete) AS resolved,
  round(100.0 * count(*) FILTER (WHERE is_complete) / NULLIF(count(*), 0), 1) AS resolved_pct,
  count(response_hours) AS responded,
  round(100.0 * count(response_hours) / NULLIF(count(*), 0), 1) AS response_rate_pct,
  round(avg(resolve_hours), 1) AS avg_resolve_hours,
  round((percentile_cont(0.5) WITHIN GROUP (ORDER BY response_hours)
         FILTER (WHERE response_hours IS NOT NULL))::numeric, 1) AS median_response_hours,
  count(*) FILTER (WHERE sla_breached) AS breaches
FROM public.report_eval
GROUP BY email
ORDER BY total DESC, email;

-- 13) Leaderboard by CM owner (CM segment of the dashboard switcher). The
--     owner is escalations.cm_owner_email (set round-robin at raise).
CREATE OR REPLACE VIEW public.report_leaderboard_cm AS
SELECT
  cm_owner_email,
  count(*) AS total,
  count(*) FILTER (WHERE NOT is_complete) AS open,
  count(*) FILTER (WHERE is_complete) AS resolved,
  round(100.0 * count(*) FILTER (WHERE is_complete) / NULLIF(count(*), 0), 1) AS resolved_pct,
  count(response_hours) AS responded,
  round(avg(resolve_hours), 1) AS avg_resolve_hours,
  round((percentile_cont(0.5) WITHIN GROUP (ORDER BY response_hours)
         FILTER (WHERE response_hours IS NOT NULL))::numeric, 1) AS median_response_hours,
  count(*) FILTER (WHERE sla_breached) AS breaches
FROM public.report_eval
WHERE cm_owner_email IS NOT NULL
GROUP BY cm_owner_email
ORDER BY total DESC, cm_owner_email;

-- 14) Escalation-flow trend, one row per Asia/Dhaka day (filter to the window
--     you need: day >= current_date - N). Picked/responded/completed count by
--     their own stamp, so a row can land on a different day than submitted.
CREATE OR REPLACE VIEW public.report_trend_daily AS
WITH days AS (
  SELECT generate_series(
    COALESCE((SELECT min((submitted_at AT TIME ZONE 'Asia/Dhaka')::date)
                FROM public.report_source),
             (now() AT TIME ZONE 'Asia/Dhaka')::date),
    (now() AT TIME ZONE 'Asia/Dhaka')::date,
    INTERVAL '1 day')::date AS day
)
SELECT
  d.day,
  (SELECT count(*) FROM public.report_source r
    WHERE (r.submitted_at AT TIME ZONE 'Asia/Dhaka')::date = d.day) AS submitted,
  (SELECT count(*) FROM public.report_source r
    WHERE r.issue_pick_time IS NOT NULL
      AND (r.issue_pick_time AT TIME ZONE 'Asia/Dhaka')::date = d.day) AS picked,
  (SELECT count(*) FROM public.report_source r
    WHERE r.issue_response_datetime IS NOT NULL
      AND (r.issue_response_datetime AT TIME ZONE 'Asia/Dhaka')::date = d.day) AS responded,
  (SELECT count(*) FROM public.report_source r
    WHERE r.completed_at IS NOT NULL
      AND (r.completed_at AT TIME ZONE 'Asia/Dhaka')::date = d.day) AS completed
FROM days d
ORDER BY d.day;

-- 15) Priority mix (open donut on the dashboard).
CREATE OR REPLACE VIEW public.report_priority_mix AS
SELECT
  priority_scale AS label,
  count(*) AS total,
  count(*) FILTER (WHERE NOT is_complete) AS open
FROM public.report_eval
GROUP BY priority_scale
ORDER BY priority_scale;

-- 16) Top categories by volume.
CREATE OR REPLACE VIEW public.report_category_volume AS
SELECT
  issue_category AS label,
  count(*) AS count
FROM public.report_eval
WHERE issue_category IS NOT NULL
GROUP BY issue_category
ORDER BY count DESC, label;

-- 17) Zone status (open / resolved / approximate breaches per zone).
CREATE OR REPLACE VIEW public.report_zone_status AS
SELECT
  zone,
  count(*) AS total,
  count(*) FILTER (WHERE NOT is_complete) AS open,
  count(*) FILTER (WHERE is_complete) AS resolved,
  count(*) FILTER (WHERE sla_breached) AS breaches_approx
FROM public.report_eval
GROUP BY zone
ORDER BY zone;

-- 18) Ageing buckets for open issues (matches lib/analytics.js ageing).
CREATE OR REPLACE VIEW public.report_ageing AS
SELECT
  CASE WHEN open_days < 2 THEN '0–1 day'
       WHEN open_days < 5 THEN '2–4 days'
       ELSE '5+ days' END AS label,
  count(*) AS count
FROM public.report_eval
WHERE NOT is_complete
GROUP BY 1
ORDER BY min(open_days);

-- 19) SLA rule health for the three duration rules — met / late / overdue /
--     pending buckets with the on-time rate. Feedback, CM-pick and follow-up
--     rules depend on phase state kept only in the JS engine, so they are not
--     duplicated here.
CREATE OR REPLACE VIEW public.report_sla_rule_health AS
WITH buckets AS (
  SELECT
    'first_comment' AS rule,
    'First comment' AS label,
    count(*) FILTER (WHERE issue_response_datetime IS NOT NULL
                     AND issue_response_datetime <= first_comment_due_at) AS met,
    count(*) FILTER (WHERE issue_response_datetime IS NOT NULL
                     AND issue_response_datetime > first_comment_due_at) AS late,
    count(*) FILTER (WHERE issue_response_datetime IS NULL AND NOT is_complete
                     AND now() > first_comment_due_at) AS overdue,
    count(*) FILTER (WHERE issue_response_datetime IS NULL AND NOT is_complete
                     AND now() <= first_comment_due_at) AS pending,
    count(*) FILTER (WHERE issue_response_datetime IS NULL AND is_complete) AS excluded
  FROM public.report_eval
  UNION ALL
  SELECT
    'business_pick', 'Business pick',
    count(*) FILTER (WHERE pick_hours IS NOT NULL AND pick_hours <= 4),
    count(*) FILTER (WHERE pick_hours > 4),
    count(*) FILTER (WHERE pick_hours IS NULL AND NOT is_complete
                     AND now() > business_pick_due_at),
    count(*) FILTER (WHERE pick_hours IS NULL AND NOT is_complete
                     AND now() <= business_pick_due_at),
    count(*) FILTER (WHERE pick_hours IS NULL AND is_complete)
  FROM public.report_eval
  UNION ALL
  SELECT
    'resolution', 'Resolution',
    count(*) FILTER (WHERE resolution_done_at IS NOT NULL
                     AND resolution_done_at <= resolution_due_at),
    count(*) FILTER (WHERE resolution_done_at IS NOT NULL
                     AND resolution_done_at > resolution_due_at),
    count(*) FILTER (WHERE resolution_done_at IS NULL AND NOT is_complete
                     AND now() > resolution_due_at),
    count(*) FILTER (WHERE resolution_done_at IS NULL AND NOT is_complete
                     AND now() <= resolution_due_at),
    count(*) FILTER (WHERE resolution_done_at IS NULL AND is_complete)
  FROM public.report_eval
)
SELECT
  rule,
  label,
  met,
  late,
  overdue,
  pending,
  excluded,
  round(100.0 * met / NULLIF(met + late + overdue, 0), 1) AS on_time_pct
FROM buckets
ORDER BY CASE rule WHEN 'first_comment' THEN 1 WHEN 'business_pick' THEN 2 ELSE 3 END;

-- 20) KAM feedback outcomes for closed issues (matches feedbackOutcomes in
--     lib/analytics.js; 'No feedback yet' covers Pending and empty status).
CREATE OR REPLACE VIEW public.report_feedback_outcomes AS
SELECT
  CASE WHEN kam_feedback_status IN (
             'Resolved', 'Not Resolved', 'Improper Remarks',
             'Auto Resolved (HUB No Response)', 'Not executed as requested')
       THEN kam_feedback_status
       ELSE 'No feedback yet' END AS label,
  count(*) AS count
FROM public.report_eval
WHERE is_complete
GROUP BY 1
ORDER BY min(CASE kam_feedback_status
  WHEN 'Resolved' THEN 1
  WHEN 'Not Resolved' THEN 2
  WHEN 'Improper Remarks' THEN 3
  WHEN 'Auto Resolved (HUB No Response)' THEN 4
  WHEN 'Not executed as requested' THEN 5
  ELSE 6 END);

-- 21) Division layer-response mirror rows — the per-issue grain the
--     15-minute division cron writes to the division sheets
--     (app/api/cron/division-response-times), with hour durations added.
CREATE OR REPLACE VIEW public.report_division_layer_response AS
SELECT
  issue_id,
  division,
  concern_hub,
  submitted_at,
  layer1_response_time,
  layer2_response_time,
  layer3_response_time,
  CASE WHEN layer1_response_time IS NOT NULL AND layer1_response_time >= submitted_at
       THEN round((extract(epoch FROM (layer1_response_time - submitted_at)) / 3600)::numeric, 1)
  END AS layer1_hours,
  CASE WHEN layer2_response_time IS NOT NULL AND layer2_response_time >= submitted_at
       THEN round((extract(epoch FROM (layer2_response_time - submitted_at)) / 3600)::numeric, 1)
  END AS layer2_hours,
  CASE WHEN layer3_response_time IS NOT NULL AND layer3_response_time >= submitted_at
       THEN round((extract(epoch FROM (layer3_response_time - submitted_at)) / 3600)::numeric, 1)
  END AS layer3_hours
FROM public.report_source
WHERE division IS NOT NULL
  AND (layer1_response_time IS NOT NULL
    OR layer2_response_time IS NOT NULL
    OR layer3_response_time IS NOT NULL)
ORDER BY division, submitted_at DESC;
