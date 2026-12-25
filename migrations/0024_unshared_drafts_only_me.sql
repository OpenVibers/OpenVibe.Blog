-- phase: migrate
-- A post that is not published (draft, scheduled, unpublished) is Only me until its author shares it from the
-- Share sheet or publishes it. Saving in the editor used to move its share row to the select's audience; from
-- this release it does not. This puts back every such row the sheet did not choose, to what the sheet last chose:
--   - A post that was never published: its row moved only through the sheet and the SDK, which log every change,
--     and the editor, which logged none. A row whose last logged audience change does not name the audience it has
--     now was moved by the editor: it goes back to that last logged Specific people or Anyone with the link (its
--     members are still there), or to Only me; a row already narrower than the sheet's last choice is kept.
--   - A post that was published once: unpublishing took its row to Only me without a log entry, so a logged choice
--     may come from before it, and the log cannot say which came first. Its open row goes back to Only me; the
--     author can share it again from the sheet.
-- The post's visibility column is left alone: it is what publishing will widen it to. Every row ends narrower than
-- it was. Running it again changes nothing.
UPDATE shares s
SET audience = CASE WHEN p.first_published_at IS NULL AND last.audience IN ('people', 'link') THEN last.audience ELSE 'private' END,
    revision = s.revision + 1
FROM blog_posts p
LEFT JOIN LATERAL (
    SELECT l.details->>'to' AS audience FROM share_log l
    WHERE l.service = 'blog' AND l.kind = 'post' AND l.resource_id = p.id AND l.action = 'audience.changed'
    ORDER BY l.sequence DESC LIMIT 1
) last ON true
WHERE s.service = 'blog' AND s.kind = 'post' AND s.resource_id = p.id
  AND p.state NOT IN ('published', 'deleted')
  AND s.audience IN ('public', 'link')
  AND (p.first_published_at IS NOT NULL
       OR (CASE last.audience WHEN 'public' THEN 3 WHEN 'link' THEN 2 WHEN 'people' THEN 1 ELSE 0 END)
          < (CASE s.audience WHEN 'public' THEN 3 ELSE 2 END));
