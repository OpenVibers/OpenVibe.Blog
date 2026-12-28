'use strict';

/**
 * "Use my public posts for AI training" (the person's OpenVibe.Network switch) on Blog's public pages.
 *
 * The reader is openvibe-sdk/ai-training (its header comment is the guide): Network's answer per person, kept at the
 * highest revision, with network.ai_training.changed events (POST /internal/events, app.js) applied on top. A page
 * passes `train` to the shared page signals (openvibe-shared agent-layer: noai, noimageai in the robots meta and the
 * X-Robots-Tag; ai-train=no on the Markdown twin). It only narrows: a page stays public, indexed and in the sitemap.
 *
 * The people of a post are everyone who wrote it: its author, every person named in meta.authorship.authors of a
 * revision up to the one readers see (an editor's revision is theirs), and each section byline that is a Network
 * account. A post says no when ONE of them said no, when its author's account is gone (an erased author is 'deleted',
 * which Network answers off), and on every doubt: Network not answering, a token that cannot be minted, a lookup here
 * that failed. Nothing is stored: the answer is asked right before each page, feed, API answer or llms-full is written.
 */
const { createAiTraining } = require('openvibe-sdk/ai-training');
const { serviceAuth } = require('openvibe-contracts');
const { noTraining } = require('openvibe-shared/agent-layer');
const blocks = require('../render/blocks');

const USER = /^usr_[0-9A-HJKMNP-TV-Z]{26}$/;

function createPostTraining({ store, config, fetchImpl = globalThis.fetch, log = console, reader = null }) {
    const tokens = config.oauth.clientSecret ? serviceAuth.createTokenClient({
        tokenUrl: `${config.networkInternalUrl}/oauth/token`, clientId: config.oauth.clientId, clientSecret: config.oauth.clientSecret,
        audience: 'openvibe.network', scope: 'network.ai_training.read', fetchImpl,
    }) : null;
    // Without the client secret no token can be minted, so the reader answers off for everybody.
    const ai = reader || createAiTraining({
        networkUrl: config.networkInternalUrl, fetch: fetchImpl, log,
        token: async () => (tokens ? tokens.getToken() : null),
    });

    /** Post id → the people who wrote what readers see. `shown`: post id → the revision this page shows. */
    async function peopleOf(posts, shown = new Map()) {
        const out = new Map(posts.map((p) => [p.id, new Set([String(p.author_subject || '')])]));
        if (!posts.length) return out;
        const rows = await store.db.many(`SELECT r.entity_id, r.number, (r.meta->'authorship'->'authors')::text AS authors,
                CASE WHEN r.number = p.published_revision AND NOT (r.entity_id = ANY($2::text[])) THEN r.content END AS content
            FROM blog_post_revisions r JOIN blog_posts p ON p.id = r.entity_id
            WHERE r.entity_id = ANY($1::text[]) AND r.number <= COALESCE(p.published_revision, r.number)`, [posts.map((p) => p.id), [...shown.keys()]]);
        const add = (id, subject) => { if (typeof subject === 'string' && subject) out.get(id).add(subject); };
        const bylines = (id, content) => {
            for (const s of blocks.sectionsOf(blocks.bodyBlocks(String(content || '')))) if (USER.test(String(s.by || ''))) add(id, s.by);
        };
        for (const r of rows) {
            let authors = [];
            try { authors = JSON.parse(r.authors || '[]'); } catch { authors = []; }
            for (const a of Array.isArray(authors) ? authors : []) add(r.entity_id, a);
            if (r.content != null) bylines(r.entity_id, r.content);
        }
        for (const [id, rev] of shown) {
            if (!out.has(id)) continue;
            bylines(id, rev.content);
            const rec = rev.meta && rev.meta.authorship;
            for (const a of rec && Array.isArray(rec.authors) ? rec.authors : []) add(id, a);
        }
        return out;
    }

    /** Post id → true only when every person of the post said yes and Network said so. */
    async function allowedPosts(posts, { shown, refresh = false } = {}) {
        const answer = new Map(posts.map((p) => [p.id, false]));
        try {
            const people = await peopleOf(posts, shown);
            const on = new Set(await ai.filter([...new Set([...people.values()].flatMap((s) => [...s]))], { refresh }));
            for (const [id, who] of people) answer.set(id, who.size > 0 && [...who].every((s) => on.has(s)));
        } catch (err) {
            log.warn(`[Blog] ai-training lookup failed, saying no: ${(err && err.message) || err}`);
        }
        return answer;
    }

    /**
     * The people a member blog's own words belong to (its title and description on its front and in its feeds): its
     * owner and every person with the owner role. The official blog has none. A lookup that failed throws (a no).
     */
    async function ownersOf(blog) {
        if (!blog || blog.kind !== 'member') return [];
        const rows = await store.db.many("SELECT subject FROM blog_memberships WHERE blog_id = $1 AND role = 'owner'", [blog.id]);
        return [...new Set([String(blog.owner_subject || ''), ...rows.map((r) => r.subject)])];
    }

    /**
     * May a page of these posts (and these extra people, e.g. the person an author page is about, and with `blog` the
     * owners of the member blog whose front or feed it is) be used for AI training? False when any one of them may not,
     * true for a page that names nobody.
     */
    async function pageTrain(posts, { extra = [], blog = null, shown, refresh = false } = {}) {
        const list = posts.filter(Boolean);
        const named = async () => {
            const who = [...new Set([...extra, ...(await ownersOf(blog))])];
            if (!who.length) return true;
            const on = await ai.filter(who, { refresh });
            return who.every((s) => on.includes(s));
        };
        const [answers, people] = await Promise.all([
            allowedPosts(list, { shown, refresh }),
            named().catch((err) => { log.warn(`[Blog] ai-training lookup failed, saying no: ${(err && err.message) || err}`); return false; }),
        ]);
        return [...answers.values()].every(Boolean) && people;
    }

    /**
     * One answer for every address that hands out a post's words (http/api.js: a post, a blog's list, the devblogs, a
     * JSON feed): pageTrain, and when it is not a yes, noai, noimageai in X-Robots-Tag beside what it says already (a
     * noindex stays). `posts` null is a doubt (a post that could not be found): a no. → the answer.
     */
    async function signal(res, posts, opts = {}) {
        const yes = Array.isArray(posts) ? await pageTrain(posts, opts) : false;
        if (!yes) noTraining(res);
        return yes;
    }

    /**
     * The same answer for each entry of a list (http/api.js: the changelog's posts, the devblogs, a blog's list, the one
     * feed; the JSON feeds): entries[i] hands out posts[i]'s words, and a null post is a doubt (one that could not be
     * found): a no. An entry whose post may not be used for AI training gets train: false, as the single post's answer
     * does; every other entry is left exactly as it was. One such entry makes the answer (res, when given) say noai,
     * noimageai beside what it says already. No entry is ever left out. → { entries, yes } (yes: no entry said no).
     */
    async function mark(res, entries, posts, opts = {}) {
        const allowed = await allowedPosts(posts.filter(Boolean), opts);
        const no = posts.map((p) => !p || allowed.get(p.id) !== true);
        const yes = !no.some(Boolean);
        if (!yes && res) noTraining(res);
        return { entries: entries.map((e, k) => (no[k] ? { ...e, train: false } : e)), yes };
    }

    /**
     * A JSON Feed (openvibe-publishing seo.jsonFeed of reading.feedItems `items`): an item whose post said no carries
     * _openvibe: { train: false }, JSON Feed's own place for a field of a site's; every other item stays as it was. The
     * feed's header is the route's (signal). → the feed.
     */
    async function markJsonFeed(feed, items) {
        const byId = new Map(items.map((i) => [String(i.id), i.post]));
        const { entries } = await mark(null, feed.items || [], (feed.items || []).map((it) => byId.get(String(it.id)) || null));
        return { ...feed, items: entries.map(({ train, ...it }) => (train === false ? { ...it, _openvibe: { train: false } } : it)) };
    }

    return {
        allowedPosts, pageTrain, peopleOf, signal, mark, markJsonFeed,
        /** A verified network.ai_training.changed@1 (the account-data consumer's onEvent). */
        onEvent: (event) => ai.onEvent(event),
        reader: ai,
    };
}

module.exports = { createPostTraining };
