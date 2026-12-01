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
