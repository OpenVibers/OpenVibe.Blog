-- phase: expand
-- Blog keys (11-29, the owner: "I need to be able to give Maticus the docs so his AI can interact with the blog
-- system"): a person makes a key at openvibe.blog/write/keys and gives it to their bot, which then posts as them
-- through /api/v1 (Authorization: Bearer ovbk_…). Only the key's SHA-256 is kept; the key is shown once.
-- A key acts as its person (their blogs, their roles); it never makes keys and never gives a person's review.
-- `ai` keys mark what they write as AI-assisted (authorship hybrid). Expand only.
CREATE TABLE IF NOT EXISTS blog_api_keys (
    id text PRIMARY KEY,
    subject text NOT NULL,
    username text,
    display_name text,
    label text NOT NULL,
    prefix text NOT NULL,
    key_hash text NOT NULL UNIQUE,
    ai boolean NOT NULL DEFAULT true,
    created_at bigint NOT NULL,
    last_used_at bigint,
    revoked_at bigint
);
CREATE INDEX IF NOT EXISTS blog_api_keys_subject ON blog_api_keys (subject, created_at DESC);
