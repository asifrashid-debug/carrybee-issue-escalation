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
