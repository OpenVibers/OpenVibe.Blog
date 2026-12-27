# Automatic drafts resume without repeated failures

Automatic patch-note prose reserves one AI request per blog and UTC day in `blog_ai_draft_days`. Reopening Blog replays the retained request body and idempotency key, so the AI service resumes the same run. A different automatic request waits until tomorrow. Human-requested drafts keep their existing path. Draft output still requires a person to publish.

AI retries `ai.resting` inside that run with growing pauses. Deploy the companion AI change first. The writer allows up to two hours for the retained run to finish; a terminal result can create at most one automatic failure per blog/day.
