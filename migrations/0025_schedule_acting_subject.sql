-- phase: expand
-- The person a scheduled publish was made for (plan card 34, SRC-04): a due publish checks that this person may still
-- publish the post on its blog. scheduled_by names a person on the receipt and stays NULL when a service made the job
-- for them (X-OV-Origin ai); acting_subject is the person either way. Rows made before this column fall back to
-- scheduled_by. An account deletion clears both; a row with neither is a person since erased, and their job is refused.
ALTER TABLE blog_schedule_requesters ADD COLUMN IF NOT EXISTS acting_subject text;
