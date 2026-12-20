'use strict';
/**
 * Blog's ai.activity producer (plan-ai-activity-1217, item 172): when an AI-authored post is
 * published to the public, queue one anonymous public activity event beside the internal
 * blog.post.* publication event. Kind, site, minute-rounded time and counts only — never an
 * author, a blog, a post id or a title — so Network's consent-scoped rollups can count AI work
 * without ever seeing whose it was or what it was about. A draft (noindex, Only me), an
 * unlisted/private/members post and a human post name nothing: private work never enters
 * the public aggregates, not even as a count.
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
        kind: 'blog.published',
        site: 'blog',
        at,
        counts: { posts: 1 },
        actor: null,
    };
}

/** Queue the activity event for a publication transition, inside the caller's transaction. */
async function emitActivity(outbox, { action, visibility, authorshipMode, nowMs, postId, traceparent } = {}) {
    const payload = activityOf({ action, visibility, authorshipMode, nowMs });
    if (!payload || !outbox || !postId) return null;
    return await outbox.emit({
        event_type: 'ai.activity',
        actor: { type: 'service', id: 'blog' },
        subject: { type: 'post', id: postId },
        visibility: 'public',
        priority: 'low',
        payload,
    }, { traceparent });
}

module.exports = { activityOf, emitActivity, minuteOf };
