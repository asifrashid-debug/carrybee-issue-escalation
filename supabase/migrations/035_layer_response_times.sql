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
