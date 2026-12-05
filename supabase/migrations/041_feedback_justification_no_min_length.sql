-- KAM feedback justifications are required, but no longer have a 20-character minimum.
ALTER TABLE public.kam_feedback_justifications
  DROP CONSTRAINT IF EXISTS kam_feedback_justifications_justification_check;

ALTER TABLE public.kam_feedback_justifications
  ADD CONSTRAINT kam_feedback_justifications_justification_check
  CHECK (char_length(btrim(justification)) > 0);