-- phase: expand
-- One published digest has one review. Keep the review's retry budget separate
-- from attempts to write the digest. A crashed review worker's claim expires.
-- review_round is part of the review's AI key and target: a staff hide moves it on, so a
-- run (or a cached answer) from before the hide is never used once it is shown again.
ALTER TABLE blog_desk_posts ADD COLUMN IF NOT EXISTS review_failures integer NOT NULL DEFAULT 0;
ALTER TABLE blog_desk_posts ADD COLUMN IF NOT EXISTS review_not_before bigint NOT NULL DEFAULT 0;
ALTER TABLE blog_desk_posts ADD COLUMN IF NOT EXISTS review_claim_id text;
ALTER TABLE blog_desk_posts ADD COLUMN IF NOT EXISTS review_round integer NOT NULL DEFAULT 0;
