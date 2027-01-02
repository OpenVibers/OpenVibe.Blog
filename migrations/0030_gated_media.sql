-- phase: expand
-- Media objects Blog keeps private and serves itself (server/domain/gated-media.js): the files and pictures a writer
-- sends as bytes (POST /api/v1/posts/:id/files and /images). Media has no way to change an object's visibility after
-- it is kept, so such an object is private in Media from the start and Blog's GET /files/:media_id hands out a
-- short-lived signed Media URL to whoever may read the post at that moment: a draft's file opens once it is
-- published, and a file stops opening the moment its post is unpublished, deleted or made members-only or private.
CREATE TABLE IF NOT EXISTS blog_gated_media (
    media_id   text COLLATE "C" PRIMARY KEY,
    post_id    text COLLATE "C" NOT NULL,
    created_at bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS blog_gated_media_post ON blog_gated_media (post_id);
