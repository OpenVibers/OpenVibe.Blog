-- phase: expand
ALTER TABLE blog_automatic_checks ADD COLUMN spent integer NOT NULL DEFAULT 0;
