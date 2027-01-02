'use strict';

/**
 * Publication mechanics shared by the routes, the worker and the seed:
 *   - canonical paths and URLs
 *   - the indexability gate (openvibe-publishing/seo) with Blog's editorial policy
 *   - the Search document and the publication events (openvibe-publishing/index-hooks), enqueued
 *     in the same transaction as the change through the SDK outbox
 *
 * Search receives ONLY published, public, listable posts. Everything else (drafts, scheduled,
 * unlisted, members/VIP, private, unpublished, deleted) is a tombstone, so a visibility change or
 * an unpublish removes the old copy; a post that was never indexed gets no tombstone. The product
 * events' document for a members-only post carries the teaser (title, summary), never the body.
 */
const seo = require('openvibe-publishing/seo');
const ssr = require('openvibe-publishing/ssr');
const hooks = require('openvibe-publishing/index-hooks');
const authorship = require('openvibe-publishing/authorship');
const reviewKind = require('./review-kind');
const { emitActivity } = require('./ai-activity');
const { wordsOf, bodyText } = require('../render/blocks');

// Blog's editorial policy for the gate: sources are optional on a blog; a very short post is
// served and listed in feeds but not offered to search engines (reason "thin"). Blog keeps
// review for AI-generated text even though Publishing no longer requires it by default.
const POLICY = Object.freeze({ minWords: 80, requireSources: false, requireAiReview: true });
const OWNER = 'blog';

/** Blog visibility → the gate's vocabulary (members = entitlement-gated). */
const GATE_VISIBILITY = { public: 'public', unlisted: 'unlisted', members: 'gated', private: 'private' };

/** The gate's authorship facts: an approving review of either kind (a person's or the AI editor's). */
function gateFacts(rec, review) {
    const out = { authorship: { mode: rec.mode, reviewed: reviewKind.approved(review) } };
    if (rec.stubProvider) out.stubProvider = true;
    return out;
}

/** Apply the same editorial policy on writes, in the editor, and in the review queue. */
function needsReview(rec) {
    return Boolean(rec && authorship.needsReview(rec, POLICY));
}

/** May this revision be published? AI-generated text needs an approval from a person or the AI editor. */
function canPublish(rec, review) {
    if (needsReview(rec) && !reviewKind.approved(review)) {
        return { ok: false, reason: rec.mode === 'ai' ? 'ai_generated_unreviewed' : 'stub_provider' };
    }
    return { ok: true, reason: null };
}

/** Does either kind of review approve this revision? */
function approvedReview(kinds = { person: null, ai_editor: null }) {
    return reviewKind.approved(kinds.person) || reviewKind.approved(kinds.ai_editor);
}

/**
 * The disclosure at the item, with the review of each kind (a person's, the AI editor's, both):
 * "Checked by OpenVibe's AI editor on 2026-11-06" is never "Reviewed by a person". With no review
 * it is the library's own text ("not yet reviewed by a person"), unchanged.
 */
function disclosure(rec, kinds = { person: null, ai_editor: null }) {
    const d = authorship.disclosure(rec, null);
    if (!d) return null;
    const person = reviewKind.isPersonReview(kinds.person);
    const ai = reviewKind.aiEditorLabel(kinds.ai_editor);
    if (!person && !ai) return { ...d, reviewed: false };
    const base = d.long.replace(/,\s*(?:not yet )?reviewed by a person\.?\s*$/, '').replace(/\.\s*$/, '');
    const tail = person && ai ? `, reviewed by a person. ${ai}.`
        : person ? ', reviewed by a person.'
            : `. ${ai}.`;
    return { ...d, long: `${base}${tail}`, reviewed: true };
}

/** Readable by everyone: published and public. The post's Community thread is shown only then. */
const openToAll = (p) => Boolean(p && p.state === 'published' && p.visibility === 'public');

function createPublication({ store, config, outbox, indexnow, community = null, log = console, files = null }) {
    const { db } = store;
    const blogById = db.prepare('SELECT * FROM blogs WHERE id = ?');
    const membersOf = db.prepare('SELECT subject FROM blog_memberships WHERE blog_id = ? ORDER BY subject');

    const blogPath = (blog) => (blog.kind === 'official' ? '/' : `/@${blog.handle}`);
    const postPath = (blog, post) => `/@${blog.handle}/${post.slug}`;
    const abs = (p) => seo.canonicalUrl(config.baseUrl, p);
    const postUrl = (blog, post) => abs(postPath(blog, post));
    const feedId = (post) => `tag:openvibe.blog,2026:post/${post.id}`;   // stable across slug changes

    function authorshipOf(rev) {
        return (rev && rev.meta && rev.meta.authorship) || null;
    }

    async function reviewOf(post, rev) {
        return rev ? await store.reviews.latest(post.id, rev.number) : null;
    }

    /** The review of each kind for one revision: { person, ai_editor }. */
    async function reviewsOf(post, rev) {
        return rev ? await store.reviews.latestByKind(post.id, rev.number) : { person: null, ai_editor: null };
    }

    /**
     * The gate's decision for a post at one revision (the published one by default). `review` lets a
     * caller that already fetched reviews in one batch (sitemaps, llms-full) skip the per-post lookup;
     * omit it and the review is read here.
     */
    async function decide(blog, post, rev, { state, review } = {}) {
        const rec = authorshipOf(rev);
        const facts = {
            state: state || post.state,
            visibility: GATE_VISIBILITY[post.visibility],
            canonicalUrl: postUrl(blog, post),
            text: rev ? `${rev.fields.title || ''}\n${ssr.markdownToText(rev.content)}` : '',
            noindex: Boolean(post.noindex),
        };
        const rv = review !== undefined ? review : await reviewOf(post, rev);
        if (rec) Object.assign(facts, gateFacts(rec, rv));
        return seo.evaluate(facts, { policy: POLICY, now: store.now() });
    }

    /** The revision readers see (published) or, for a never-published post, the head. */
    async function visibleRevision(post) {
        return post.published_revision ? await store.revisions.get(post.id, post.published_revision) : await store.revisions.head(post.id);
    }

    async function aclFor(blog, post) {
        const subjects = [...new Set([...(await membersOf.all(blog.id)).map((r) => r.subject), post.author_subject])].filter((s) => /^usr_/.test(s));
        if (post.visibility === 'members') return { entitlements: [post.entitlement_key], subjects };
        if (post.visibility === 'private') return { subjects };
        return {};
    }

    async function termsOf(post) {
        const terms = await store.taxonomy.termsFor(post.id);
        return {
            tags: terms.filter((t) => t.vocabulary === 'tag').map((t) => t.name),
            categories: terms.filter((t) => t.vocabulary !== 'tag').map((t) => t.name),
        };
    }

    /**
     * The index document as it would describe this post (real visibility, for the product events),
     * or a tombstone when it is not published.
     */
    async function documentFor(blog, post, { forSearch }) {
        const rev = post.published_revision ? await store.revisions.get(post.id, post.published_revision) : null;
        const identity = { owner: OWNER, type: 'post', id: post.id, revision: 0 };
        if (!rev || post.state !== 'published') return { doc: hooks.tombstone(identity), decision: rev ? await decide(blog, post, rev) : null };
        const decision = await decide(blog, post, rev);
        if (forSearch && (post.visibility !== 'public' || !decision.listable)) return { doc: hooks.tombstone(identity), decision };
        const { tags, categories } = await termsOf(post);
        const series = post.series_id ? await db.prepare('SELECT slug FROM blog_series WHERE id = ?').get(post.series_id) : null;
        const rec = authorshipOf(rev);
        const acl = await aclFor(blog, post);
        // Members-only: whatever carries this document (the blog.post.* events) gets the teaser — the
        // title and the author's summary — never the body. (Search itself only ever gets a tombstone.)
        const gated = post.visibility === 'members';
        const doc = hooks.buildIndexDocument({
            ...identity,
            state: 'published',
            visibility: GATE_VISIBILITY[post.visibility],
            acl,
            includeUnlisted: !forSearch,
            canonicalUrl: postUrl(blog, post),
            title: rev.fields.title,
            summary: gated ? (rev.fields.summary || null) : (rev.fields.summary || wordsOf(rev.content, 300)),
            body: gated ? '' : bodyText(rev.content),       // blocks as the words they say, a key in one hidden
            facets: { blog: blog.handle, tags, categories, ...(series ? { series: series.slug } : {}) },
            authorship: rec,
            // The Search document takes at most 50 provenance references (openvibe-publishing): the first 48 sources,
            // room left for the AI run's own. A Patch notes post cites every commit (60-100), and a publish threw
            // (11-29: "at most 50 provenance references"); the post's page still lists every source.
            citations: (await store.citations.forRevision(post.id, rev.number)).slice(0, 48),
            decision,
            publishedAt: post.first_published_at,
            updatedAt: rev.createdAt,
            language: blog.language,
        });
        return { doc, decision };
    }

    /** Stamp and enqueue the Search document when it changed. Inside the caller's transaction. */
    async function syncIndex(blog, post, { traceparent } = {}) {
        const { doc } = await documentFor(blog, post, { forSearch: true });
        const prev = await store.sequencer.current(OWNER, 'post', post.id);
        if (doc.deleted && prev == null) return null;          // never indexed: nothing to remove
        const stamped = await store.sequencer.stamp(db, doc);   // db: joins the ambient transaction
        if (prev != null && stamped.revision === prev) return null;   // unchanged: nothing to send
        await outbox.emit(hooks.indexEvent({ document: stamped, now: store.now() }), { traceparent });
        return stamped;
    }

    // The Community thread follows the post on every path that changes it (an edit, the Share sheet, a scheduled
    // unpublish, a delete, an account's erasure): hidden once the post is no longer published and public, shown again
    // when it is. Best effort, after the commit, never holding up the caller. The calls for one post run one after
    // another, and each reads the post as it is then, so the last change always wins.
    const threadCalls = new Map();
    function syncThread(postId) {
        const next = (threadCalls.get(postId) || Promise.resolve()).then(async () => {
            const cur = await db.prepare('SELECT id, state, visibility FROM blog_posts WHERE id = ?').get(postId);
            if (cur) await community.setThreadVisibility(cur, openToAll(cur) ? 'public' : 'hidden');
        }).catch((err) => { log.warn(`[Blog] could not update the comment thread of ${postId}: ${err && err.message}`); })
            .finally(() => { if (threadCalls.get(postId) === next) threadCalls.delete(postId); });
        threadCalls.set(postId, next);
    }

    /** Snapshot for actionFor(before, after). */
    function snapshot(blog, post) {
        return post ? { state: post.state, visibility: post.visibility, revision: post.published_revision, url: postUrl(blog, post) } : null;
    }

    /** Read the actual prior SEO decision before changing the publication state. */
    async function beforeChange(blog, post) {
        const previous = snapshot(blog, post);
        if (indexnow?.enabled && previous?.state === 'published' && previous.visibility === 'public'
            && !post.noindex && previous.revision) {
            const rev = await store.revisions.get(post.id, previous.revision);
            previous.indexable = Boolean(rev && (await decide(blog, post, rev)).indexable);
        }
        return previous;
    }

    /**
     * AI at work (item 172): the first time an AI-authored post is both published and public on an active blog it
     * counts once, receipted durably per post (server/domain/ai-activity.js). Every path calls this INSIDE the
     * transaction that makes the change: manual, scheduled, pipeline and editor through afterChange, the Share sheet
     * from its audience hook (server/sharing.js), so the receipt and the event commit with the change or not at all.
     * The transition is read from the snapshots, not the action label, so making an unlisted published post public
     * counts too; quiet backdated publishes stay out (their hour is not this hour), as do suspended blogs (the due
     * path rechecks status here, at emission). This is Blog's one ai.activity producer: it replaces #585's
     * publish-only emission and keeps its rules (mode 'ai' only, the post's publication minute, nothing quiet).
     * Off unless BLOG_AI_ACTIVITY=on (config.aiActivity): while Events refuses Blog's ai.activity (403, permanent),
     * nothing is queued and no receipt is written, on every path, Share included.
     */
    async function recordActivity(before, postOrId, blogOrNull = null, { quiet = false } = {}) {
        if (!(config && config.aiActivity && config.aiActivity.enabled)) return null;   // BLOG_AI_ACTIVITY, off by default
        const post = typeof postOrId === 'string' ? await db.prepare('SELECT * FROM blog_posts WHERE id = ?').get(postOrId) : postOrId;
        if (!post) return null;
        const blog = blogOrNull || await blogById.get(post.blog_id);
        if (!blog) return null;
        const after = snapshot(blog, post);
        if (quiet || blog.status !== 'active' || after.state !== 'published' || after.visibility !== 'public'
            || (before && before.state === 'published' && before.visibility === 'public')) return null;
        const rev = post.published_revision ? await store.revisions.get(post.id, post.published_revision) : null;
        const rec = rev ? authorshipOf(rev) : null;
        const rawAt = post.published_at;
        let atMs = Number(rawAt);
        if (!Number.isFinite(atMs)) atMs = typeof rawAt === 'string' ? Date.parse(rawAt) : NaN;
        return await emitActivity(outbox, store, { before, after, blogStatus: blog.status, authorshipMode: rec && rec.mode, quiet,
            nowMs: store.now(), atMs: Number.isFinite(atMs) ? atMs : null, postId: post.id });
    }

    /**
     * A post's files follow who may read it (domain/file-visibility.js): queued in the change's own transaction when that
     * changes, so a publish never waits for Media and a post taken back never leaves its files open.
     */
    async function queueFiles(before, postOrId) {
        if (!files) return;
        const post = typeof postOrId === 'string' ? await db.prepare('SELECT id, state, visibility FROM blog_posts WHERE id = ?').get(postOrId) : postOrId;
        // A picture also tells public from unlisted (domain/post-images.js), so that change is queued too.
        const changed = (f) => f(before) !== f(post);
        if (post && (!before || changed(files.visibilityFor) || changed(files.pictureVisibilityFor || files.visibilityFor))) await files.queuePost(post.id);
    }

    /**
     * Emit the product event for a transition (blog.post.published|updated|unpublished|deleted),
     * and re-sync Search. Inside the caller's transaction, after the row changed.
     */
    // quiet (11-29): a post published long after its day (the backlog of daily updates) changes its page, the sitemap
    // ping and Search, but sends no product event: feeds and followers do not get twenty old posts as new at once.
    // activity: false — the caller already recorded the AI activity inside the change's own transaction (the Share
    // sheet's audience change, server/sharing.js), and this runs after that commit.
    async function afterChange(before, postId, { actor, traceparent, quiet = false, activity = true } = {}) {
        const post = await db.prepare('SELECT * FROM blog_posts WHERE id = ?').get(postId);
        const blog = await blogById.get(post.blog_id);
        const after = snapshot(blog, post);
        let action = hooks.actionFor(before, after);
        if (!action && before && before.state === 'published' && after.state === 'published' && before.url !== after.url) action = 'updated';
        let event = null;
        let decision = null;
        if (action) {
            const current = await documentFor(blog, post, { forSearch: false });
            const { doc } = current;
            decision = current.decision;
            if (!quiet) event = await outbox.emit(hooks.publicationEvent({
                product: OWNER, type: 'post', action, id: post.id, revision: post.published_revision || 0,
                actor: actorRef(actor), document: doc, decision, now: store.now(),
                extra: { blog: { id: blog.id, handle: blog.handle }, visibility: post.visibility },
            }), { traceparent });
        }
        // AI at work (item 172): inside the caller's transaction, so the receipt commits with the change.
        if (activity) await recordActivity(before, post, blog, { quiet });
        if (community && before && openToAll(before) !== openToAll(after)) db.afterCommit(() => { syncThread(post.id); });
        await queueFiles(before, post);
        const indexChanged = await syncIndex(blog, post, { traceparent });
        // A review can make a published page indexable without changing its publication state.
        // A withdrawal may nominate only the URL that was formerly eligible, not a new private path.
        if (indexnow?.enabled && !post.noindex && (action || indexChanged)) {
            const indexable = after.state === 'published' && after.visibility === 'public'
                && (action ? decision?.indexable : indexChanged?.indexability?.decision === 'index');
            const url = indexable ? after.url : before?.indexable ? before.url : null;
            if (url) {
                const urls = [url, abs('/sitemap.xml')];
                db.afterCommit(() => { indexnow.pingSoon(urls); });
            }
        }
        return { action, event, post, blog, decision };
    }

    return {
        POLICY, OWNER, GATE_VISIBILITY,
        blogPath, postPath, postUrl, abs, feedId,
        gateFacts, needsReview, canPublish, approvedReview, disclosure,
        decide, visibleRevision, documentFor, syncIndex, beforeChange, afterChange, recordActivity, queueFiles, authorshipOf, reviewOf, reviewsOf, termsOf,
    };
}

/** Event actor from a viewer (or 'svc:blog' for the worker). */
function actorRef(actor) {
    if (!actor) return { type: 'service', id: 'blog' };
    if (typeof actor === 'string') return hooks.subjectRef(actor);
    if (actor.kind === 'user' && actor.subject) return { type: 'user', id: actor.subject };
    if (actor.kind === 'service') {
        if (actor.subject && actor.origin !== 'ai') return { type: 'user', id: actor.subject };
        return { type: 'service', id: String(actor.service || '').replace(/^svc:/, '') || 'unknown' };
    }
    if (actor.type && actor.id) return { type: actor.type, id: actor.id };
    return { type: 'service', id: 'blog' };
}

module.exports = { createPublication, actorRef, POLICY, GATE_VISIBILITY, gateFacts, canPublish, approvedReview, disclosure };
