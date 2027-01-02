-- phase: expand
-- A post's picture follows its post in OpenVibe.Media too (server/domain/post-images.js, file-visibility.js). blog_id is
-- the blog whose post the picture was kept for: only an open post of that blog opens it, so an id attached by hand to
-- somebody else's public post never opens a draft's or a members post's picture. NULL for a file (role 'file'), which
-- keeps its own rule.
ALTER TABLE blog_file_visibility ADD COLUMN IF NOT EXISTS blog_id text;
