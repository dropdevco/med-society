-- 0103: remember when a patient was e-mailed their "How did your visit go?" link.
--
-- api/visit-feedback-ask.ts sends the link from Admin → Inquiries (a button)
-- and, once VISIT_FEEDBACK_AUTO=on, from a daily job the day after a visit the
-- team marked "attended" (0080). The job must send each link once only, and
-- never again after the button sent it. It claims a question by setting this
-- column where it is still empty, and clears it again when the send fails, so
-- the next day's run retries.
--
-- Read and written only by the function with the service role. Holds a time,
-- nothing about the visit or the patient. Needs 0009; the job also needs 0074
-- (visit_feedback) and 0080 (visit_outcome). Safe to run twice.

alter table public.patient_inquiries add column if not exists feedback_asked_at timestamptz;

comment on column public.patient_inquiries.feedback_asked_at is
    'When the "How did your visit go?" link was e-mailed (api/visit-feedback-ask.ts, button or daily job). Empty: never sent.';

-- Rollback (stop the job first: unset VISIT_FEEDBACK_AUTO):
--   alter table public.patient_inquiries drop column if exists feedback_asked_at;
