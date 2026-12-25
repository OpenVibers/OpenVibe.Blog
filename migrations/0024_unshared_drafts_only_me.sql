-- phase: migrate
-- A post that is not published (draft, scheduled, unpublished) is Only me until its author shares it from the
-- Share sheet or publishes it. Saving in the editor used to move its share row to the select's audience; from
-- this release it does not. This puts back to Only me every such row the sheet did not choose: one whose last
-- logged audience change (the sheet and the SDK log every one; the editor's own move logged none) does not name
-- the audience it has now. The post's visibility column is left alone: it is what publishing will widen it to.
-- Members (people) lists stay as they were. Running it again changes nothing.
UPDATE shares s
SET audience = 'private', revision = s.revision + 1
FROM blog_posts p
WHERE s.service = 'blog' AND s.kind = 'post' AND s.resource_id = p.id
  AND p.state NOT IN ('published', 'deleted')
  AND s.audience IN ('public', 'link')
  AND COALESCE((
        SELECT l.details->>'to' FROM share_log l
        WHERE l.service = s.service AND l.kind = s.kind AND l.resource_id = s.resource_id AND l.action = 'audience.changed'
        ORDER BY l.sequence DESC LIMIT 1
      ), '') <> s.audience;
