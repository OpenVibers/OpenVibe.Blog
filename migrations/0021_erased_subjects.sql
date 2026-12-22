-- phase: expand
-- Accounts erased here (plan card 34, SRC-04; server/domain/erasure-guard.js): a hash of the id, never the id. A publish
-- or a schedule still in flight when the erasure ran finds it and names nobody, so no receipt or scheduled publish can
-- name the person after their erasure.
CREATE TABLE IF NOT EXISTS blog_erased_subjects (
    erased_key text PRIMARY KEY,
    erased_at bigint NOT NULL
);
