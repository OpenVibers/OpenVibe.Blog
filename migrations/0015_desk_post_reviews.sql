-- phase: expand
-- The AI editor's review of a desk post (12-15, the owner: "make it so anything not offered to search engines is offered
-- and indexable"): OpenVibe.AI's publishing.review_cited checks a published digest against the items it cites, from the
-- same snippets its writer saw (server/desks/desks.js editorSweep). An approved digest is indexed and listed in the
-- sitemap; a rejected or unreviewed one stays noindex. Satire is invented and never reviewed or indexed.
ALTER TABLE blog_desk_posts ADD COLUMN IF NOT EXISTS review_decision text CHECK (review_decision IN ('approved', 'rejected'));
ALTER TABLE blog_desk_posts ADD COLUMN IF NOT EXISTS review_note text;
ALTER TABLE blog_desk_posts ADD COLUMN IF NOT EXISTS reviewed_at bigint;
