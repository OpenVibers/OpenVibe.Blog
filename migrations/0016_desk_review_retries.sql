-- phase: expand
-- One published digest has one review. Keep the review's retry budget separate
-- from attempts to write the digest. A crashed review worker's claim expires.
ALTER TABLE blog_desk_posts ADD COLUMN IF NOT EXISTS review_failures integer NOT NULL DEFAULT 0;
ALTER TABLE blog_desk_posts ADD COLUMN IF NOT EXISTS review_not_before bigint NOT NULL DEFAULT 0;
ALTER TABLE blog_desk_posts ADD COLUMN IF NOT EXISTS review_claim_id text;
