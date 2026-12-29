-- phase: migrate
-- What shipped behind an operator's switch is not news before the switch is turned (server/changelog/tags.js SWITCHED_OFF):
-- the few entries collected before the rule knew it leave the public lists. Every commit stays on the full history.
UPDATE changelog_entries SET kind = 'internal', areas = '{}'::text[]
 WHERE kind IS DISTINCT FROM 'internal'
   AND (subject ~ '^Media plane step [0-9]+[a-z]?\s*:' OR subject ~ '\((still|switched) off( for now)?\)' OR subject ~ '\mbehind (the )?(switch )?[A-Z][A-Z0-9]*(_[A-Z0-9]+)+\M');
