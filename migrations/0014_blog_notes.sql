-- phase: expand
-- Feed your blog (12-13, plan §11b B3; the owner: "you should be able to feed it data or feed it random shit … Maticus
-- can feed it, like have his agents … and it makes its own blog post based on that"): notes, links and data a blog's
-- people, their keys (ovbk_) and their agents give it, kept until a draft is written from them (server/domain/notes.js).
-- A row names who fed it and how (a session, a key by its label, a service); a draft marks the rows it used. Expand only.
CREATE TABLE IF NOT EXISTS blog_notes (
    id           text COLLATE "C" PRIMARY KEY,
    blog_id      text COLLATE "C" NOT NULL REFERENCES blogs(id),
    subject      text COLLATE "C" NOT NULL,
    via          text NOT NULL DEFAULT 'session' CHECK (via IN ('session', 'key', 'service')),
    source       text,
    kind         text NOT NULL CHECK (kind IN ('note', 'link', 'data')),
    body         jsonb NOT NULL,
    created_at   bigint NOT NULL,
    used_post_id text COLLATE "C",
    used_at      bigint,
    seq          bigint GENERATED ALWAYS AS IDENTITY   -- the order they were sent in (one request's notes share a time)
);
CREATE INDEX IF NOT EXISTS blog_notes_blog ON blog_notes (blog_id, created_at DESC);
CREATE INDEX IF NOT EXISTS blog_notes_subject ON blog_notes (subject);
