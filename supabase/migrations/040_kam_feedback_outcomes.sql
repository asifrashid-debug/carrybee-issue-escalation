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
