-- phase: expand
-- Publication receipts (plan card 34, SRC-04): one row each time a revision becomes the published one, written in the
-- publish transaction (by hand, or by the scheduler when a job is due). It says what readers got: the URL, the audience,
-- whether the publication went out as a public event (or internal, or quietly with none), who published it and the cover
-- shown at that moment. A repeated publish of the same revision changes nothing and answers with the same receipt.
-- published_by is the person's subject (or the service's name); an account deletion clears it and keeps the receipt.
CREATE TABLE IF NOT EXISTS blog_publication_receipts (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    post_id text NOT NULL,
    revision integer NOT NULL,
    url text NOT NULL,
    visibility text NOT NULL,
    public boolean NOT NULL,
    event_id text,
    event_visibility text,
    publisher_kind text NOT NULL CHECK (publisher_kind IN ('person', 'service')),
    published_by text,
    cover_media_id text,
    published_at bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS blog_publication_receipts_post ON blog_publication_receipts (post_id, id DESC);
