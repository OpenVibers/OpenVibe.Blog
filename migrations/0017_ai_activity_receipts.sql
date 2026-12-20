-- phase: expand
-- AI activity receipts (item 172, plan-ai-activity-1217): one durable receipt per post that has
-- counted as public AI work. The receipt is the private receipt-to-publication reference
-- (post_id -> emitted event_id, both Blog-internal): the public/internal ai.activity envelope
-- carries neither, and Network verifies current visibility against this reference before
-- counting, instead of trusting the raw event. The unique post_id makes counting exactly-once
-- per post across manual, scheduled, pipeline, editor and share paths, however often the post
-- is unpublished/republished or flips visibility.
CREATE TABLE IF NOT EXISTS ai_activity_receipts (
    post_id text PRIMARY KEY,
    event_id text NOT NULL DEFAULT '',
    created_at bigint NOT NULL
);
