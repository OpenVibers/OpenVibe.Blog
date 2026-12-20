'use strict';
/**
 * Blog's ai.activity producer (plan-ai-activity-1217, item 172): when an AI-authored post is
 * published to the public, queue one anonymous INTERNAL raw ai.activity event beside the internal
 * blog.post.* publication event. The payload is the pinned ai.activity@1 shape (kind blog_draft,
 * counts.actions); raw events are never public — Network's consumer rolls them into cohort-floored
 * aggregates, and a public per-post envelope (post id subject, request trace) would bypass that
 * floor. The envelope names only the blog service: no post id, no trace, no title. A draft
 * (noindex, Only me), an unlisted/private/members post and a human post name nothing: private
 * work never enters the public aggregates, not even as a count. Delivery needs `ai.activity`
 * declared in Blog's Contracts manifest eventsProduced: Events auto-grants each producer its
 * declared foreign types (declaredForeignTypes in OpenVibe.Events server/config.js), while
 * undeclared cross-namespace types are rejected at publish.
 */

const minuteOf = (ms) => {
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return null;
    d.setUTCSeconds(0, 0);
    return d.toISOString();
};

/** The public ai.activity payload for a publication transition, or null when it must not be counted. */
function activityOf({ action, visibility, authorshipMode, nowMs } = {}) {
    if (action !== 'published' || visibility !== 'public' || authorshipMode !== 'ai') return null;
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

/** Queue the activity event for a publication transition, inside the caller's transaction.
 *  The request traceparent is deliberately NOT forwarded: the raw envelope must carry no
 *  per-request or per-post identifiers (full-envelope privacy for the internal rollup feed). */
async function emitActivity(outbox, { action, visibility, authorshipMode, nowMs } = {}) {
    const payload = activityOf({ action, visibility, authorshipMode, nowMs });
    if (!payload || !outbox) return null;
    return await outbox.emit({
        event_type: 'ai.activity',
        actor: { type: 'service', id: 'blog' },
        subject: { type: 'service', id: 'blog' },
        visibility: 'internal',
        priority: 'low',
        payload,
    });
}

module.exports = { activityOf, emitActivity, minuteOf };
