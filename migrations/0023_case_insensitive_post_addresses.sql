-- phase: expand
-- Preserve historical spellings, including any old rows which differ only in case. GET prefers an
-- exact address, then the lowercase row or a stable oldest match; new addresses cannot make more
-- collisions. New writes are lowercase, so blog_posts_slug still arbitrates concurrent claims.
CREATE INDEX blog_posts_folded_slug ON blog_posts (blog_id, lower(slug));
CREATE INDEX blog_redirects_folded_path ON blog_redirects (lower(from_path));

CREATE FUNCTION blog_enforce_new_post_address() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.state = 'deleted' THEN RETURN NEW; END IF;
    IF TG_OP = 'UPDATE' THEN
        IF OLD.state <> 'deleted' AND OLD.blog_id = NEW.blog_id AND OLD.slug = NEW.slug THEN RETURN NEW; END IF;
    END IF;
    IF NEW.slug !~ '^[a-z0-9][a-z0-9-]{0,79}$' THEN
        RAISE check_violation USING MESSAGE = 'Post addresses must be lowercase';
    END IF;
    IF EXISTS (SELECT 1 FROM blog_posts p WHERE p.blog_id = NEW.blog_id AND lower(p.slug) = NEW.slug
               AND p.slug <> NEW.slug AND p.id <> NEW.id AND p.state <> 'deleted') THEN
        RAISE unique_violation USING CONSTRAINT = 'blog_posts_slug', MESSAGE = 'That post address is already in use';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER blog_posts_new_address
    BEFORE INSERT OR UPDATE OF blog_id, slug, state ON blog_posts
    FOR EACH ROW EXECUTE FUNCTION blog_enforce_new_post_address();
