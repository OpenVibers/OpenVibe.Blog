'use strict';

/**
 * /api/v1 — JSON for services (Network client-credentials tokens, audience openvibe.blog, one
 * capability per route, acting for the person in X-OV-Subject) and for browsers or apps with a
 * Network user JWT (judged by blog membership). Errors are problem+json.
 *
 *   GET    /blogs/:handle                         public
 *   POST   /blogs                                 blog.blog.create      get-or-create the acting member's blog
 *   PATCH  /blogs/:handle                         blog.blog.configure   title, description, language, feeds
 *   PUT    /blogs/:handle/theme                   blog.theme.set
 *   GET    /blogs/:handle/members                 blog.member.manage
 *   PUT    /blogs/:handle/members/:subject        blog.member.manage    { role }
 *   DELETE /blogs/:handle/members/:subject        blog.member.manage
 *   GET    /blogs/:handle/posts                   public list; ?all=1 drafts too (members; services: blog.post.read)
 *   POST   /blogs/:handle/posts                   blog.post.create      (X-OV-Origin: ai → an AI draft that needs review)
 *   GET    /blogs/:handle/notes                   blog.post.create      what the blog was fed, unused (?all=1 the used too)
 *   POST   /blogs/:handle/notes                   blog.post.create      { notes, links, data, label, draft?, topic? }
 *   DELETE /blogs/:handle/notes/:id               blog.post.create      an unused one
 *   POST   /blogs/:handle/notes/draft             blog.post.create      { topic?, ids? } an AI draft from them
 *   GET    /blogs/:handle/feed                    blog.feed.read        the blog's JSON Feed (public posts only)
 *   GET    /posts/:id                             blog.post.read        (readers of published posts need nothing)
 *   PATCH  /posts/:id                             blog.post.update      content → new revision (expected_revision)
 *   POST   /posts/:id/publish                     blog.post.publish     { revision? }
 *   POST   /posts/:id/schedule                    blog.post.schedule    { at, revision?, action? }
 *   DELETE /posts/:id/schedule                    blog.post.schedule
 *   POST   /posts/:id/unpublish                   blog.post.unpublish
 *   DELETE /posts/:id                             blog.post.delete
 *   GET    /posts/:id/revisions[/:n], /posts/:id/diff?from&to&mode    blog.post.read
 *   POST   /posts/:id/revert                      blog.post.update      { to_revision, expected_revision }
 *   GET    /review-queue                           editorial staff       posts whose AI-written head waits for a person
 *   POST   /posts/:id/reviews                     people only           { revision, decision, note? }
 *   POST   /posts/:id/attachments                 blog.post.update      { media_id, role, alt, caption, position }
 *   DELETE /posts/:id/attachments/:aid            blog.post.update
 *   GET    /posts/:id/preview?revision            blog.post.read        its page as HTML, for who may edit it (a draft too)
 *   GET    /icons?q=                              public                the icons and logos a post's words may hold ([[icon:name]])
 *   GET    /blocks                                public                every block a post may hold: its settings, an example, its rows
 *   POST   /posts/:id/images?alt&caption&role     blog.post.update      the picture's bytes → kept in Media, attached
 *   POST   /posts/:id/files?name&title&caption&size&cover&allow_personal&unchecked   blog.post.update   any file's bytes → read, kept, attached
 */
const express = require('express');
const contracts = require('openvibe-contracts');
const seo = require('openvibe-publishing/seo');
const cache = require('openvibe-shared/cache-policy');
const { run, jsonBody, ApiError, privateNoStore } = require('./errors');
const { guard } = require('../auth/viewer');
const { checkCapability, CAPABILITIES } = require('../auth/capabilities');
const blockRender = require('../render/blocks');
const tags = require('../changelog/tags');
const { MAX_BYTES } = require('../domain/post-images');
const FILE_MAX_BYTES = require('../domain/post-files').MAX_BYTES;

function cors(origins) {
    const allowed = new Set(origins);
    return (req, res, next) => {
        const origin = req.get('origin');
        if (origin && allowed.has(origin)) {
            res.set('Access-Control-Allow-Origin', origin);
            res.vary('Origin');
            res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type, traceparent, X-OpenVibe-Request-Id');
            res.set('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE');
            res.set('Access-Control-Expose-Headers', 'X-OpenVibe-Request-Id');
            res.set('Access-Control-Max-Age', '600');
        }
        if (req.method === 'OPTIONS') return res.status(204).end();
        next();
    };
}

function createApi(ctx) {
    const { config, store, blogs, posts, publication, reading, access, entitlements, viewers, effects, people, limits, aiTraining } = ctx;
    const router = express.Router();
    router.use(cors(config.apiCorsOrigins));
    router.use(viewers.middleware());
    // Per-actor limits (http/actor-limits.js), once req.viewer is resolved: every read takes the defaults
    // (not the changelog, which Network reads for every site from loopback); each write names its budget
    // after its capability guard and before its body is read.
    router.use(limits.reads('blog.read', { skip: (req) => req.path === '/changelog' }));
    const B = (name) => limits.budget(name);
    router.use((req, res, next) => { privateNoStore(res); res.set('X-Robots-Tag', 'noindex'); next(); });

    // The reviewer queue (editorial staff): every post whose AI-written head waits for a person.
    router.get('/review-queue', run(async (req) => {
        if (!req.viewer || !req.viewer.editorial) throw new ApiError(403, 'review.forbidden', 'Only OpenVibe editorial staff review the publication queue');
        return { items: await posts.pendingReviews(req.viewer) };
    }));

    const tp = (req) => ({ traceparent: req.ov && req.ov.traceparent });

    async function mustBlog(req) {
        const blog = await blogs.byHandle(req.params.handle);
        if (!blog || (blog.status !== 'active' && !access.isStaff(req.viewer))) throw new ApiError(404, 'blog.not_found', 'No such blog');
        return blog;
    }
    // What is wrong with the blocks of the text just saved (render/blocks.js problemsOf); it was saved all the same.
    const problems = async (rev) => (rev ? blockRender.problemsOf(rev.content, { exists: async (id) => (ctx.media && ctx.media.enabled ? (await ctx.media.resolve(id)).exists : null) }) : []);
    const isMember = async (blog, viewer) => Boolean(await access.effectiveRole(store, viewer, blog)) || access.isStaff(viewer);

    async function blogDto(blog, { full = false } = {}) {
        const out = {
            id: blog.id, kind: blog.kind, handle: blog.handle, title: blog.title, description: blog.description,
            url: publication.abs(publication.blogPath(blog)), theme: blog.theme, language: blog.language,
            feeds: (await reading.feedsOf(blog)).map((f) => ({ type: f.type, url: publication.abs(f.href) })),
        };
        if (full) Object.assign(out, { status: blog.status, owner_subject: blog.owner_subject, feed_settings: await blogs.feedSettings(blog) });
        return out;
    }

    async function postDto(post, { full = false, revision = null } = {}) {
        const blog = await posts.blogOf(post);
        const rev = revision || (full ? await posts.head(post) : await posts.revision(post, post.published_revision));
        const shown = post.published_revision ? await posts.revision(post, post.published_revision) : rev;
        const decision = shown ? await publication.decide(blog, post, shown) : null;
        const { tags, categories } = await publication.termsOf(post);
        const series = await blogs.seriesById(post.series_id);
        const out = {
            id: post.id, blog: { id: blog.id, handle: blog.handle }, slug: post.slug, url: publication.postUrl(blog, post),
            state: post.state, visibility: post.visibility, author_subject: post.author_subject,
            title: rev ? rev.fields.title : null, summary: rev ? rev.fields.summary || null : null,
            art: rev?.fields.art ?? null, layout: rev?.fields.layout ?? null, look: rev?.fields.look ?? null, cover: rev?.fields.cover ?? null, site: rev?.fields.site ?? null,
            revision: rev ? rev.number : null, published_revision: post.published_revision,
            first_published_at: post.first_published_at ? new Date(post.first_published_at).toISOString() : null,
            published_at: post.published_at ? new Date(post.published_at).toISOString() : null,
            tags, categories, series: series ? { id: series.id, slug: series.slug, title: series.title, position: post.series_position } : null,
            allow_comments: Boolean(post.allow_comments), noindex: Boolean(post.noindex),
            indexability: decision ? { indexable: decision.indexable, robots: decision.robots, reasons: decision.reasons } : null,
        };
        if (full) {
            const rec = publication.authorshipOf(rev);
            Object.assign(out, {
                entitlement_key: post.entitlement_key, body: rev ? rev.content : null,
                // The blocks of the body, next to the Markdown: the Markdown stays the source of truth,
                // and a caller that wants the blocks (an editor, an agent, another product) reads them here.
                blocks: rev ? blockRender.bodyBlocks(rev.content) : null,
                authorship: rec, review: rev ? await publication.reviewOf(post, rev) : null,
                scheduled: await posts.pendingJobs(post), attachments: await posts.attachments(post),
                citations: rev ? await posts.citations(post, rev.number) : [],
            });
        }
        return out;
    }

    async function mustPost(req, cap) {
        const post = await posts.mustGet(req.params.id);
        return { post, blog: await posts.blogOf(post), cap };
    }

    async function after(before, postId, req) {
        await effects.after(before, await posts.get(postId), req.ov);
    }

    // The icons and logos a post's words may hold (openvibe-publishing/marks): a writer's bot looks a name up here.
    router.get('/icons', run(async (req, res) => {
        const marks = require('openvibe-publishing/marks');
        const q = String((req.query && req.query.q) || '').trim().slice(0, 64);
        res.set('Cache-Control', 'public, max-age=3600');
        const one = (set, name) => { const f = marks.find(set, name); return f ? { name: f.name, set: f.set, title: f.title, color: f.color, use: `[[icon:${f.name}]]` } : null; };
        if (!q) return { sets: marks.names(), settings: marks.SETTINGS, use: '[[icon:name size=l look=round color=accent]]', all: 'https://openvibe.design/icons' };
        const got = [marks.find('icon', q), ...marks.near(q).map((n) => marks.find('icon', n))].filter(Boolean);
        const seen = new Set();
        return { q, icons: got.filter((f) => !seen.has(f.set + f.name) && seen.add(f.set + f.name)).map((f) => one(f.set, f.name)).filter(Boolean), all: 'https://openvibe.design/icons' };
    }));

    // Every block a post's text may hold, as the registry says it (openvibe-publishing/blocks describe()): what an editor's
    // form or a writer's bot needs to write one right the first time.
    router.get('/blocks', run(async (req, res) => {
        res.set('Cache-Control', 'public, max-age=3600');
        return { ...require('openvibe-publishing/blocks').describe(), guide: '/docs/api.md' };
    }));

    // ── Blogs ───────────────────────────────────────────────

    router.get('/blogs/:handle', run(async (req) => {
        const blog = await mustBlog(req);
        return { blog: await blogDto(blog, { full: await isMember(blog, req.viewer) }) };
    }));

    router.post('/blogs', guard('blog.blog.create'), B('blog.blog.create'), jsonBody, run(async (req) => {
        const b = req.body || {};
        const username = req.viewer.kind === 'user' && req.viewer.user ? req.viewer.user.username : null;
        const { blog, created } = await blogs.ensureMemberBlog({ subject: req.viewer.subject, username, handle: b.handle, title: b.title, description: b.description });
        return { blog: await blogDto(blog, { full: true }), created };
    }, (out) => (out.created ? 201 : 200)));

    router.patch('/blogs/:handle', guard('blog.blog.configure'), B('blog.blog.configure'), jsonBody, run(async (req) => {
        const blog = await mustBlog(req);
        if (!await access.canWrite(store, req.viewer, blog, 'configure')) throw new ApiError(403, 'blog.forbidden', 'Only an owner can configure this blog');
        const b = req.body || {};
        const updated = await store.tx(async () => {
            const u = await blogs.update(blog, { title: b.title, description: b.description, language: b.language });
            if (b.feeds) await blogs.setFeedSettings(u, { rss: b.feeds.rss, atom: b.feeds.atom, json: b.feeds.json, itemCount: b.feeds.item_count, fullContent: b.feeds.full_content });
            return await blogs.get(u.id);
        });
        return { blog: await blogDto(updated, { full: true }) };
    }));

    router.put('/blogs/:handle/theme', guard('blog.theme.set'), B('blog.blog.configure'), jsonBody, run(async (req) => {
        const blog = await mustBlog(req);
        if (!await access.canWrite(store, req.viewer, blog, 'configure')) throw new ApiError(403, 'blog.forbidden', 'Only an owner can change the theme');
        return { blog: await blogDto(await blogs.setTheme(blog, String((req.body || {}).theme || '')), { full: true }), themes: blogs.THEME_PRESETS };
    }));

    router.get('/blogs/:handle/members', guard('blog.member.manage'), run(async (req) => {
        const blog = await mustBlog(req);
        if (!await access.canWrite(store, req.viewer, blog, 'members')) throw new ApiError(403, 'blog.forbidden', 'Only an owner can see the members');
        const list = await blogs.members(blog);
        const who = await people.many(list.map((m) => m.subject));
        return { members: list.map((m) => ({ subject: m.subject, role: m.role, name: who.get(m.subject).known ? who.get(m.subject).name : null, username: who.get(m.subject).username })) };
    }));

    router.put('/blogs/:handle/members/:subject', guard('blog.member.manage'), B('blog.member.manage'), jsonBody, run(async (req) => {
        const blog = await mustBlog(req);
        if (!await access.canWrite(store, req.viewer, blog, 'members')) throw new ApiError(403, 'blog.forbidden', 'Only an owner can manage members');
        return { member: await blogs.setMember(blog, req.params.subject, (req.body || {}).role, req.viewer.subject) };
    }));

    router.delete('/blogs/:handle/members/:subject', guard('blog.member.manage'), B('blog.member.manage'), run(async (req) => {
        const blog = await mustBlog(req);
        if (!await access.canWrite(store, req.viewer, blog, 'members')) throw new ApiError(403, 'blog.forbidden', 'Only an owner can manage members');
        return { removed: await blogs.removeMember(blog, req.params.subject) };
    }));

    // Every answer below that hands out a post's words says no to AI training (noai, noimageai in X-Robots-Tag beside the
    // noindex) when one person of one of its posts said no, the same answer as the post's page and feeds
    // (domain/ai-training.js signal). In a list, each entry whose post said no carries train: false, as the single post
    // does (domain/ai-training.js mark); the others look as they did. It only narrows: who may read what stays as it was.
    router.get('/blogs/:handle/posts', run(async (req, res) => {
        const blog = await mustBlog(req);
        const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 100);
        // A pathological ?offset= must never reach LIMIT's OFFSET (Postgres scans the skipped rows).
        const offset = Math.min(Math.max(parseInt(req.query.offset, 10) || 0, 0), 100000);
        if (req.query.all === '1') {
            if (req.viewer.kind === 'service' && !checkCapability(req.viewer.claims, 'blog.post.read').allowed) throw new ApiError(403, 'capability.denied', 'blog.post.read not granted');
            if (!await isMember(blog, req.viewer)) throw new ApiError(403, 'blog.forbidden', 'Only the blog’s members can list its drafts');
            const page = (await posts.listForDashboard(blog, req.viewer)).slice(offset, offset + limit);
            return { posts: (await aiTraining.mark(res, await Promise.all(page.map(async (p) => await postDto(p, { full: false }))), page)).entries };
        }
        const { total, posts: rows } = await posts.listPublished({ blogId: blog.id, ...(await access.listingScope(store, req.viewer, blog)), limit, offset });
        return { total, posts: (await aiTraining.mark(res, await Promise.all(rows.map(async (p) => await postDto(p))), rows)).entries };
    }));

    router.get('/devblogs', run(async (req, res) => {
        const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 100);
        const offset = Math.min(Math.max(parseInt(req.query.offset, 10) || 0, 0), 100000);
        const result = await posts.listPublished({ categorySlug: 'devblog', service: req.query.service ? String(req.query.service) : null, limit, offset });
        const items = await reading.listItems(result.posts);
        res.set('Access-Control-Allow-Origin', '*');
        // 11-29: a site with no devblog of its own gets the newest published update that carries its changes (the
        // network's "What's new" card reads the first post here; it was null on every site).
        const service = req.query.service && /^[a-z][a-z0-9-]{1,39}$/.test(String(req.query.service)) ? String(req.query.service) : null;
        if (!items.length && offset === 0 && ctx.changelog && ctx.changelog.newestDevblog) {
            const lead = await ctx.changelog.newestDevblog(service).catch(() => null);
            if (lead) {
                // A lead whose post cannot be found here is a doubt, and a doubt says no.
                const leadPost = lead.post_id ? await posts.get(lead.post_id) : null;
                const entry = { id: null, title: lead.title, summary: lead.teaser, figure: lead.hero_image_url ? { url: lead.hero_image_url } : null, url: lead.url, blog: 'openvibe', date: lead.date, art: lead.art || null, site: lead.site || null };
                return { total: 1, posts: (await aiTraining.mark(res, [entry], [leadPost])).entries, next: null };
            }
        }
        const entries = items.map(i => ({ id: i.post.id, title: i.rev.fields.title, summary: i.rev.fields.summary, figure: i.art, url: publication.abs(i.url), blog: i.blog.handle }));
        return { total: result.total, posts: (await aiTraining.mark(res, entries, items.map((i) => i.post))).entries, next: offset + limit < result.total ? offset + limit : null };
    }));

    // The network changelog (server/changelog.js): what shipped on every OpenVibe site, newest first, and
    // the latest patch notes post. Public: every site's "recently shipped" reads it. Filters: kind, area
    // (from the fixed vocabulary) and q (plain words or subject). /changelog/devblog answers the site's
    // newest devblog post for the home card and /updates.
    router.get('/changelog', run(async (req, res) => {
        res.set('Access-Control-Allow-Origin', '*');
        res.set('Cache-Control', 'public, max-age=60');
        const service = /^[a-z][a-z0-9-]{1,39}$/.test(String(req.query.service || '')) ? String(req.query.service) : null;
        const kind = req.query.kind == null || req.query.kind === '' ? null : String(req.query.kind);
        const area = req.query.area == null || req.query.area === '' ? null : String(req.query.area);
        if (kind && !tags.isKind(kind)) throw new ApiError(400, 'changelog.kind_invalid', `kind is one of ${tags.KINDS.join(', ')}`);
        if (area && !tags.isArea(area)) throw new ApiError(400, 'changelog.area_invalid', `area is one of ${tags.AREA_IDS.join(', ')}`);
        const q = req.query.q == null ? null : String(req.query.q).trim().slice(0, 200) || null;
        const postOf = async (row) => {
            const p = row && await posts.get(row.post_id);
            const blog = p ? await blogs.get(p.blog_id) : null;
            // Public answer, cached and open to every site: only a post everyone may read, under the title it was
            // published with (the head may be a newer draft nobody published).
            if (!p || !blog || p.state !== 'published' || p.visibility !== 'public' || blog.status !== 'active' || !p.published_revision) return null;
            const rev = await store.revisions.get(p.id, p.published_revision);
            if (!rev) return null;
            return { post: p, entry: { id: p.id, title: rev.fields.title || null, url: publication.abs(publication.postPath(blog, p)), published_at: p.published_at || null, entries: row.entries } };
        };
        const page = await ctx.changelog.page({ service, limit: req.query.limit, before: req.query.before, kind, area, q });
        const found = (await Promise.all((await ctx.changelog.recentPosts(5)).map(postOf))).filter(Boolean);
        // The posts' titles are their writers' words: a post whose person said no to AI training says train: false, and
        // the answer says noai, noimageai (domain/ai-training.js mark). The changelog's entries are commits, not posts.
        const recent = (await aiTraining.mark(res, found.map((f) => f.entry), found.map((f) => f.post))).entries;
        return {
            service, entries: page.entries, next: page.next, facets: page.facets, vocabulary: page.vocabulary,
            latest_post: recent[0] || null, posts: recent,
            ...(service ? {} : { sites: await ctx.changelog.sites() }),
        };
    }));

    router.post('/blogs/:handle/posts/devblog', guard('blog.post.create'), B('blog.post.ai_draft'), jsonBody, run(async (req) => {
        const blog = await mustBlog(req);
        const result = await ctx.devblog.draft(req.viewer, blog, { service: String(req.body.service || ''), retry: true }, tp(req));
        await after(null, result.post.id, req);
        return { post: await postDto(result.post, { full: true }), created: result.created };
    }, 201));

    // The site's newest devblog post (Rich Content §9): title, teaser, date, hero image and URL.
    // With service it is that site's card; without one it lists the newest devblog of each site with
    // a devblog, for /updates' day sections. Public and cached like the changelog.
    router.get('/changelog/devblog', run(async (req, res) => {
        res.set('Access-Control-Allow-Origin', '*');
        res.set('Cache-Control', 'public, max-age=300');
        const service = req.query.service == null || req.query.service === '' ? null : String(req.query.service);
        if (service && !/^[a-z][a-z0-9-]{1,39}$/.test(service)) throw new ApiError(400, 'changelog.service_invalid', 'service is a site id (live, chat, blog, …)');
        // Each lead's title, teaser and art are its post's: the same answer as that post (domain/ai-training.js mark), and
        // a lead whose post cannot be found here is a doubt, which says no.
        const marked = async (leads) => (await aiTraining.mark(res, leads, await Promise.all(leads.map(async (l) => (l.post_id ? await posts.get(l.post_id) : null))))).entries;
        if (service) {
            const lead = await ctx.changelog.newestDevblog(service);
            return { service, devblog: lead ? (await marked([lead]))[0] : null };
        }
        const services = (await ctx.changelog.sites()).slice(0, 20).map((s) => s.service);
        return { devblogs: await marked(await ctx.changelog.newestDevblogs(services)) };
    }));

    // Draft with AI: OpenVibe.AI's blog.draft_post writes a draft (AI-authored, noindex until reviewed).
    router.post('/blogs/:handle/posts/ai-draft', guard('blog.post.create'), B('blog.post.ai_draft'), jsonBody, run(async (req) => {
        const blog = await mustBlog(req);
        if (!ctx.aiDrafts || !ctx.aiDrafts.enabled) throw new ApiError(503, 'ai.not_configured', 'Drafting with AI is not available on this blog right now');
        const { post, revision } = await ctx.aiDrafts.draft(req.viewer, blog, req.body || {}, tp(req));
        await after(null, post.id, req);
        return { post: await postDto(post, { full: true, revision }), revision: revision.number };
    }, 201));

    // Feed your blog (12-13, plan §11b B3; server/domain/notes.js): notes, links and data from a person, their key or
    // their agent, kept until a draft is written from them. draft: true writes it at once.
    const recentTitles = async (blog) => (await reading.feedItems(blog, { limit: 5 }).catch(() => [])).map((i) => i && i.title).filter(Boolean);
    router.get('/blogs/:handle/notes', guard('blog.post.create'), run(async (req, res) => {
        const blog = await mustBlog(req);
        privateNoStore(res);
        return { notes: await ctx.notes.list(req.viewer, blog, { all: req.query.all === '1' }) };
    }));
    const draftBudget = B('blog.post.ai_draft');
    router.post('/blogs/:handle/notes', guard('blog.post.create'), B('blog.notes.add'), jsonBody, (req, res, next) => (req.body && req.body.draft === true ? draftBudget(req, res, next) : next()), run(async (req) => {
        const blog = await mustBlog(req);
        const input = req.body || {};
        const kept = await ctx.notes.add(req.viewer, blog, input);
        if (input.draft !== true) return { notes: kept };
        const { post, revision, used } = await ctx.notes.draft(req.viewer, blog, { topic: input.topic, ids: kept.map((n) => n.id), recent: await recentTitles(blog) });
        await after(null, post.id, req);
        return { notes: kept, used, post: await postDto(post, { full: true, revision }), revision: revision.number };
    }, 201));
    router.delete('/blogs/:handle/notes/:id', guard('blog.post.create'), B('blog.notes.add'), run(async (req) => {
        const blog = await mustBlog(req);
        if (!await ctx.notes.remove(req.viewer, blog, req.params.id)) throw new ApiError(404, 'notes.not_found', 'No unused note with that id on this blog');
        return { removed: req.params.id };
    }));
    router.post('/blogs/:handle/notes/draft', guard('blog.post.create'), B('blog.post.ai_draft'), jsonBody, run(async (req) => {
        const blog = await mustBlog(req);
        const input = req.body || {};
        const { post, revision, used } = await ctx.notes.draft(req.viewer, blog, { topic: input.topic, ids: input.ids, recent: await recentTitles(blog) });
        await after(null, post.id, req);
        return { used, post: await postDto(post, { full: true, revision }), revision: revision.number };
    }, 201));

    router.post('/blogs/:handle/posts', guard('blog.post.create'), B('blog.post.create'), jsonBody, run(async (req) => {
        const blog = await mustBlog(req);
        const { post, revision } = await posts.create(req.viewer, blog, req.body || {}, tp(req));
        await after(null, post.id, req);
        return { post: await postDto(post, { full: true, revision }), revision: revision.number, block_problems: await problems(revision) };
    }, 201));

    router.get('/blogs/:handle/feed', guard('blog.feed.read'), run(async (req, res) => {
        const blog = await mustBlog(req);
        const s = await blogs.feedSettings(blog);
        const items = await reading.feedItems(blog, { limit: s.item_count, fullContent: Boolean(s.full_content) });
        res.set('Cache-Control', cache.htmlHeaders({ maxAge: 300 }));
        res.removeHeader('X-Robots-Tag');
        // The same answer as the public feed (http/public.js): one person of one item, or an owner, who said no makes it say no.
        await aiTraining.signal(res, items.map((i) => i.post), { blog });
        return await aiTraining.markJsonFeed(seo.jsonFeed({ title: blog.title, link: publication.abs(publication.blogPath(blog)), feedUrl: publication.abs(reading.urls.feed(blog, 'json')), description: blog.description || undefined }, items), items);
    }));

    // ── Posts ───────────────────────────────────────────────

    router.get('/posts/:id', guard('blog.post.read'), run(async (req, res) => {
        const { post, blog } = await mustPost(req);
        // ?format=blocks: the blocks of the body, parsed. The Markdown is the source of truth, so the
        // blocks are what it says — never a second copy of the truth.
        const asBlocks = String((req.query && req.query.format) || '').toLowerCase() === 'blocks';
        if (await access.canWrite(store, req.viewer, blog, 'edit', post) || access.isStaff(req.viewer)) {
            // The head this answer shows (a draft's people too): its writers' answer goes with it.
            const head = await posts.head(post);
            const yes = await aiTraining.signal(res, [post], { shown: head ? new Map([[post.id, head]]) : undefined });
            // train: false when one of its people said no (the lists' entries say the same); a yes leaves the answer as it was.
            const dto = { ...await postDto(post, { full: true, revision: head }), ...(yes ? {} : { train: false }) };
            return asBlocks ? { post: dto, blocks: dto.blocks } : { post: dto };
        }
        const d = await access.canReadPost(store, req.viewer, blog, post, entitlements, ctx.sharing);
        // The published revision (the teaser's title and summary are its words too).
        const yes = d.allowed || d.status === 403 ? await aiTraining.signal(res, [post]) : true;
        // Members only: the teaser (title, the author's summary) and the join link, never the body.
        if (!d.allowed && d.status === 403) throw new ApiError(403, 'post.members_only', 'Members only', { teaser: await reading.teaser(blog, post, { reason: d.vip || null }) });
        if (!d.allowed) throw new ApiError(d.status, 'post.not_found', 'No such post');
        if (asBlocks) {
            const rev = await posts.revision(post, post.published_revision);
            return { blocks: rev ? blockRender.bodyBlocks(rev.content) : null };
        }
        return { post: { ...await postDto(post), ...(yes ? {} : { train: false }) } };
    }));

    const write = (method, path, capGuard, limit, fn, status = 200) => router[method](path, capGuard, limit, jsonBody, run(async (req) => {
        const { post } = await mustPost(req);
        const before = { ...post };
        const out = await fn(req, post, req.body || {});
        await after(before, post.id, req);
        return out;
    }, status));

    write('patch', '/posts/:id', guard('blog.post.update'), B('blog.post.update'), async (req, post, b) => {
        const input = { ...b, expectedRevision: b.expected_revision ?? b.expectedRevision };
        const out = await posts.update(req.viewer, post, input, tp(req));
        return { post: await postDto(out.post, { full: true, revision: out.revision }), revision: out.revision.number, created: out.created, block_problems: await problems(out.revision) };
    });
    write('post', '/posts/:id/publish', guard('blog.post.publish'), B('blog.post.publish'), async (req, post, b) => {
        const out = await posts.publish(req.viewer, post, { revision: b.revision }, tp(req));
        // The receipt from the publish's own transaction (a later publish or unpublish cannot swap it); a repeat of the
        // same publish changes nothing and answers with the same one.
        return { post: await postDto(out.post, { full: true }), changed: out.changed, receipt: out.receipt || null };
    });
    write('post', '/posts/:id/schedule', guard('blog.post.schedule'), B('blog.post.publish'), async (req, post, b) => {
        const out = await posts.schedule(req.viewer, post, { at: b.at, revision: b.revision, action: b.action || 'publish' });
        return { job: out.job, created: out.created, post: await postDto(out.post, { full: true }) };
    }, 201);
    write('delete', '/posts/:id/schedule', guard('blog.post.schedule'), B('blog.post.publish'), async (req, post) => {
        const out = await posts.cancelSchedule(req.viewer, post);
        return { cancelled: out.cancelled, post: await postDto(out.post, { full: true }) };
    });
    write('post', '/posts/:id/unpublish', guard('blog.post.unpublish'), B('blog.post.publish'), async (req, post) => {
        const out = await posts.unpublish(req.viewer, post, tp(req));
        return { post: await postDto(out.post, { full: true }), changed: out.changed };
    });
    write('delete', '/posts/:id', guard('blog.post.delete'), B('blog.post.delete'), async (req, post) => {
        await posts.remove(req.viewer, post, tp(req));
        return { deleted: true, id: post.id };
    });
    write('post', '/posts/:id/revert', guard('blog.post.update'), B('blog.post.update'), async (req, post, b) => {
        const out = await posts.revert(req.viewer, post, { toRevision: b.to_revision ?? b.toRevision, expectedRevision: b.expected_revision ?? b.expectedRevision });
        return { revision: out.revision.number, post: await postDto(out.post, { full: true, revision: out.revision }) };
    }, 201);
    // A review by the AI editor (a svc:… principal acting as itself) needs blog.review.ai_editor.
    // People, and services acting for a person, are judged by posts.review as before.
    const reviewGuard = (req, res, next) => {
        const v = req.viewer;
        // A review is the person's own act: a bot's key cannot say a person read it.
        if (v && v.via === 'key') return contracts.http.sendProblem(res, 403, 'key.cannot_review', { detail: 'A review is a person\'s: approve it signed in at openvibe.blog/write', ctx: req.ov });
        if (!v || v.kind !== 'service' || v.subject) return next();
        const c = checkCapability(v.claims, CAPABILITIES.REVIEW_AI_EDITOR);
        if (c.allowed) return next();
        return contracts.http.sendProblem(res, 403, c.code, { detail: c.reason, ctx: req.ov });
    };
    router.post('/posts/:id/reviews', reviewGuard, B('blog.post.publish'), jsonBody, run(async (req) => {
        const { post } = await mustPost(req);
        const b = req.body || {};
        const review = await posts.review(req.viewer, post, { revision: b.revision, decision: b.decision, note: b.note }, tp(req));
        await after({ ...post }, post.id, req);
        return { review };
    }, 201));
    write('post', '/posts/:id/attachments', guard('blog.post.update'), B('blog.post.media'), async (req, post, b) => ({
        attachment: await posts.attach(req.viewer, post, { mediaId: b.media_id ?? b.mediaId, role: b.role, alt: b.alt, caption: b.caption, position: b.position }),
    }), 201);
    // The post's page as it would be read, for who may edit it: a bot sees its draft before anybody else does.
    router.get('/posts/:id/preview', guard('blog.post.read'), B('blog.post.preview'), async (req, res, next) => {
        try {
            const { post, blog } = await mustPost(req);
            if (!await access.canWrite(store, req.viewer, blog, 'edit', post)) throw new ApiError(404, 'post.not_found', 'No such post');
            const n = Number(req.query.revision);
            const rev = Number.isSafeInteger(n) && n > 0 ? await posts.revision(post, n) : await posts.head(post);
            if (!rev) throw new ApiError(404, 'revision.not_found', 'No such revision');
            await ctx.publicRoutes.renderPost(req, res, { blog, post, rev, preview: true });
        } catch (err) { run(async () => { throw err; })(req, res, next); }
    });

    // The picture itself as the body (image/…, 15 MB), its words in the query: a bot with a blog key needs no other key.
    const picture = express.raw({ type: ['image/*', 'application/octet-stream'], limit: MAX_BYTES });
    const pictureBody = (req, res, next) => picture(req, res, (err) => {
        if (!err) return next();
        const big = err.status === 413 || err.type === 'entity.too.large';
        return contracts.http.sendProblem(res, big ? 413 : 400, big ? 'image.too_large' : 'image.unreadable', { detail: big ? `A picture may be at most ${MAX_BYTES / 1048576} MB` : 'The picture did not arrive whole', ctx: req.ov });
    });
    router.post('/posts/:id/images', guard('blog.post.update'), B('blog.post.media'), pictureBody, run(async (req) => {
        const { post } = await mustPost(req);
        const before = { ...post };
        const word = (v) => (typeof v === 'string' ? v : undefined);
        const q = req.query || {};
        const out = await ctx.postImages.add(req.viewer, post, req.body, { alt: word(q.alt), caption: word(q.caption), role: word(q.role), position: word(q.position) });
        await after(before, post.id, req);
        return out;
    }, 201));
    // Any file as the body (any type, 25 MB), its words in the query: read, kept in Media, attached with the role 'file'.
    const anyFile = express.raw({ type: () => true, limit: FILE_MAX_BYTES });
    const fileBody = (req, res, next) => anyFile(req, res, (err) => {
        if (!err) return next();
        const big = err.status === 413 || err.type === 'entity.too.large';
        return contracts.http.sendProblem(res, big ? 413 : 400, big ? 'file.too_large' : 'file.unreadable', { detail: big ? `A file may be at most ${FILE_MAX_BYTES / 1048576} MB` : 'The file did not arrive whole', ctx: req.ov });
    });
    router.post('/posts/:id/files', guard('blog.post.update'), B('blog.post.media'), fileBody, run(async (req) => {
        const { post } = await mustPost(req);
        const before = { ...post };
        const word = (v) => (typeof v === 'string' ? v : undefined);
        const q = req.query || {};
        const out = await ctx.postFiles.add(req.viewer, post, req.body, { name: word(q.name), title: word(q.title), caption: word(q.caption), alt: word(q.alt),
            size: word(q.size), cover: word(q.cover), allowPersonal: word(q.allow_personal), unchecked: word(q.unchecked) });
        await after(before, post.id, req);
        return out;
    }, 201));
    write('delete', '/posts/:id/attachments/:aid', guard('blog.post.update'), B('blog.post.media'), async (req, post) => ({ removed: await posts.detach(req.viewer, post, req.params.aid) }));
    // Short links (12-17): openvibe.blog/<slug> → this post. OpenVibe admins (viewer.staff) only; the domain refuses others.
    router.get('/posts/:id/short-link', run(async (req) => {
        const { post } = await mustPost(req);
        if (!access.isStaff(req.viewer)) throw new ApiError(403, 'short_link.staff_only', 'Only OpenVibe admins can see short links');
        const slug = await ctx.shortLinks.forPost(post.id);
        return { short_link: slug ? { slug, url: ctx.publication.abs(`/${slug}`) } : null };
    }));
    router.put('/posts/:id/short-link', B('blog.post.update'), jsonBody, run(async (req) => {
        const { post } = await mustPost(req);
        return { short_link: await ctx.shortLinks.set(req.viewer, post, (req.body || {}).slug) };
    }));
    router.delete('/posts/:id/short-link', B('blog.post.update'), run(async (req) => {
        const { post } = await mustPost(req);
        return await ctx.shortLinks.clear(req.viewer, post);
    }));

    async function readable(req) {
        const { post, blog } = await mustPost(req);
        if (!(await access.canWrite(store, req.viewer, blog, 'edit', post) || access.isStaff(req.viewer))) throw new ApiError(404, 'post.not_found', 'No such post');
        return post;
    }
    router.get('/posts/:id/revisions', guard('blog.post.read'), run(async (req) => {
        const post = await readable(req);
        return { revisions: (await posts.revisions(post, { limit: req.query.limit, before: req.query.before })).map(({ content, ...r }) => ({ ...r, length: content.length })) };
    }));
    router.get('/posts/:id/revisions/:n', guard('blog.post.read'), run(async (req) => {
        const post = await readable(req);
        const rev = await posts.revision(post, parseInt(req.params.n, 10));
        if (!rev) throw new ApiError(404, 'revision.not_found', 'No such revision');
        return { revision: rev, citations: await posts.citations(post, rev.number) };
    }));
    // Publication receipts (SRC-04): the post's writers and staff only, like its revisions.
    router.get('/posts/:id/receipts', guard('blog.post.read'), run(async (req) => {
        const post = await readable(req);
        return { receipts: await posts.receipts(post, { limit: req.query.limit }) };
    }));
    router.get('/posts/:id/diff', guard('blog.post.read'), B('blog.post.diff'), run(async (req) => {
        const post = await readable(req);
        return { diff: await posts.diff(post, parseInt(req.query.from, 10), parseInt(req.query.to, 10), req.query.mode) };
    }));

    router.use((req, res) => contracts.http.sendProblem(res, 404, 'route.not_found', { detail: 'Not found', ctx: req.ov }));
    return router;
}

module.exports = { createApi };
