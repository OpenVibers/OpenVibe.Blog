-- phase: expand
-- Who may open a post's file in OpenVibe.Media follows the post (2027-01-02, server/domain/file-visibility.js): one row
-- per Media object attached with the role 'file'. visibility is what Media was last told (or kept it as at upload);
-- due_at set means the worker is to ask again which it should be and tell Media; seq counts the asks, so an answer
-- to an older ask never clears a newer one. A covered file's original is never attached and never has a row.
CREATE TABLE IF NOT EXISTS blog_file_visibility (
    media_id text PRIMARY KEY,
    visibility text,
    seq bigint NOT NULL DEFAULT 0,
    due_at bigint,
    lease_until bigint,
    attempts integer NOT NULL DEFAULT 0,
    error text,
    updated_at bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS blog_file_visibility_due ON blog_file_visibility (due_at) WHERE due_at IS NOT NULL;
