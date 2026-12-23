'use strict';

/**
 * ai.activity@1 for OpenVibe.Blog (plan-ai-activity-1217: "Blog: AI drafts/devblog posts published").
 * Emitted inside the publication transaction only when an AI-generated revision (authorship mode 'ai')
 * first publishes a public post: never drafts, private/members/unlisted posts, later revisions of an
 * already-public post, or the quiet backlog of posts dated more than two days back. The payload is the
 * consented-shape contract with counts only and no person (actor: null); no prompt, output, title or id
 * leaves the envelope.
 */
const MINUTE_MS = 60000;
const QUIET_MS = 2 * 86400000;

function minuteOf(ms) {
    return new Date(Math.floor(Number(ms) / MINUTE_MS) * MINUTE_MS).toISOString();
}

function publishedDraft({ post, revision, action, quiet = false, at } = {}) {
    if (quiet || action !== 'published') return null;
    if (!post || post.state !== 'published' || post.visibility !== 'public') return null;
    const rec = revision && revision.meta && revision.meta.authorship;
    if (!rec || rec.mode !== 'ai') return null;
    const when = Number(at);
    if (!Number.isFinite(when) || when <= 0) return null;
    return {
        event_type: 'ai.activity',
        actor: { type: 'service', id: 'blog' },
        subject: { type: 'post', id: String(post.id) },
        visibility: 'internal',
        priority: 'low',
        payload: { kind: 'blog_draft', site: 'blog', at: minuteOf(when), counts: { actions: 1 }, actor: null },
    };
}

module.exports = { publishedDraft, minuteOf, QUIET_MS };
