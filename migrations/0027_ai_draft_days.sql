-- phase: expand
-- A desk may start at most one automatic prose run per UTC day. The original
-- request is retained so a restart can resume that run without changing its input.
CREATE TABLE IF NOT EXISTS blog_ai_draft_days (
    blog_id text NOT NULL REFERENCES blogs(id) ON DELETE CASCADE,
    day text NOT NULL,
    work_key text NOT NULL,
    request_body text NOT NULL,
    PRIMARY KEY (blog_id, day)
);
