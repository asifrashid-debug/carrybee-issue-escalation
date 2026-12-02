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
