'use strict';

/**
 * Crawl and machine-readability artifacts (roadmap §32.4/§32.5):
 *
 *   GET /robots.txt             sitemap location + explicit automated-consumer policy
 *   GET /llms.txt               orientation for language models (what the site is, entry points)
 *   GET /llms-full.txt          the same header plus an excerpt of every indexable post (never the body)
 *   GET /sitemap.xml            sitemap index over the two sections below
 *   GET /sitemaps/posts.xml     published, public, INDEXABLE posts only (the gate decides), lastmod
 *                               = the published revision's real time
 *   GET /sitemaps/blogs.xml     blog front pages, series, tag and category pages that have indexable posts
 *
 * Built from the database on every request, never from the viewer: drafts, scheduled, unlisted,
 * members/VIP, private, unpublished, deleted and noindex posts can never appear.
 */
const express = require('express');
const seo = require('openvibe-publishing/seo');
const ssr = require('openvibe-publishing/ssr');
const sharedSeo = require('openvibe-shared/seo');
const cache = require('openvibe-shared/cache-policy');
const { SITE_SUMMARY } = require('../render/layout');
const { wordsOf } = require('../render/blocks');

// The date /.well-known/security.txt must be refreshed by: one year on, a person re-reads and re-commits it.
const SECURITY_EXPIRES = '2027-10-29T00:00:00.000Z';

function createDiscoveryRoutes({ config, store, blogs, publication, reading, aiTraining }) {
    const router = express.Router();
    const { db } = store;
    const abs = (p) => seo.canonicalUrl(config.baseUrl, p);
    const commandLine = (jsonFeedOn = true) => `## Command line

Public blog JSON and Markdown with curl and jq:

\`\`\`sh
curl -fsS "${abs('/api/v1/changelog')}" | jq '.entries | length'${jsonFeedOn ? `
curl -fsS "${abs('/feed.json')}" | jq '.items | length'` : ''}
curl -fsS "${abs('/@openvibe/released-in-the-openvibe-repositories-16-22-september-2026.json')}" | jq '{title, revision}'
curl -fsS -H "Accept: text/markdown" "${abs('/')}" | head -20
\`\`\`
`;

    const publicPosts = async () => await db.prepare(`SELECT p.* FROM blog_posts p JOIN blogs b ON b.id = p.blog_id
                                          WHERE p.state = 'published' AND p.visibility = 'public' AND b.status = 'active'
                                          ORDER BY p.published_at DESC LIMIT 50000`).all();

    async function postEntries() {
        // Revisions and reviews in one query each, and each blog once, whatever the number of posts
        // (no per-post N+1: the gate's review lookup is batched, not one round-trip per post).
        const rows = await publicPosts();
        const refs = rows.map((p) => ({ entityId: p.id, revision: p.published_revision }));
        const [revs, reviews] = await Promise.all([store.revisions.getMany(refs), store.reviews.latestMany(refs)]);
        const blogById = new Map();
        for (const id of new Set(rows.map((p) => p.blog_id))) blogById.set(id, await blogs.get(id));
        return await Promise.all(rows.map(async (post, i) => {
            const blog = blogById.get(post.blog_id);
            return { post, blog, rev: revs[i], decision: await publication.decide(blog, post, revs[i], { review: reviews[i] }) };
        }));
    }

    // The terms of many posts, a few hundred posts per query instead of one query per post. termsForMany returns
    // at most TERM_ROWS rows a call: a batch that fills it is split and asked again, so no post's terms are cut off.
    const TERM_BATCH = 300;
    const TERM_ROWS = 10000;
    async function termsOfBatch(ids) {
        const lists = await store.taxonomy.termsForMany(ids, null, { limit: TERM_ROWS });
        if (ids.length === 1 || lists.reduce((n, l) => n + l.length, 0) < TERM_ROWS) return lists;
        const half = Math.ceil(ids.length / 2);
        return [...await termsOfBatch(ids.slice(0, half)), ...await termsOfBatch(ids.slice(half))];
    }
    async function termsOfPosts(ids) {
        const out = [];
        for (let i = 0; i < ids.length; i += TERM_BATCH) out.push(...await termsOfBatch(ids.slice(i, i + TERM_BATCH)));
        return out;
    }

    const xml = (res, body) => res.type('application/xml').set('Cache-Control', cache.htmlHeaders({ maxAge: 300 })).send(body);

    router.get('/robots.txt', (_req, res) => {
        const body = [
            '# openvibe.blog automated-consumer policy: search engines and AI crawlers are welcome to read',
            '# public posts, feeds and sitemaps. Drafts, the editor, sign-in and the API are not for crawling.',
            '# Pages decide their own indexability (meta robots / X-Robots-Tag); a Disallow is not a noindex.',
            sharedSeo.robotsTxt({ sitemaps: [abs('/sitemap.xml')], disallow: ['/write', '/auth/', '/api/'] }),
            `# Agent manifest: ${abs('/.well-known/agent.json')}`,
        ].join('\n');
        res.type('text/plain').set('Cache-Control', cache.htmlHeaders({ maxAge: 3600 })).send(body);
    });

    // /.well-known/security.txt (RFC 9116, SEO-30). Contact, Expires and Canonical are required; Canonical is
    // this site's own, from the config, never a constant. Policy is listed only while
    // https://openvibe.network/security answers 200 (checked 2026-10-29). Expires is the date the file must be
    // refreshed by: one year on, a person re-reads and re-commits it.
    router.get('/.well-known/security.txt', (_req, res) => {
        res.type('text/plain; charset=utf-8').set('Cache-Control', 'public, max-age=86400').send([
            'Contact: mailto:security@openvibe.network',
            `Expires: ${SECURITY_EXPIRES}`,
            'Preferred-Languages: en',
            `Canonical: ${abs('/.well-known/security.txt')}`,
            'Policy: https://openvibe.network/security',
            '',
        ].join('\n'));
    });

    // The API guide as Markdown (11-29): the address a person gives their AI agent. The page is /docs/api.
    router.get('/docs/api.md', (_req, res) => {
        res.type('text/markdown; charset=utf-8').set('Cache-Control', cache.htmlHeaders({ maxAge: 3600 }))
            .send(require('../render/api-guide').markdown(config.baseUrl));
    });

    router.get('/llms.txt', async (_req, res) => {
        const official = await blogs.official();
        // The official blog's own feed formats: a disabled format's endpoint 404s, so llms must not
        // link it (official feed links, the JSON command). No settings row means every format on.
        const feeds = official ? await blogs.feedSettings(official).catch(() => null) : null;
        const feedOn = (k) => !feeds || feeds[k] === 1 || feeds[k] === true;
        const feedLinks = [
            ...(feedOn('rss') ? [{ title: 'RSS', url: abs('/feed.xml') }] : []),
            ...(feedOn('atom') ? [{ title: 'Atom', url: abs('/atom.xml') }] : []),
            ...(feedOn('json') ? [{ title: 'JSON Feed', url: abs('/feed.json') }] : []),
        ];
        const llms = sharedSeo.llmsTxt({
            name: 'OpenVibe.Blog',
            summary: SITE_SUMMARY,
            // AGT-5: own pages link their Markdown twins (openvibe-shared 4.108.0); ## Optional is what an agent may skip.
            markdown: true,
            base: config.baseUrl,
            details: 'Only public, published posts are listed, fed or mapped. Every post page has a machine-readable twin at <post URL>.json with the same content, its revision, authorship (human, AI-assisted or AI-generated, and whether a person reviewed it), sources and indexability reasons. AI-generated drafts are never published or indexed before a person reviews them. Public Community comments appear only on public posts whose author leaves comments on.',
            sections: [
                { title: 'Start here', links: [
                    { title: official ? official.title : 'The OpenVibe Blog', url: abs('/'), note: 'official OpenVibe announcements and release notes, plus every member blog with feeds in the formats each blog switches on' },
                ] },
                { title: 'API', links: [{ title: 'The Blog API guide (start here, bots and agents)', url: abs('/docs/api.md'), note: 'a key from /write/keys (Authorization: Bearer ovbk_…), your blog, a devblog post with art and credited sections, publish, edit, errors' },
                    { title: 'OpenAPI 3.1 document', url: abs('/openapi.json'), note: 'every /api/v1 route, with its fields; any post as JSON: append .json to its URL (/@handle/slug.json)' },
                    { title: 'Agent descriptor', url: abs('/.well-known/agent.json'), note: 'API, OpenAPI, MCP and policy' },
                    { title: 'MCP servers', url: abs('/.well-known/mcp.json'), note: 'this blog\'s MCP endpoint and the OpenVibe network MCP server' },
                    { title: 'Post in the devblog look (bots and agents)', url: abs('/docs/api.md'), note: 'POST /api/v1/blogs/{handle}/posts (or /posts/ai-draft with your notes as brief) with layout "devblog", art { style: slab|neon|blueprint|stamp|chrome, hue, kicker }, site (your bot or site: its colour) and sections [{ heading, author { name } }], with your Blog key; then /api/v1/posts/{id}/publish' }] },
                { title: 'AI desks', links: [{ title: 'AI desks', url: abs('/desks'), html: true, note: 'digests OpenVibe.AI writes from OpenVibe.Sources items (news, food recalls, deals, hosting plans, developer releases) and a satire column; labelled as AI, every digest section cited, never indexed; each desk has /desks/<desk>/feed.xml and each post a .json twin' }] },
            ],
            optional: [
                { title: 'Sitemap', url: abs('/sitemap.xml') },
                ...feedLinks,
                { title: 'Member blogs', url: abs('/sitemaps/blogs.xml'), note: 'each member blog has the feed formats it switches on at /@handle/feed.xml, /@handle/atom.xml and /@handle/feed.json (per-format settings; a format switched off is not served)' },
                { title: 'Full text for language models', url: abs('/llms-full.txt') },
                { title: 'The OpenVibe network for agents', url: 'https://openvibe.network/agents', note: 'every site and tool, MCP tools and CLI recipes' },
                { title: 'OpenVibe.Community — comments and discussion for these posts', url: 'https://openvibe.community', note: 'post comments and reader threads live on the community forums, with one OpenVibe account' },
                { title: 'OpenVibe.Network — one account for every OpenVibe site', url: 'https://openvibe.network', note: 'sign in once to publish here and on every OpenVibe site' },
            ],
        });
        const body = llms.includes('\n## Optional\n') ? llms.replace('\n## Optional\n', `\n${commandLine(feedOn('json'))}\n## Optional\n`) : `${llms}\n${commandLine(feedOn('json'))}`;
        // Feed switches take effect as soon as settings are saved. Keep the document cacheable
        // by ETag without serving stale links (or stale omissions) between settings changes.
        res.type('text/plain').set('Cache-Control', 'public, no-cache, must-revalidate').send(body);
    });

    router.get('/llms-full.txt', async (_req, res) => {
        // Only public, published, indexable posts (the sitemap's gate), each as its summary — or a
        // clipped excerpt when the author wrote no summary. Full post bodies are never included. A post one of whose
        // people said no to AI training (or Network cannot tell) is left out, asked afresh right before it is written.
        const indexable = (await postEntries()).filter((e) => e.decision.indexable);
        const allowed = await aiTraining.allowedPosts(indexable.map((e) => e.post), { shown: new Map(indexable.map((e) => [e.post.id, e.rev])), refresh: true });
        const posts = indexable.filter((e) => allowed.get(e.post.id) === true).map((e) => ({
            title: e.post.title,
            url: publication.postUrl(e.blog, e.post),
            text: e.rev.fields.summary || wordsOf(e.rev.content || '', 160),
        }));
        // Five minutes, the reader's own recheck: an hour kept a post out of date that long after its person said no.
        res.type('text/plain').set('Cache-Control', cache.htmlHeaders({ maxAge: 300 })).send(sharedSeo.llmsFull({
            site: 'OpenVibe.Blog',
            summary: SITE_SUMMARY,
            base: config.baseUrl,
            maxBytes: 512 * 1024,
            sections: [{ title: 'Posts', pages: posts }],
        }));
    });

    router.get('/sitemap.xml', async (_req, res) => {
        const entries = (await postEntries()).filter((e) => e.decision.indexable);
        const newest = entries.length ? entries.map((e) => e.rev.createdAt).sort().pop() : null;
        xml(res, seo.sitemapIndex([
            { loc: abs('/sitemaps/posts.xml'), ...(newest ? { lastmod: newest } : {}) },
            { loc: abs('/sitemaps/blogs.xml'), ...(newest ? { lastmod: newest } : {}) },
        ]));
    });

    router.get('/sitemaps/posts.xml', async (_req, res) => {
        const out = seo.sitemap((await postEntries()).map((e) => ({ loc: publication.postUrl(e.blog, e.post), lastmod: e.rev.createdAt, decision: e.decision })));
        xml(res, out.files[0]);
    });

    router.get('/sitemaps/blogs.xml', async (_req, res) => {
        const byBlog = new Map();
        const bySeries = new Map();
        // One read of the public posts serves the blog, series and term passes below.
        const indexable = (await postEntries()).filter((e) => e.decision.indexable);
        for (const e of indexable) {
            const t = e.rev.createdAt;
            if (!byBlog.has(e.blog.id) || byBlog.get(e.blog.id).lastmod < t) byBlog.set(e.blog.id, { blog: e.blog, lastmod: t });
            if (e.post.series_id && (!bySeries.has(e.post.series_id) || bySeries.get(e.post.series_id).lastmod < t)) bySeries.set(e.post.series_id, { blog: e.blog, lastmod: t });
        }
        const listing = (path) => seo.evaluate({ state: 'published', visibility: 'public', canonicalUrl: abs(path), wordCount: 0 }, { policy: { minWords: 0 }, now: store.now() });
        const entries = [];
        for (const { blog, lastmod } of byBlog.values()) {
            const path = publication.blogPath(blog);
            entries.push({ loc: abs(path), lastmod, decision: listing(path) });
        }
        // The IDs are already distinct; a single read supplies their rows in any order.
        const series = new Map((await blogs.seriesByIds([...bySeries.keys()])).map((s) => [s.id, s]));
        for (const [id, { blog, lastmod }] of bySeries) {
            const s = series.get(id);
            if (!s) continue;
            const path = reading.urls.series(blog, s);
            entries.push({ loc: abs(path), lastmod, decision: listing(path) });
        }
        // 12-15 (the owner: "anything not offered to search engines is offered"): tag pages across every blog and each
        // blog's category pages are indexable and were in no sitemap. Each one with an indexable post, dated by its newest.
        const terms = new Map();   // path -> newest post time
        const termLists = await termsOfPosts(indexable.map((e) => e.post.id));
        for (const [i, e] of indexable.entries()) {
            const t = e.rev.createdAt;
            const cats = blogs.categoryVocabulary(e.blog);
            for (const term of termLists[i]) {
                if (!term || !term.slug) continue;
                const path = term.vocabulary === 'tag' ? reading.urls.tag(term) : term.vocabulary === cats ? reading.urls.category(e.blog, term) : null;
                if (path && (!terms.has(path) || terms.get(path) < t)) terms.set(path, t);
            }
        }
        for (const [path, lastmod] of terms) entries.push({ loc: abs(path), lastmod, decision: listing(path) });
        // AI desk digests OpenVibe's AI editor approved (server/desks/desks.js editorSweep), their desk pages and the
        // desks index: the pages that say index (12-15). Satire is never approved.
        const deskPosts = await db.prepare("SELECT desk, slug, published_at, reviewed_at FROM blog_desk_posts WHERE status = 'published' AND review_decision = 'approved' AND desk <> 'satire' ORDER BY published_at DESC LIMIT 5000").all();
        const deskNewest = new Map();
        for (const d of deskPosts) {
            const t = Number(d.reviewed_at || d.published_at);
            entries.push({ loc: abs(`/desks/${d.desk}/${d.slug}`), lastmod: t, decision: listing(`/desks/${d.desk}/${d.slug}`) });
            if (!deskNewest.has(d.desk) || deskNewest.get(d.desk) < t) deskNewest.set(d.desk, t);
        }
        for (const [desk, t] of deskNewest) entries.push({ loc: abs(`/desks/${desk}`), lastmod: t, decision: listing(`/desks/${desk}`) });
        if (deskNewest.size) entries.push({ loc: abs('/desks'), lastmod: Math.max(...deskNewest.values()), decision: listing('/desks') });
        xml(res, seo.sitemap(entries).files[0]);
    });

    return router;
}

module.exports = { createDiscoveryRoutes };
