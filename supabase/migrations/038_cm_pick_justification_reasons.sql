-- CM pick justifications are selected from a fixed dropdown instead of free text.
-- Keep legacy free-text rows readable, but remove the old 20-character minimum so
-- every supported dropdown reason can be stored. The API validates new values.
ALTER TABLE public.pick_justifications
  DROP CONSTRAINT IF EXISTS pick_justifications_justification_check;

ALTER TABLE public.pick_justifications
  ADD CONSTRAINT pick_justifications_justification_check
  CHECK (char_length(btrim(justification)) > 0);
