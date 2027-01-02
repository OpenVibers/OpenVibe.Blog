'use strict';

/**
 * The editor as plain HTML forms (no JavaScript needed). Signed-in members only (Network SSO);
 * every POST carries the form token. Every response is private, no-store and noindex.
 *
 *   GET  /write                              your blogs; start your blog
 *   POST /write/start                        create your member blog (first use)
 *   GET  /write/@:handle                     the blog's posts (drafts included)
 *   GET  /write/@:handle/new, POST …/new     a new draft
 *   POST /write/@:handle/ai-draft             a new draft written by OpenVibe.AI (blog.draft_post)
 *   POST /write/@:handle/ask                  Ask Vibe: selected words shorter or corrected ({ text }), nothing saved
 *   GET  /write/posts/:id, POST …            edit (a new revision; 412 when someone saved first)
 *   POST /write/posts/:id/{publish,schedule,unschedule,unpublish,delete,review,revert}
 *   POST /write/posts/:id/media, …/media/:aid/remove
 *   GET  /write/posts/:id/revisions          history and diffs     GET /write/posts/:id/preview
 *   GET|POST /write/@:handle/settings        title, theme, feeds   POST /write/@:handle/members[/remove]
 */
const express = require('express');
const { ids } = require('openvibe-contracts');
const { escapeHtml: esc } = require('openvibe-publishing/ssr');
const { renderPage } = require('../render/layout');
const editor = require('../render/editor');
const titleRevisions = require('../domain/title-revisions');
const blockRender = require('../render/blocks');
const { csrfToken, checkCsrf } = require('../auth/forms');
const { asApiError } = require('./errors');
const cache = require('openvibe-shared/cache-policy');
const glyphs = require('openvibe-shared/glyphs');
const looks = require('../domain/looks');

/** Checkbox + hidden fallback arrive as ['1','0']; a text field repeated keeps its last value. */
const one = (v) => (Array.isArray(v) ? (v.includes('1') ? '1' : v[v.length - 1]) : v);

function formInput(body) {
    const b = {};
    for (const [k, v] of Object.entries(body || {})) b[k] = one(v);
    // The Look card (render/editor.js): its fields as one look; "No look" clears it.
    const look = looks.fromForm(b);
    if (look !== undefined) b.look = look;
    return b;
}

const isRevision = (value) => typeof value === 'string' && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value));

/** An editor page with only the view state that page understands (tab/filter, revision pair, preview revision). */
function editorViewPath(base, subPath, query) {
    const path = base + (subPath === '/' ? '' : subPath);
    const { from, to, revision } = query;
    // Pass only the view state belonging to the matched editor page through SSO.
    if (/^\/@[^/]+\/?$/.test(subPath)) {
        const view = editor.studioViewQuery(query);
        if (view.size) return `${path}?${view}`;
    } else if (/^\/posts\/[^/]+\/revisions\/?$/i.test(subPath) && isRevision(from) && isRevision(to)) {
        return `${path}?${new URLSearchParams({ from, to })}`;
    } else if (/^\/posts\/[^/]+\/preview\/?$/i.test(subPath) && isRevision(revision)) {
        return `${path}?${new URLSearchParams({ revision })}`;
    }
    return path;
}

function editorReturnPath(req) {
    return editorViewPath(req.baseUrl, req.path, req.query);
}

/** The editor pages a person can be sent back to (the GET routes below). */
const EDITOR_PAGE = /^\/(?:keys|voice|@[^/]+(?:\/new|\/settings|\/title-revisions)?|posts\/[^/]+(?:\/revisions|\/preview)?)?\/?$/i;

/**
 * The editor page(s) a form posted to `subPath` sits on (server/render/editor.js), the first being
 * the one it returns to when the browser sent no usable Referer. `tab` is the Studio tab the form
 * is in; `studio` stands for any blog's Studio (a post's New cover also sits on the Covers tab).
 */
function formPages(subPath) {
    let m;
    if ((m = /^\/posts\/([^/]+)\/revert\/?$/i.exec(subPath))) return [{ path: `/posts/${m[1]}/revisions` }];
    if ((m = /^\/posts\/([^/]+)\/cover\/?$/i.exec(subPath))) return [{ path: `/posts/${m[1]}` }, { studio: true, tab: 'covers' }];
    if ((m = /^\/posts\/([^/]+)/i.exec(subPath))) return [{ path: `/posts/${m[1]}` }];
    if ((m = /^\/@([^/]+)\/(?:new|ai-draft|devblog)\/?$/i.exec(subPath))) return [{ path: `/@${m[1]}/new` }];
    if ((m = /^\/@([^/]+)\/title-revisions\/(?:prepare|approve)\/?$/i.exec(subPath))) return [{ path: `/@${m[1]}/title-revisions` }];
    if ((m = /^\/@([^/]+)\/(?:settings|members)(?:\/|$)/i.exec(subPath))) return [{ path: `/@${m[1]}/settings` }];
    if ((m = /^\/@([^/]+)\/sharing\/?$/i.exec(subPath))) return [{ path: `/@${m[1]}`, tab: 'settings' }];
    if ((m = /^\/@([^/]+)\/notes(?:\/|$)/i.exec(subPath))) return [{ path: `/@${m[1]}`, tab: 'feed' }];
    if ((m = /^\/@([^/]+)(?:\/|$)/.exec(subPath))) return [{ path: `/@${m[1]}` }];
    if ((m = /^\/(keys|voice)(?:\/|$)/i.exec(subPath))) return [{ path: `/${m[1]}` }];
    if (/^\/start\/?$/i.test(subPath)) return [{ path: '/' }];
    return [];
}

/** Whether the Referer's editor page (`sub`, and `view`, the view state it keeps) is `page`, the same tab included. */
function isFormPage(page, sub, view) {
    const plain = (p) => p.replace(/(.)\/$/, '$1').toLowerCase();
    if (page.studio ? !/^\/@[^/]+\/?$/.test(sub) : plain(sub) !== plain(page.path)) return false;
    return !page.tab || view.get('tab') === page.tab;
}

/**
 * Where a signed-out form submit returns after sign-in: the editor page the form was on. The
 * Referer counts only when it is this origin and names that page (then it keeps that page's own
 * view state, such as a revision pair); otherwise the page that hosts the form, never anywhere else.
 */
function formReturnPath(req, baseUrl) {
    const pages = formPages(req.path);
    const referer = req.get('referer');
    if (referer) {
        try {
            const origin = new URL(baseUrl).origin;
            const url = new URL(referer, origin);
            const sub = url.pathname.slice(req.baseUrl.length) || '/';
            if (url.origin === origin && url.pathname.startsWith(req.baseUrl) && sub.startsWith('/') && EDITOR_PAGE.test(sub)) {
                // The query as that page's GET route reads it (a repeated ?tab= is no tab there), and the
                // tab compared is the one the returned link keeps, so the check and the link agree.
                const parse = req.app.get('query parser fn');
                const back = editorViewPath(req.baseUrl, sub, parse ? parse(url.search.slice(1)) : {});
                const view = new URLSearchParams(back.split('?')[1] || '');
                if (!pages.length || pages.some((page) => isFormPage(page, sub, view))) return back;
            }
        } catch { /* not a URL: use the form's page */ }
    }
    const home = pages[0] || { path: '/' };
    return req.baseUrl + (home.path === '/' ? '' : home.path) + (home.tab ? `?${new URLSearchParams({ tab: home.tab })}` : '');
}

function createEditorRoutes(ctx) {
    const { config, store, blogs, posts, publication, access, people, viewers, effects, publicRoutes, limits, sharing, apiKeys } = ctx;
    const router = express.Router();
    const form = express.urlencoded({ extended: false, limit: '600kb' });
    router.use(viewers.middleware({ services: false }));
    router.use((req, res, next) => {
        res.set('Cache-Control', cache.htmlHeaders({ private: true }));
        res.set('X-Robots-Tag', 'noindex, nofollow');
        res.vary('Cookie');
        if (req.viewer.kind !== 'user') {
            // A gated page answers on this origin, noindex, instead of bouncing to sign-in: a crawler
            // that followed the redirect read openvibe.network's canonical as this page's. The page
            // links to sign-in, so a person is one click from where the redirect used to take them.
            if (req.method === 'GET') {
                const editorPath = editorReturnPath(req);
                return publicRoutes.messagePage(req, res, 401, 'Sign in to write', 'The editor is for OpenVibe accounts. Sign in and you come straight back here.', { href: `/auth/login?next=${encodeURIComponent(editorPath)}`, label: 'Sign in with OpenVibe' });
            }
            // A form sent after the session ended: nothing was saved; sign-in returns to the form's page.
            return publicRoutes.messagePage(req, res, 401, 'Sign in first', 'Your session ended, so this was not saved. Sign in and you come back to the page to try again.', { href: `/auth/login?next=${encodeURIComponent(formReturnPath(req, config.baseUrl))}`, label: 'Sign in' });
        }
        if (!req.viewer.subject) return publicRoutes.messagePage(req, res, 403, 'Account not ready', 'Your OpenVibe sign-in did not include an account id. Sign out and in again.');
        next();
    });
    // Per-actor limits (http/actor-limits.js), for a signed-in member and before the form is read: each
    // form shares its budget with the API route that does the same thing.
    const B = (name) => limits.budget(name);
    router.post('/start', B('blog.blog.create'));
    router.post('/@:handle/devblog', B('blog.post.ai_draft'));
    router.post('/@:handle/ai-draft', B('blog.post.ai_draft'));
    router.post('/@:handle/ask', B('blog.post.ai_edit'));
    router.post('/@:handle/new', B('blog.post.create'));
    router.post('/@:handle/settings', B('blog.blog.configure'));
    router.post('/@:handle/title-revisions/prepare', B('blog.post.update'));
    router.post('/@:handle/title-revisions/approve', B('blog.post.publish'));
    router.post('/@:handle/sharing', B('blog.blog.configure'));
    router.post(['/@:handle/members', '/@:handle/members/remove'], B('blog.member.manage'));
    router.post(['/posts/:id', '/posts/:id/revert'], B('blog.post.update'));
    router.post(['/posts/:id/publish', '/posts/:id/schedule', '/posts/:id/unschedule', '/posts/:id/unpublish', '/posts/:id/review', '/posts/:id/checks'], B('blog.post.publish'));
    router.post('/posts/:id/delete', B('blog.post.delete'));
    router.post(['/posts/:id/media', '/posts/:id/media/:aid/remove'], B('blog.post.media'));
    // A new cover is an AI picture on Blog's budget: the AI draft's pace (12-13).
    router.post('/posts/:id/cover', B('blog.post.ai_draft'));
    router.post('*', form, (req, res, next) => {
        if (!checkCsrf(config, req.viewer, req.body && one(req.body._csrf))) return publicRoutes.messagePage(req, res, 403, 'Form expired', 'Reload the page and submit it again.');
        next();
    });

    const wrap = (fn) => async (req, res, next) => {
        try { await fn(req, res, next); } catch (err) {
            const e = asApiError(err);
            if (!e) return next(err);
            const text = e.code === 'revision.conflict'
                ? `Someone saved revision ${e.extra && e.extra.current} while you were editing. Your text was not saved: open the post again, re-apply your change and save.`
                : e.message;
            publicRoutes.messagePage(req, res, e.status, 'That did not work', text, { href: req.get('referer') && /^\//.test(new URL(req.get('referer'), config.baseUrl).pathname) ? new URL(req.get('referer'), config.baseUrl).pathname : '/write', label: 'Back' });
        }
    };

    function page(req, res, title, body, status = 200) {
        const decision = publicRoutes.pageDecision(req.path, { indexable: false });
        res.status(status).type('html').send(renderPage({ title, body, decision, viewer: req.viewer, config, path: req.originalUrl, bodyClass: 'editor' }));
    }

    const csrf = (req) => csrfToken(config, req.viewer);
    // A link resolves when it answers 2xx (HEAD, 6s). The review gate's HTTP check, in the editor only.
    const verifyLink = async (url) => {
        try {
            const r = await globalThis.fetch(url, { method: 'HEAD', redirect: 'follow', signal: AbortSignal.timeout(6000) });
            return r.status >= 200 && r.status < 400;
        } catch { return false; }
    };
    const flashOf = (req) => (req.query.saved ? { kind: 'ok', text: String(req.query.saved).slice(0, 200) } : null);

    async function blogFor(req) {
        const blog = await blogs.byHandle(req.params.handle);
        if (!blog) return null;
        return await access.effectiveRole(store, req.viewer, blog) || access.isStaff(req.viewer) ? blog : null;
    }

    async function postFor(req) {
        const post = await posts.get(req.params.id);
        if (!post || post.state === 'deleted') return null;
        const blog = await posts.blogOf(post);
        if (!await access.canWrite(store, req.viewer, blog, 'edit', post) && !access.isStaff(req.viewer)) return null;
        return { post, blog };
    }

    const notFound = (req, res) => publicRoutes.notFound(req, res);

    // ── Home, first use ─────────────────────────────────────

    router.get('/', wrap(async (req, res) => {
        const mine = await blogs.blogsOf(req.viewer.subject);
        const official = await blogs.official();
        if (req.viewer.editorial && !mine.some((b) => b.id === official.id)) mine.unshift({ ...official, role: 'owner (staff)' });
        page(req, res, 'Write', editor.home({ viewer: req.viewer, blogs: mine, csrf: csrf(req), suggestedHandle: req.viewer.user && req.viewer.user.username ? String(req.viewer.user.username).toLowerCase() : '', message: flashOf(req) }));
    }));

    // ── Blog keys: a bot posts as you over the API (11-29) ──────
    router.get('/keys', wrap(async (req, res) => {
        page(req, res, 'Blog keys', editor.keysPage({ keys: apiKeys ? await apiKeys.list(req.viewer.subject) : [], csrf: csrf(req), message: flashOf(req), baseUrl: config.baseUrl }));
    }));
    router.post('/keys', wrap(async (req, res) => {
        const b = formInput(req.body);
        const { key, record } = await apiKeys.create(req.viewer, { label: b.label, ai: b.ai === '1' });
        // Shown once, on this answer only: never in a URL, a log or the list.
        res.set('Cache-Control', 'no-store');
        page(req, res, 'Your new key', editor.keyMade({ key, record, baseUrl: config.baseUrl }));
    }));
    router.post('/keys/:id/revoke', wrap(async (req, res) => {
        const ok = await apiKeys.revoke(req.viewer.subject, req.params.id);
        res.redirect(303, `/write/keys?saved=${encodeURIComponent(ok ? 'Key revoked: it stops working now.' : 'That key was already revoked.')}`);
    }));

    router.post('/start', wrap(async (req, res) => {
        const b = formInput(req.body);
        const { blog } = await blogs.ensureMemberBlog({ subject: req.viewer.subject, username: req.viewer.user && req.viewer.user.username, handle: b.handle, title: b.title });
        res.redirect(303, `/write/@${blog.handle}?saved=${encodeURIComponent('Your blog is ready.')}`);
    }));

    // ── A blog ──────────────────────────────────────────────

    router.get('/@:handle', wrap(async (req, res) => {
        const blog = await blogFor(req);
        if (!blog) return notFound(req, res);
        const list = await posts.listForDashboard(blog, req.viewer);
        const heads = new Map(await Promise.all(list.map(async (p) => [p.id, ((await posts.head(p)) || { fields: {} }).fields])));
        const defaultAudience = sharing ? await sharing.defaultOf(req.viewer.subject, 'post') : 'public';
        // Feed your blog (12-13): the panel for those who may write here.
        const waiting = ctx.notes ? await ctx.notes.list(req.viewer, blog).catch(() => null) : null;
        const notesHtml = waiting ? editor.notesPanel({ blog, notes: waiting, csrf: csrf(req), aiOn: Boolean(ctx.aiDrafts && ctx.aiDrafts.enabled) }) : '';
        // The Studio (12-13, plan §11b B5): one page per blog in tabs that work without JavaScript (?tab=…): the posts with
        // their covers, what feeds it, the covers, and its settings.
        const covers = posts.coversOf ? await posts.coversOf(list.map((p) => p.id)).catch(() => new Map()) : new Map();
        // A new cover where Blog draws covers on its own budget: the official blog, for someone who may edit there (as the
        // post editor's Cover card decides).
        const coverStyles = blog.kind === 'official' && ctx.covers && ctx.covers.enabled && await access.canWrite(store, req.viewer, blog, 'edit') ? COVER_STYLES : null;
        page(req, res, blog.title, editor.blogDashboard({ blog, notesHtml, posts: list, heads, covers, coverStyles, tab: String(req.query.tab || ''), show: String(req.query.show || ''), role: await access.effectiveRole(store, req.viewer, blog) || 'staff', csrf: csrf(req), message: flashOf(req), publicUrl: publication.blogPath(blog), defaultAudience }));
    }));

    const titleOwner = async req => {
        const blog = await blogFor(req);
        return blog && blog.kind === 'official' && blog.status === 'active' && await access.effectiveRole(store, req.viewer, blog) === 'owner' ? blog : null;
    };
    const titleChoices = body => [].concat(body?.selected || []).slice(0, titleRevisions.LIMIT).flatMap(value => {
        const [id, revision, ...rest] = String(value).split(':');
        if (!id || !isRevision(revision) || rest.length) return [];
        return [{ id, revision: Number(revision), title: one(body[`title_${id}`]) }];
    });
    router.get('/@:handle/title-revisions', wrap(async (req, res) => {
        const blog = await titleOwner(req);
        if (!blog) return notFound(req, res);
        page(req, res, 'Review titles', editor.titleRevisionsPage({ blog, rows: await titleRevisions.list(ctx, blog), csrf: csrf(req), message: flashOf(req) }));
    }));
    for (const action of ['prepare', 'approve']) router.post(`/@:handle/title-revisions/${action}`, wrap(async (req, res) => {
        const blog = await titleOwner(req);
        if (!blog) return notFound(req, res);
        const out = await titleRevisions[action](ctx, req.viewer, blog, titleChoices(req.body));
        const n = action === 'prepare' ? out.saved : out.approved;
        const message = `${n} ${action === 'prepare' ? 'draft titles saved' : 'draft titles approved'}. ${out.skipped} skipped. Nothing published.`;
        res.redirect(303, `/write/@${blog.handle}/title-revisions?saved=${encodeURIComponent(message)}`);
    }));

    router.get('/@:handle/new', wrap(async (req, res) => {
        const blog = await blogFor(req);
        if (!blog || !await access.canWrite(store, req.viewer, blog, 'create')) return notFound(req, res);
        const aiForm = ctx.aiDrafts && ctx.aiDrafts.enabled ? editor.aiDraftForm({ blog, csrf: csrf(req) }) : '';
        const defaultVisibility = sharing ? await sharing.defaultOf(req.viewer.subject, 'post') : 'public';
        page(req, res, 'New post', `<p><a href="/write/@${esc(blog.handle)}">${glyphs.svg('arrow-left', { size: 14 })} ${esc(blog.title)}</a></p><h1>New post</h1>${aiForm}${editor.postForm({ blog, post: null, head: null, terms: {}, series: null, csrf: csrf(req), action: `/write/@${blog.handle}/new`, defaultVisibility, ask: Boolean(aiForm) })}`);
    }));

    // Feed your blog (12-13, plan §11b B3): keep notes and links; write a draft from what is waiting; remove one.
    router.post('/@:handle/notes', wrap(async (req, res) => {
        const blog = await blogFor(req);
        if (!blog || !ctx.notes) return notFound(req, res);
        const b = req.body || {};
        const links = String(b.links || '').split(/\s*\n\s*/).map((l) => l.trim()).filter(Boolean);
        const kept = await ctx.notes.add(req.viewer, blog, { notes: String(b.notes || ''), links });
        if (b.then === 'draft' && ctx.aiDrafts && ctx.aiDrafts.enabled) {
            const recent = (await ctx.reading.feedItems(blog, { limit: 5 }).catch(() => [])).map((i) => i && i.title).filter(Boolean);
            const { post } = await ctx.notes.draft(req.viewer, blog, { recent });
            await effects.after(null, post, req.ov);
            return res.redirect(303, `/write/posts/${post.id}?saved=${encodeURIComponent('AI draft written from what you fed the blog. It stays a draft until you review and publish it.')}`);
        }
        res.redirect(303, `/write/@${encodeURIComponent(blog.handle)}?saved=${encodeURIComponent(`Kept ${kept.length} ${kept.length === 1 ? 'thing' : 'things'} for the next post.`)}#feed`);
    }));
    router.post('/@:handle/notes/draft', wrap(async (req, res) => {
        const blog = await blogFor(req);
        if (!blog || !ctx.notes || !ctx.aiDrafts || !ctx.aiDrafts.enabled) return notFound(req, res);
        const recent = (await ctx.reading.feedItems(blog, { limit: 5 }).catch(() => [])).map((i) => i && i.title).filter(Boolean);
        const { post } = await ctx.notes.draft(req.viewer, blog, { recent });
        await effects.after(null, post, req.ov);
        res.redirect(303, `/write/posts/${post.id}?saved=${encodeURIComponent('AI draft written from what you fed the blog. It stays a draft until you review and publish it.')}`);
    }));
    router.post('/@:handle/notes/:id/remove', wrap(async (req, res) => {
        const blog = await blogFor(req);
        if (!blog || !ctx.notes) return notFound(req, res);
        await ctx.notes.remove(req.viewer, blog, req.params.id);
        res.redirect(303, `/write/@${encodeURIComponent(blog.handle)}#feed`);
    }));

    // Draft with AI: the draft is AI-authored and stays a noindex draft until someone reviews it.
    router.post('/@:handle/devblog', wrap(async (req, res) => {
        const blog = await blogFor(req); if (!blog) return notFound(req, res);
        const { post } = await ctx.devblog.draft(req.viewer, blog, { service: String(req.body.service || ''), retry: true }, { traceparent: req.ov && req.ov.traceparent });
        await effects.after(null, post, req.ov);
        res.redirect(303, `/write/posts/${post.id}?saved=Devblog%20draft%20ready%20for%20review`);
    }));

    router.post('/@:handle/ai-draft', wrap(async (req, res) => {
        const blog = await blogFor(req);
        if (!blog || !ctx.aiDrafts || !ctx.aiDrafts.enabled) return notFound(req, res);
        const b = formInput(req.body);
        const { post, revision } = await ctx.aiDrafts.draft(req.viewer, blog, { topic: b.topic, brief: b.brief, tone: b.tone, audience: b.audience }, { traceparent: req.ov && req.ov.traceparent });
        await effects.after(null, post, req.ov);
        res.redirect(303, `/write/posts/${post.id}?saved=${encodeURIComponent(`AI draft saved (revision ${revision.number}). It stays a draft, marked as AI-written, until you review and publish it.`)}`);
    }));

    router.post('/@:handle/new', wrap(async (req, res) => {
        const blog = await blogFor(req);
        if (!blog) return notFound(req, res);
        const { post } = await posts.create(req.viewer, blog, formInput(req.body), { traceparent: req.ov && req.ov.traceparent });
        await effects.after(null, post, req.ov);
        res.redirect(303, `/write/posts/${post.id}?saved=${encodeURIComponent('Draft saved (revision 1).')}`);
    }));

    router.get('/@:handle/settings', wrap(async (req, res) => {
        const blog = await blogFor(req);
        if (!blog || !await access.canWrite(store, req.viewer, blog, 'configure')) return notFound(req, res);
        const members = await blogs.members(blog);
        const who = await people.many(members.map((m) => m.subject));
        page(req, res, 'Settings', editor.settingsPage({ blog, feed: await blogs.feedSettings(blog), members, people: who, themes: Object.values(blogs.THEMES), csrf: csrf(req), message: flashOf(req) }));
    }));

    router.post('/@:handle/settings', wrap(async (req, res) => {
        const blog = await blogFor(req);
        if (!blog || !await access.canWrite(store, req.viewer, blog, 'configure')) return notFound(req, res);
        const b = formInput(req.body);
        await store.tx(async () => {
            const updated = await blogs.update(blog, { title: b.title, description: b.description, language: b.language });
            if (b.theme) await blogs.setTheme(updated, b.theme);
            await blogs.setFeedSettings(updated, { rss: b.rss === '1', atom: b.atom === '1', json: b.json === '1', itemCount: b.itemCount, fullContent: b.fullContent === '1' });
        });
        res.redirect(303, `/write/@${blog.handle}/settings?saved=${encodeURIComponent('Settings saved.')}`);
    }));

    // Sharing defaults (VISIBILITY-EVERYWHERE rules 1-2): the person's audience for new posts, and
    // "Apply to all my existing posts" over the posts this person wrote on this blog.
    router.post('/@:handle/sharing', wrap(async (req, res) => {
        const blog = await blogFor(req);
        if (!blog || !await access.canWrite(store, req.viewer, blog, 'create')) return notFound(req, res);
        if (!sharing) return publicRoutes.messagePage(req, res, 503, 'Sharing is not available', 'Try again in a moment.', { href: `/write/@${blog.handle}`, label: 'Back' });
        const b = formInput(req.body);
        const audience = ['public', 'unlisted', 'private'].includes(b.audience) ? b.audience : null;
        if (!audience) return publicRoutes.messagePage(req, res, 422, 'Choose an audience', 'Everyone, Anyone with the link or Only me.', { href: `/write/@${blog.handle}`, label: 'Back' });
        await sharing.setDefault(req.viewer.subject, audience);
        let applied = 0;
        if (b.apply === '1') {
            const own = await store.db.prepare("SELECT id, state FROM blog_posts WHERE blog_id = ? AND author_subject = ? AND state <> 'deleted' AND visibility <> 'members' ORDER BY updated_at DESC LIMIT 500").all(blog.id, req.viewer.subject);
            applied = await sharing.applyDefault(req.viewer, own, audience);
        }
        const words = { public: 'Everyone', unlisted: 'Anyone with the link', private: 'Only me' }[audience];
        const said = b.apply === '1' ? `New posts: ${words}. Applied to ${applied} existing post${applied === 1 ? '' : 's'}.` : `New posts: ${words}.`;
        res.redirect(303, `/write/@${blog.handle}?saved=${encodeURIComponent(said)}`);
    }));

    router.post('/@:handle/members', wrap(async (req, res) => {
        const blog = await blogFor(req);
        if (!blog || !await access.canWrite(store, req.viewer, blog, 'members')) return notFound(req, res);
        const b = formInput(req.body);
        const who = String(b.member || '').trim().replace(/^@/, '');
        const subject = ids.isSubjectId('user', who) ? who : (await people.byUsername(who) || {}).subject;
        if (!subject) return publicRoutes.messagePage(req, res, 404, 'Member not found', `Nobody called "${who}" has signed in to OpenVibe.Blog yet. Ask them to sign in once, or add them by their usr_ subject id.`, { href: `/write/@${blog.handle}/settings`, label: 'Back' });
        await blogs.setMember(blog, subject, b.role, req.viewer.subject);
        res.redirect(303, `/write/@${blog.handle}/settings?saved=${encodeURIComponent('Member saved.')}`);
    }));

    router.post('/@:handle/members/remove', wrap(async (req, res) => {
        const blog = await blogFor(req);
        if (!blog || !await access.canWrite(store, req.viewer, blog, 'members')) return notFound(req, res);
        await blogs.removeMember(blog, formInput(req.body).subject);
        res.redirect(303, `/write/@${blog.handle}/settings?saved=${encodeURIComponent('Member removed.')}`);
    }));

    // ── A post ──────────────────────────────────────────────

    // A new cover (12-13, Blog plan B5): the official blog's posts, by someone who may edit the post; drawn on Blog's own
    // budget (at most $0.08), in the chosen style, with the post's first picture on it; it replaces the cover.
    const COVER_STYLES = require('../covers').STYLES.map((x) => ({ id: x.id, name: x.id.charAt(0).toUpperCase() + x.id.slice(1).replace(/-/g, ' ') }));
    router.post('/posts/:id/cover', wrap(async (req, res) => {
        const found = await postFor(req);
        if (!found) return notFound(req, res);
        const { post, blog } = found;
        if (blog.kind !== 'official' || !ctx.covers || !ctx.covers.enabled || !await access.canWrite(store, req.viewer, blog, 'edit', post)) return notFound(req, res);
        const b = formInput(req.body);
        const styleId = String(b.style || 'any');
        const head = await posts.head(post);
        const pics = (await posts.attachments(post)).filter((a) => a.role !== 'cover' && a.role !== 'file' && !a.broken);
        const r = await ctx.covers.make(req.viewer, post, { title: head.fields.title, dek: head.fields.summary || '', site: head.fields.site || '',
            shot: pics.length ? { mediaId: pics[0].mediaId } : null, styleId: COVER_STYLES.some((x) => x.id === styleId) ? styleId : 'any' });
        const said = r && r.mediaId ? (r.art === 'ai' ? `New cover made${r.style ? ` (${r.style})` : ''}.` : 'The art had writing in it, so OpenVibe drew its own background. Try another style.') : 'No new cover was made.';
        res.redirect(303, `/write/posts/${post.id}?saved=${encodeURIComponent(said)}`);
    }));

    router.get('/posts/:id', wrap(async (req, res) => {
        const found = await postFor(req);
        if (!found) return notFound(req, res);
        const { post, blog } = found;
        const head = await posts.head(post);
        const published = post.published_revision ? await posts.revision(post, post.published_revision) : null;
        const rec = publication.authorshipOf(head);
        const kinds = await publication.reviewsOf(post, head);
        const terms = await publication.termsOf(post);
        const decision = await publication.decide(blog, { ...post, state: 'published' }, head);
        const patchNotes = ctx.patchNotes ? await ctx.patchNotes.load(post.id) : null;
        const body = editor.editPage({
            blog, post, head, published, decision, patchNotes, jobs: await posts.pendingJobs(post), attachments: await posts.attachments(post), csrf: csrf(req),
            disclosure: rec ? publication.disclosure(rec, kinds) : null,
            needsReview: publication.needsReview(rec) && !publication.approvedReview(kinds),
            publicUrl: publication.postPath(blog, post),
            shortLink: access.isStaff(req.viewer) && ctx.shortLinks ? await ctx.shortLinks.forPost(post.id) : undefined,
            canDelete: await access.canWrite(store, req.viewer, blog, 'delete', post),
            coverStyles: blog.kind === 'official' && ctx.covers && ctx.covers.enabled && await access.canWrite(store, req.viewer, blog, 'edit', post) ? COVER_STYLES : null,
            form: editor.postForm({ blog, post, head, terms, series: await blogs.seriesById(post.series_id), csrf: csrf(req), message: flashOf(req), action: `/write/posts/${post.id}`, baseUrl: config.baseUrl, split: true, ask: Boolean(ctx.aiDrafts && ctx.aiDrafts.enabled) }),
        });
        page(req, res, `Edit: ${head.fields.title}`, body);
    }));

    router.post('/posts/:id', wrap(async (req, res) => {
        const found = await postFor(req);
        if (!found) return notFound(req, res);
        const before = { ...found.post };
        const { post, revision, created } = await posts.update(req.viewer, found.post, formInput(req.body), { traceparent: req.ov && req.ov.traceparent });
        await effects.after(before, post, req.ov);
        res.redirect(303, `/write/posts/${post.id}?saved=${encodeURIComponent(created ? `Saved as revision ${revision.number}.` : 'Saved (the text did not change, so no new revision).')}`);
    }));

    const action = (name, fn, message) => router.post(`/posts/:id/${name}`, wrap(async (req, res) => {
        const found = await postFor(req);
        if (!found && name !== 'unpublish' && name !== 'delete') return notFound(req, res);
        const post = found ? found.post : await posts.get(req.params.id);
        if (!post || post.state === 'deleted') return notFound(req, res);
        const before = { ...post };
        const out = await fn(req, post, formInput(req.body));
        const after = await posts.get(post.id);
        await effects.after(before, after, req.ov);
        if (name === 'delete') return res.redirect(303, `/write/@${(await posts.blogOf(post)).handle}?saved=${encodeURIComponent('Post deleted.')}`);
        res.redirect(303, `/write/posts/${post.id}?saved=${encodeURIComponent(typeof message === 'function' ? message(out) : message)}`);
    }));

    const tp = (req) => ({ traceparent: req.ov && req.ov.traceparent });
    action('publish', async (req, post, b) => await posts.publish(req.viewer, post, { revision: b.revision }, tp(req)), (out) => (out.changed ? 'Published.' : 'That revision was already published.'));
    action('schedule', async (req, post, b) => {
        // <input type="datetime-local"> has no zone: the form says UTC, so it is read as UTC.
        const raw = String(b.at || '');
        const at = /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(raw) ? `${raw}:00Z` : /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?$/.test(raw) ? `${raw}Z` : raw;
        return await posts.schedule(req.viewer, post, { at, revision: b.revision, action: b.action || 'publish' });
    }, (out) => `Scheduled for ${out.job.runAt}.`);
    action('unschedule', async (req, post) => await posts.cancelSchedule(req.viewer, post), 'Schedule cancelled.');
    action('unpublish', async (req, post) => await posts.unpublish(req.viewer, post, tp(req)), 'Unpublished.');
    action('delete', async (req, post, b) => {
        if (b.confirm !== '1') throw Object.assign(new Error('Tick the box to confirm the deletion.'), { name: 'PublishingError', status: 422, code: 'post.confirm_required' });
        return await posts.remove(req.viewer, post, tp(req));
    }, 'Deleted.');
    action('review', async (req, post, b) => await posts.review(req.viewer, post, { revision: b.revision, decision: b.decision, note: b.note || null }, tp(req)), (out) => `Review recorded: ${out.decision}.`);
    action('checks', async (req, post) => {
        if (!ctx.patchNotes) return { blocking: [], warnings: [] };
        const phrases = req.body && req.body.phrases ? [].concat(req.body.phrases) : [];
        const reason = req.body && req.body.reason ? String(formInput(req.body).reason || '') : '';
        if (reason && phrases.length) await ctx.patchNotes.setOverride(post.id, { reason, phrases, by: req.viewer.subject });
        const out = await ctx.patchNotes.check(post.id, { verifyLinks: verifyLink });
        return out ? out.result : { blocking: [], warnings: [] };
    }, (out) => `Checks run: ${((out && out.blocking) || []).length} blocking, ${((out && out.warnings) || []).length} warnings.`);
    action('revert', async (req, post, b) => await posts.revert(req.viewer, post, { toRevision: b.toRevision, expectedRevision: b.expectedRevision }), (out) => `Restored as revision ${out.revision.number}.`);
    action('media', async (req, post, b) => await posts.attach(req.viewer, post, { mediaId: b.mediaId, role: b.role, alt: b.alt, caption: b.caption }), 'Media attached.');
    // Short link (12-17): staff set or remove openvibe.blog/<slug> for this post (server/domain/short-links.js).
    action('short-link', async (req, post, b) => (b.remove ? await ctx.shortLinks.clear(req.viewer, post) : await ctx.shortLinks.set(req.viewer, post, b.slug)),
        (out) => (out && out.slug ? `Short link saved: openvibe.blog/${out.slug}` : 'Short link removed.'));
    router.post('/posts/:id/media/:aid/remove', wrap(async (req, res) => {
        const found = await postFor(req);
        if (!found) return notFound(req, res);
        await posts.detach(req.viewer, found.post, req.params.aid);
        res.redirect(303, `/write/posts/${found.post.id}?saved=${encodeURIComponent('Media removed.')}`);
    }));

    // ── The block inserter ──────────────────────────────────
    // The form's live preview: the same renderer the post page uses, never a second implementation.
    router.post('/preview', B('blog.post.preview'), async (req, res, next) => {
        try {
            const b = formInput(req.body);
            const markdown = String(b.markdown || '').slice(0, 600 * 1024);
            // A post's own attachments resolve, so a figure in the preview looks as it will on the page.
            let attachments = [];
            let urlFor = () => null;
            const postId = String(b.post_id || '');
            if (postId) {
                const post = await posts.get(postId);
                if (post && post.state !== 'deleted') {
                    const blog = await posts.blogOf(post);
                    if (await access.canWrite(store, req.viewer, blog, 'edit', post) || access.isStaff(req.viewer)) {
                        attachments = await store.attachments.list(post.id);
                        urlFor = ctx.media.urlFor;
                    }
                }
            }
            const rendered = blockRender.renderBody(markdown, attachments, { urlFor, rel: 'noopener', headingShift: 1, code: true });
            res.json({ ok: true, html: rendered.html, sections: rendered.sections });
        } catch (err) { next(err); }
    });

    // "Find a picture" in the inserter: the shared image task's find mode through OpenVibe.AI. The browser
    // no longer calls Openverse or Commons itself; the task keeps licence and author and stores the picture.
    router.post('/find-images', B('blog.post.preview'), async (req, res, next) => {
        try {
            if (!ctx.aiDrafts || !ctx.aiDrafts.imageEnabled) return res.status(503).json({ code: 'ai.not_configured', detail: 'OpenVibe.AI has no image task on this server yet.' });
            const out = await ctx.aiDrafts.findImages(req.viewer, await blogs.official(), formInput(req.body), { traceparent: req.ov && req.ov.traceparent });
            res.json(out);
        } catch (err) {
            const e = asApiError(err);
            if (e && e.status >= 400 && e.status < 500) return res.status(e.status).json({ code: e.code, detail: e.message });
            next(err);
        }
    });

    // "Make an image" in the inserter: the image task through OpenVibe.AI, the same service the AI draft uses.
    router.post('/make-image', B('blog.post.ai_draft'), async (req, res, next) => {
        try {
            if (!ctx.aiDrafts || !ctx.aiDrafts.imageEnabled) return res.status(503).json({ code: 'ai.not_configured', detail: 'OpenVibe.AI has no image task on this server yet.' });
            const out = await ctx.aiDrafts.image(req.viewer, await blogs.official(), formInput(req.body), { traceparent: req.ov && req.ov.traceparent });
            res.json(out);
        } catch (err) {
            const e = asApiError(err);
            if (e && e.status >= 400 && e.status < 500) return res.status(e.status).json({ code: e.code, detail: e.message });
            next(err);
        }
    });

    // Ask Vibe in the writing surface: the selected words shorter or corrected, answered as { text } for the editor to place.
    router.post('/@:handle/ask', async (req, res, next) => {
        try {
            const blog = await blogFor(req);
            if (!blog) return res.status(404).json({ code: 'blog.not_found', detail: 'No such blog.' });
            if (!ctx.aiDrafts || !ctx.aiDrafts.enabled) return res.status(503).json({ code: 'ai.not_configured', detail: 'Vibe is not available on this server yet.' });
            const b = formInput(req.body);
            res.json(await ctx.aiDrafts.rewrite(req.viewer, blog, { text: b.text, how: b.how }, { traceparent: req.ov && req.ov.traceparent }));
        } catch (err) {
            const e = asApiError(err);
            if (e && e.status >= 400 && e.status < 500) return res.status(e.status).json({ code: e.code, detail: e.message });
            next(err);
        }
    });

    // Settings → How I write: the voice card the AI prompt uses.
    router.get('/voice', wrap(async (req, res) => {
        const mine = await ctx.patchNotes.voice.get(req.viewer.subject);
        const official = await ctx.patchNotes.voice.official();
        page(req, res, 'How I write', editor.voicePage({ viewer: req.viewer, mine, official, csrf: csrf(req), message: flashOf(req) }));
    }));
    router.post('/voice', wrap(async (req, res) => {
        const b = formInput(req.body);
        await ctx.patchNotes.voice.set(req.viewer.subject, { ...b, never: String(b.never || '').split(','), public: b.public === '1' });
        res.redirect(303, `/write/voice?saved=${encodeURIComponent('Your card is saved.')}`);
    }));

    router.get('/posts/:id/revisions', wrap(async (req, res) => {
        const found = await postFor(req);
        if (!found) return notFound(req, res);
        const { post } = found;
        const head = await posts.head(post);
        const from = parseInt(req.query.from, 10);
        const to = parseInt(req.query.to, 10);
        const diff = Number.isInteger(from) && Number.isInteger(to) ? await posts.diff(post, from, to, 'word') : null;
        page(req, res, 'History', editor.revisionsPage({ post, head, revisions: await posts.revisions(post, { limit: 200 }), diff, from, to, csrf: csrf(req) }));
    }));

    router.get('/posts/:id/preview', wrap(async (req, res) => {
        const found = await postFor(req);
        if (!found) return notFound(req, res);
        const n = parseInt(req.query.revision, 10);
        const rev = Number.isInteger(n) ? await posts.revision(found.post, n) : await posts.head(found.post);
        if (!rev) return notFound(req, res);
        return publicRoutes.renderPost(req, res, { blog: found.blog, post: found.post, rev, preview: true });
    }));

    return router;
}

module.exports = { createEditorRoutes, formInput };
