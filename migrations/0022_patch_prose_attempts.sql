-- phase: expand
-- Reserve one writer call per release day before contacting OpenVibe.AI.
CREATE TABLE blog_patch_prose_attempts (
    day         text PRIMARY KEY,
    attempts    integer NOT NULL CHECK (attempts > 0),
    retry_after bigint NOT NULL
);
