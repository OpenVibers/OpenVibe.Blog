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
 * making an unlisted published post public counts; already-public posts do not recount), with an
 * AI-generated published revision (authorship mode 'ai' only, main's #585 rule: a hybrid,
 * human or imported revision is not AI activity). Quiet backdated publishes stay out (their hour
 * is not this hour). The payload's minute is the post's publication time (#585), the change's
 * own time when it has none. Delivery needs `ai.activity` declared in Blog's Contracts manifest
 * eventsProduced and granted by Events (Events#523): until then Events refuses it for good (403),
 * so emission stays off unless BLOG_AI_ACTIVITY=on (config.aiActivity, checked in
 * publication.recordActivity): nothing is queued and no receipt is written while it is off. Once
 * on, a receipt whose event was refused is reclaimed by the next transition instead of staying
 * spent, so a refusal never uses up a post's one count.
 */

const crypto = require('crypto');

// The quiet backlog (#585): a post dated more than two days back publishes quietly and counts nothing.
const QUIET_MS = 2 * 86400000;

const minuteOf = (ms) => {
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return null;
    d.setUTCSeconds(0, 0);
    return d.toISOString();
};

/** The ai.activity@1 payload for a transition, or null when it must not be counted. */
function activityOf({ before = null, after = null, blogStatus, authorshipMode, quiet = false, nowMs, atMs } = {}) {
    if (quiet || blogStatus !== 'active') return null;
    if (!after || after.state !== 'published' || after.visibility !== 'public') return null;
    if (before && before.state === 'published' && before.visibility === 'public') return null;
    if (authorshipMode !== 'ai') return null;
    const at = minuteOf(atMs != null && Number.isFinite(Number(atMs)) && Number(atMs) > 0 ? Number(atMs) : nowMs);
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
async function emitActivity(outbox, store, { before = null, after = null, blogStatus, authorshipMode, quiet = false, nowMs, atMs, postId } = {}) {
    const payload = activityOf({ before, after, blogStatus, authorshipMode, quiet, nowMs, atMs });
    if (!payload || !outbox || !store || !postId) return null;
    return await store.tx(async () => {
        // A receipt whose event Events refused for good (the outbox row's rejected_at) never counted, so it is not
        // spent: the next transition into public reclaims it. Any other receipt (queued, sent, or pruned) holds.
        const claimed = await store.db.prepare(
            `INSERT INTO ai_activity_receipts (post_id, event_id, created_at) VALUES (?, '', ?)
             ON CONFLICT (post_id) DO UPDATE SET event_id = '', created_at = excluded.created_at
             WHERE ai_activity_receipts.event_id <> '' AND EXISTS (
                 SELECT 1 FROM event_outbox o WHERE o.event_id = ai_activity_receipts.event_id AND o.rejected_at IS NOT NULL)
             RETURNING post_id`,
        ).get(postId, nowMs);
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

/**
 * The scoped receipt check Network makes before it counts an ai.activity event: is the post behind
 * this event id still countable public AI work? Only `countable` comes back, never the post id,
 * title or blog. Not countable (and indistinguishable from an unknown event id): no receipt, a
 * receipt not yet linked, a deleted, unpublished, draft or scheduled post, any audience but
 * Everyone (unlisted, members, private, specific people), a suspended or missing blog, a missing
 * published revision (unavailable), and a revision the publishing gate hides (not listable).
 */
async function receiptCountable({ store, publication }, eventId) {
    const id = typeof eventId === 'string' ? eventId : '';
    if (!id || id.length > 200) return false;
    // One snapshot for every read below (post, blog, share row, revision, the gate's review): under READ COMMITTED each
    // statement sees its own moment, so a Share change committed between the post check and the share check could mix
    // two states into a "countable" neither of them was. Read-only, so it takes no lock and writes nothing.
    return await store.db.tx(async () => await countableNow({ store, publication }, id), { isolation: 'repeatable read', readOnly: true });
}

async function countableNow({ store, publication }, id) {
    const row = await store.db.prepare(
        `SELECT p.* FROM ai_activity_receipts r JOIN blog_posts p ON p.id = r.post_id
          WHERE r.event_id = ? AND r.event_id <> ''`,
    ).get(id);
    if (!row || row.deleted_at != null || row.state !== 'published' || row.visibility !== 'public' || !row.published_revision) return false;
    const blog = await store.db.prepare('SELECT * FROM blogs WHERE id = ?').get(row.blog_id);
    if (!blog || blog.status !== 'active') return false;
    const share = await store.db.prepare("SELECT audience FROM shares WHERE service = 'blog' AND kind = 'post' AND resource_id = ?").get(row.id);
    if (share && share.audience !== 'public') return false;
    const rev = await store.revisions.get(row.id, row.published_revision);
    if (!rev) return false;
    const decision = await publication.decide(blog, row, rev);
    return Boolean(decision && decision.listable);
}

module.exports = { activityOf, emitActivity, minuteOf, receiptCountable, QUIET_MS };
