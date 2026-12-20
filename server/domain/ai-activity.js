'use strict';
/**
 * Blog's ai.activity producer (plan-ai-activity-1217, item 172): the first time an AI-authored
 * post is both published and public on an active blog, queue one anonymous INTERNAL raw
 * ai.activity event. The payload is the pinned ai.activity@1 shape (kind blog_draft,
 * counts.actions); raw events are never public — Network's consumer rolls them into
 * cohort-floored aggregates, and a public per-post envelope (post id subject, request trace)
 * would bypass that floor. The envelope names only the blog service: no post id, no title.
 *
 * Exactly once per post, durably: the emission writes an ai_activity_receipts row (post_id ->
 * event_id, both Blog-private) in the same transaction. The receipt is the private
 * receipt-to-publication reference Network verifies current visibility against before
 * counting; the unique post_id makes republishing, editor edits and share-path visibility
 * flips count at most once across manual, scheduled, pipeline, editor and share paths.
 *
 * The envelope also carries its own fresh trace_id: the pinned SDK stamps the batch's first
 * row's trace onto untraced envelopes at publish, which would link the raw activity to the
 * publication event's request trace. A preset trace_id is left untouched by both stamps.
 *
 * Eligibility is the transition INTO published+public on an active blog (not the action label:
 * making an unlisted published post public counts; already-public posts do not recount), with
 * AI-originated authorship (mode ai, or hybrid after a person's edit — both carry the AI
 * workflow). Quiet backdated publishes stay out (their hour is not this hour). Delivery needs
 * `ai.activity` declared in Blog's Contracts manifest eventsProduced: Events auto-grants each
 * producer its declared foreign types, while undeclared cross-namespace types are rejected.
 */

const crypto = require('crypto');

const minuteOf = (ms) => {
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return null;
    d.setUTCSeconds(0, 0);
    return d.toISOString();
};

/** The ai.activity@1 payload for a transition, or null when it must not be counted. */
function activityOf({ before = null, after = null, blogStatus, authorshipMode, quiet = false, nowMs } = {}) {
    if (quiet || blogStatus !== 'active') return null;
    if (!after || after.state !== 'published' || after.visibility !== 'public') return null;
    if (before && before.state === 'published' && before.visibility === 'public') return null;
    if (authorshipMode !== 'ai' && authorshipMode !== 'hybrid') return null;
    const at = minuteOf(nowMs);
    if (!at) return null;
    return {
        kind: 'blog_draft',
        site: 'blog',
        at,
        counts: { actions: 1 },
        actor: null,
    };
}

/** Queue the activity event inside the caller's transaction, receipted exactly once per post.
 *  Returns the envelope, or null when ineligible or the post already has its receipt. */
async function emitActivity(outbox, store, { before = null, after = null, blogStatus, authorshipMode, quiet = false, nowMs, postId } = {}) {
    const payload = activityOf({ before, after, blogStatus, authorshipMode, quiet, nowMs });
    if (!payload || !outbox || !store || !postId) return null;
    return await store.tx(async () => {
        const claimed = await store.db.prepare(
            'INSERT INTO ai_activity_receipts (post_id, event_id, created_at) VALUES (?, ?, ?) ON CONFLICT (post_id) DO NOTHING RETURNING post_id',
        ).get(postId, '', nowMs);
        if (!claimed) return null;
        const env = await outbox.emit({
            event_type: 'ai.activity',
            actor: { type: 'service', id: 'blog' },
            subject: { type: 'service', id: 'blog' },
            visibility: 'internal',
            priority: 'low',
            trace_id: crypto.randomBytes(16).toString('hex'),
            payload,
        });
        await store.db.prepare('UPDATE ai_activity_receipts SET event_id = ? WHERE post_id = ?').run(env.event_id, postId);
        return env;
    });
}

module.exports = { activityOf, emitActivity, minuteOf };
