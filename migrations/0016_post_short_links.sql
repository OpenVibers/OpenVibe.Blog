-- phase: expand
-- Short links (12-17, the owner: "admin can set a custom url for a blog post, 'example123' makes openvibe.blog/example123
-- redirect to that post"): one per post, set by staff, answered only after every real route of the site.
CREATE TABLE IF NOT EXISTS blog_short_links (
    slug text PRIMARY KEY CHECK (slug ~ '^[a-z0-9][a-z0-9-]{0,79}$'),
    post_id text NOT NULL UNIQUE,
    created_by text,
    created_at bigint NOT NULL
);
