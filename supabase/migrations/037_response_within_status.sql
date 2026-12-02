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

GRANT EXECUTE ON FUNCTION public.get_escalation_response_within(text[], timestamptz) TO service_role;

COMMENT ON FUNCTION public.get_escalation_response_within(text[], timestamptz) IS 'Calculates division Active!U Response Within values from escalations using Asia/Dhaka 12:00-20:00 daily office hours.';
