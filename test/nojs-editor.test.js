'use strict';
/**
 * The whole write → publish → comment journey with plain HTML forms (what a browser without
 * JavaScript does), Network SSO cookies and form tokens; comments are Community threads that are
 * referenced, never copied.
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

const LONG = Array.from({ length: 100 }, (_, i) => `w${i}`).join(' ');
const idFrom = (location) => (location.match(/\/write\/posts\/(pst_[0-9A-Z]+)/) || [])[1];
const cookieHeader = (response) => response.headers.getSetCookie().map((cookie) => cookie.split(';')[0]).join('; ');

function signInLink(html) {
    const actions = html.match(/<p class="ovk-gone-ways">([\s\S]*?)<\/p>/)?.[1];
    assert.match(actions || '', /Sign in with OpenVibe/);
    return actions.match(/<a\b[^>]*\bhref="([^"]+)"/)?.[1];
}

(async () => {
    const t = await boot();
    const eve = t.network.addUser('eve', { display_name: 'Eve' });
    const csrf = t.csrf(eve);
    let postId;

    await check('the editor answers a signed-out browser here, noindex, and links to Network sign-in', async () => {
        const r = await t.get('/write');
        assert.strictEqual(r.status, 401);
        assert.match(r.headers.get('x-robots-tag'), /noindex/);
        assert.match(r.text, /<meta name="robots" content="noindex, nofollow">/);
        assert.strictEqual(signInLink(r.text), '/auth/login?next=%2Fwrite', 'the in-body link returns to the editor');
        const nested = await t.get('/write/@eve/new');
        assert.strictEqual(nested.status, 401);
        assert.strictEqual(signInLink(nested.text), '/auth/login?next=%2Fwrite%2F%40eve%2Fnew');
        const feed = await t.get('/write/@eve?tab=feed');
        assert.strictEqual(signInLink(feed.text), '/auth/login?next=%2Fwrite%2F%40eve%3Ftab%3Dfeed');
        // The rule (SEO-7): a gated page never names another origin as its canonical, so a crawler that
        // reads this page is not told the Network login page is the page it asked for.
        const canon = (/<link rel="canonical" href="([^"]+)"/.exec(r.text) || [])[1];
        assert.ok(!canon || new URL(canon).origin === 'https://openvibe.blog', `canonical ${canon}`);
        const login = await t.get(signInLink(r.text));
        assert.strictEqual(login.status, 302);
        assert.match(login.headers.get('location'), /\/oauth\/authorize\?.*client_id=blog/);
    });

    await check('a public page still keeps its own canonical', async () => {
        const r = await t.get('/');
        assert.strictEqual(r.status, 200);
        assert.match(r.text, /<link rel="canonical" href="https:\/\/openvibe\.blog\/"/);
        assert.doesNotMatch(r.text, /<meta name="robots" content="noindex/);
    });

    await check('first use: the start form creates the member blog', async () => {
        const home = await t.get('/write', { as: eve });
        assert.strictEqual(home.status, 200);
        assert.match(home.text, /<form method="post" action="\/write\/start">/);
        assert.strictEqual(home.headers.get('cache-control'), 'private, no-store');
        assert.match(home.headers.get('x-robots-tag'), /noindex/);
        const r = await t.get('/write/start', { as: eve, form: { _csrf: csrf, handle: 'eve', title: 'Eve’s notes' } });
        assert.strictEqual(r.status, 303);
        assert.strictEqual(r.headers.get('location').split('?')[0], '/write/@eve');
    });

    await check('a form without the token is refused', async () => {
        const r = await t.get('/write/@eve/new', { as: eve, form: { title: 'No token', body: 'x' } });
        assert.strictEqual(r.status, 403);
        assert.strictEqual((await t.ctx.store.db.prepare('SELECT COUNT(*) AS n FROM blog_posts').get()).n, 0);
    });

    await check('new draft, edit and publish with forms', async () => {
        const form = await t.get('/write/@eve/new', { as: eve });
        assert.match(form.text, /<textarea id="body" name="body"/);
        assert.ok(form.text.indexOf('href="/css/publishing-blocks.css?v=') < form.text.indexOf('href="/css/blocks.css?v='), 'the editor loads shared block styles before its own');
        let r = await t.get('/write/@eve/new', { as: eve, form: { _csrf: csrf, title: 'Notes without script', body: `# Heading\n\nPlain *text*. ${LONG}`, tags: 'nojs', series: 'Field notes', seriesPosition: '1', visibility: 'public', allowComments: '1' } });
        assert.strictEqual(r.status, 303, r.text);
        postId = idFrom(r.headers.get('location'));
        assert.ok(postId);
        const edit = await t.get(`/write/posts/${postId}`, { as: eve });
        assert.match(edit.text, /name="expectedRevision" value="1"/);
        assert.match(edit.text, /Search engines can list it|Hidden from search engines \(/, 'the editor says in plain words what search engines may do (12-10 redesign)');
        r = await t.get(`/write/posts/${postId}`, { as: eve, form: { _csrf: csrf, expectedRevision: '1', title: 'Notes without script', body: `# Heading\n\nPlain *text*, edited. ${LONG}`, tags: 'nojs', series: 'Field notes', seriesPosition: '1', visibility: 'public', allowComments: '1' } });
        assert.strictEqual(r.status, 303, r.text);
        assert.match(decodeURIComponent(r.headers.get('location')), /revision 2/);
        r = await t.get(`/write/posts/${postId}/publish`, { as: eve, form: { _csrf: csrf, revision: '2' } });
        assert.strictEqual(r.status, 303);
        const page = await t.get('/@eve/notes-without-script');
        assert.strictEqual(page.status, 200);
        assert.match(page.text, /Plain <em>text<\/em>, edited\./);
        assert.match(page.text, /Part 1 of 1 in the series <a href="\/@eve\/series\/field-notes">Field notes<\/a>/);
        assert.match(page.text, /class="read-time"[^>]*>≈ \d+ min read</, 'the post states a read time');
        assert.match((await t.get('/@eve/series/field-notes')).text, /Notes without script/);
    });

    await check('a stale form (someone saved first) is a clear refusal, not a lost edit', async () => {
        const r = await t.get(`/write/posts/${postId}`, { as: eve, form: { _csrf: csrf, expectedRevision: '1', title: 'Stale', body: 'stale' } });
        assert.strictEqual(r.status, 412);
        assert.match(r.text, /Someone saved revision 2/);
        assert.strictEqual((await t.ctx.store.revisions.head(postId)).fields.title, 'Notes without script');
    });

    await check('history, diff and preview are plain pages', async () => {
        const h = await t.get(`/write/posts/${postId}/revisions?from=1&to=2`, { as: eve });
        assert.match(h.text, /<ins>/);
        const p = await t.get(`/write/posts/${postId}/preview`, { as: eve });
        assert.strictEqual(p.status, 200);
        assert.strictEqual(p.headers.get('cache-control'), 'private, no-store');
        assert.match(p.text, /<meta name="robots" content="noindex, nofollow">/);
    });

    await check('quiet sign-in fallback restores the selected editor view on return', async () => {
        const revision = `/write/posts/${postId}`;
        const draft = await t.get('/write/@eve/new', { as: eve, form: { _csrf: csrf, title: 'Another draft', body: LONG } });
        assert.strictEqual(draft.status, 303, draft.text);
        const views = [
            ['/write', '/write', /All your blogs|Your blogs|Eve’s notes/],
            ['/write/@eve/new', '/write/@eve/new', /<h1>New post<\/h1>/],
            ['/write/@eve/settings?saved=notice', '/write/@eve/settings', /<h1[^>]*>[^<]*[Ss]ettings/],
            ['/write/@eve?tab=feed', '/write/@eve?tab=feed', /aria-label="Feed it"/],
            ['/write/@eve?tab=posts&show=draft', '/write/@eve?tab=posts&show=draft', /aria-current="true">Drafts/],
            [`${revision}/revisions?from=1&to=2`, `${revision}/revisions?from=1&to=2`, /<ins>/],
            [`${revision}/preview?revision=1`, `${revision}/preview?revision=1`, /Plain <em>text<\/em>\./],
        ];
        for (const [path, destination, selected] of views) {
            const guest = await t.get(path);
            assert.strictEqual(guest.status, 401, path);
            const quiet = await t.get(signInLink(guest.text));
            assert.strictEqual(quiet.status, 302, path);
            const quietAuth = new URL(quiet.headers.get('location'));
            assert.strictEqual(quietAuth.searchParams.get('prompt'), 'none', path);
            const retry = await t.get('/auth/callback?' + new URLSearchParams({ error: 'login_required', state: quietAuth.searchParams.get('state') }), {
                headers: { cookie: cookieHeader(quiet) },
            });
            assert.strictEqual(retry.status, 302, path);
            const retryPath = new URL(retry.headers.get('location'), t.base);
            assert.strictEqual(retryPath.pathname, '/auth/login', path);
            assert.strictEqual(retryPath.searchParams.get('next'), destination, path);
            assert.strictEqual(retryPath.searchParams.get('ask'), '1', path);
            const interactive = await t.get(retryPath.pathname + retryPath.search);
            assert.strictEqual(interactive.status, 302, path);
            const auth = new URL(interactive.headers.get('location'));
            assert.notStrictEqual(auth.searchParams.get('prompt'), 'none', path);
            const callback = await t.get('/auth/callback?' + new URLSearchParams({ code: t.network.authorizeUser(eve, auth), state: auth.searchParams.get('state') }), {
                headers: { cookie: cookieHeader(interactive) },
            });
            assert.strictEqual(callback.status, 302, path);
            assert.strictEqual(callback.headers.get('location'), destination, path);
            const returned = await t.get(destination, { headers: { cookie: cookieHeader(callback) } });
            assert.strictEqual(returned.status, 200, path);
            assert.match(returned.text, selected, path);
        }
    });

    // A form sent after the session ended (12-22): the 401 page's sign-in link, and following it through.
    const origin = 'https://openvibe.blog';
    const signedOut = async (action, referer, form = { _csrf: csrf, revision: '2' }) => {
        const r = await t.get(action, { form, headers: referer ? { referer } : {} });
        assert.strictEqual(r.status, 401, action);
        assert.match(r.text, /Your session ended, so this was not saved/);
        assert.doesNotMatch(r.text, /Another draft|Plain <em>text/, 'no editor content before sign-in');
        const actions = r.text.match(/<p class="ovk-gone-ways">([\s\S]*?)<\/p>/)?.[1] || '';
        const href = (actions.match(/href="(\/auth\/login\?next=[^"]+)"/) || [])[1];
        assert.ok(href, `a sign-in link on ${action}`);
        return new URL(href.replace(/&amp;/g, '&'), t.base).searchParams.get('next');
    };
    const signInTo = async (next) => {
        const quiet = await t.get(`/auth/login?next=${encodeURIComponent(next)}`);
        const quietAuth = new URL(quiet.headers.get('location'));
        const retry = await t.get('/auth/callback?' + new URLSearchParams({ error: 'login_required', state: quietAuth.searchParams.get('state') }), { headers: { cookie: cookieHeader(quiet) } });
        const retryPath = new URL(retry.headers.get('location'), t.base);
        const interactive = await t.get(retryPath.pathname + retryPath.search);
        const auth = new URL(interactive.headers.get('location'));
        const callback = await t.get('/auth/callback?' + new URLSearchParams({ code: t.network.authorizeUser(eve, auth), state: auth.searchParams.get('state') }), { headers: { cookie: cookieHeader(interactive) } });
        assert.strictEqual(callback.status, 302, next);
        assert.strictEqual(callback.headers.get('location'), next);
        const returned = await t.get(next, { headers: { cookie: cookieHeader(callback) } });
        assert.strictEqual(returned.status, 200, next);
        return returned.text;
    };

    await check('a form sent after the session ended returns to the page the form was on, never elsewhere', async () => {
        const post = `/write/posts/${postId}`;
        // The Referer names the editor page (and its view) the form was on.
        assert.strictEqual(await signedOut(`${post}/publish`, `${origin}${post}`), post);
        assert.strictEqual(await signedOut(`${post}/revert`, `${origin}${post}/revisions?from=1&to=2&x=1`), `${post}/revisions?from=1&to=2`);
        assert.strictEqual(await signedOut('/write/@eve/sharing', `${origin}/write/@eve?tab=settings&next=//evil.example`), '/write/@eve?tab=settings');
        assert.strictEqual(await signedOut(`${post}/cover`, `${origin}/write/@eve?tab=covers`), '/write/@eve?tab=covers');
        // No Referer, another origin, or a page outside the editor: the page that hosts the form.
        assert.strictEqual(await signedOut(`${post}/publish`), post);
        assert.strictEqual(await signedOut('/write/@eve/members/remove'), '/write/@eve/settings');
        assert.strictEqual(await signedOut('/write/@eve/new', 'https://evil.example/write/keys'), '/write/@eve/new');
        assert.strictEqual(await signedOut('/write/@eve/ai-draft'), '/write/@eve/new', 'Draft with AI sits on the new-post page');
        assert.strictEqual(await signedOut('/write/@eve/devblog', `${origin}/write/@eve`), '/write/@eve/new');
        assert.strictEqual(await signedOut('/write/start', `${origin}/writer/x`), '/write');
        // A Referer naming another editor page than the form's is not where the form was.
        assert.strictEqual(await signedOut(`${post}/publish`, `${origin}/write/keys`), post);

        // Sign-in follows through to that page, signed in.
        const returned = await signInTo(await signedOut(`${post}/publish`, `${origin}${post}`));
        assert.match(returned, /name="expectedRevision" value="2"/, 'the same post, nothing changed by the refused form');
    });

    await check('expired-restore-without-referrer: a History form returns to History, not the post editor', async () => {
        const post = `/write/posts/${postId}`;
        const history = `${post}/revisions`;
        const restore = { _csrf: csrf, toRevision: '1', expectedRevision: '2' };
        assert.strictEqual(await signedOut(`${post}/revert`, null, restore), history, 'no Referer');
        assert.strictEqual(await signedOut(`${post}/revert`, `${origin}${history}`, restore), history, 'a Referer without the pair');
        assert.strictEqual(await signedOut(`${post}/revert`, `${origin}${post}`, restore), history, 'a Referer that is not the History page');
        const returned = await signInTo(history);
        assert.match(returned, /<h1>History of /);
        assert.match(returned, new RegExp(`action="${post}/revert"`), 'the Restore form is on the page');
        assert.doesNotMatch(returned, /Revision 3/, 'the refused restore made no revision');
    });

    await check('expired-notes-return-to-feed-tab: a Notes form returns to the Feed it tab', async () => {
        const feed = '/write/@eve?tab=feed';
        const note = { _csrf: csrf, notes: 'A refused note', then: 'keep' };
        assert.strictEqual(await signedOut('/write/@eve/notes', null, note), feed, 'no Referer');
        assert.strictEqual(await signedOut('/write/@eve/notes', `${origin}/write/@eve`, note), feed, 'a Referer without its query');
        assert.strictEqual(await signedOut('/write/@eve/notes', `${origin}/@eve/notes-without-script`, note), feed, 'a public page');
        assert.strictEqual(await signedOut('/write/@eve/notes/draft'), feed);
        assert.strictEqual(await signedOut('/write/@eve/notes/nte_1/remove', `${origin}${feed}`), feed);
        assert.strictEqual(await signedOut('/write/@eve/notes', `${origin}/write/@eve?tab=feed&tab=posts`, note), feed, 'a repeated tab');
        const returned = await signInTo(feed);
        assert.match(returned, /href="\/write\/@eve\?tab=feed" aria-current="page"/, 'Feed it is the open tab');
        assert.match(returned, /action="\/write\/@eve\/notes"/, 'the Notes form is on the page');
        assert.doesNotMatch(returned, /A refused note/, 'nothing was kept');
    });

    await check('expired-settings-return-to-settings-tab: a Studio Settings form returns to the Settings tab', async () => {
        const settings = '/write/@eve?tab=settings';
        const audience = { _csrf: csrf, audience: 'private' };
        assert.strictEqual(await signedOut('/write/@eve/sharing', null, audience), settings, 'no Referer');
        assert.strictEqual(await signedOut('/write/@eve/sharing', `${origin}/write/@eve`, audience), settings, 'a Referer without its query');
        assert.strictEqual(await signedOut('/write/@eve/sharing', `${origin}/write/@eve?tab=posts`, audience), settings, 'another tab');
        // A repeated tab is no tab on the Studio (it shows Posts, without this form): the check reads the
        // query as the Studio does, and the link never keeps a tab other than the one it checked.
        assert.strictEqual(await signedOut('/write/@eve/sharing', `${origin}/write/@eve?tab=settings&tab=posts`, audience), settings, 'a repeated tab, settings first');
        assert.strictEqual(await signedOut('/write/@eve/sharing', `${origin}/write/@eve?tab=posts&tab=settings`, audience), settings, 'a repeated tab, settings last');
        const returned = await signInTo(settings);
        assert.match(returned, /href="\/write\/@eve\?tab=settings" aria-current="page"/, 'Settings is the open tab');
        assert.match(returned, /action="\/write\/@eve\/sharing"/, 'the Sharing form is on the page');
        assert.match(returned, /name="audience" value="public" checked/, 'the refused form changed nothing');
    });

    await check('the post page shows the Community thread and takes a comment by form', async () => {
        const page = await t.get('/@eve/notes-without-script', { as: eve });
        assert.match(page.text, /No comments yet\./);
        assert.match(page.text, /<form method="post" action="\/@eve\/notes-without-script\/comments"/);
        const r = await t.get('/@eve/notes-without-script/comments', { as: eve, form: { _csrf: csrf, message: 'First!' } });
        assert.strictEqual(r.status, 303, r.text);
        const again = await t.get('/@eve/notes-without-script');
        assert.match(again.text, /First!/);
        const thread = [...t.community.threads.values()][0];
        assert.deepStrictEqual(thread.ref, { service: 'blog', type: 'post', id: postId, label: 'Notes without script' });
        const posted = t.community.calls.find((c) => c.method === 'POST' && /\/comments$/.test(c.url));
        assert.strictEqual(posted.subject, eve.subject, 'commented as the member (X-OV-Subject)');
        const cols = (await t.ctx.store.db.prepare("SELECT column_name AS name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'blog_post_discussion_refs'").all()).map((c) => c.name);
        assert.deepStrictEqual(cols.sort(), ['entity_id', 'ref', 'resolved_at', 'thread_id'], 'only the reference is stored');
    });

    await check('one\'s own comment: Edit and Delete for its author only, as them, refused for anyone else (12-08 walk)', async () => {
        const mine = await t.get('/@eve/notes-without-script', { as: eve });
        const id = [...t.community.threads.values()][0].comments[0].id;
        assert.match(mine.text, new RegExp(`action="/@eve/notes-without-script/comments/${id}/edit"`), 'the author can edit');
        assert.match(mine.text, new RegExp(`action="/@eve/notes-without-script/comments/${id}/delete"`), 'and delete');
        assert.doesNotMatch((await t.get('/@eve/notes-without-script')).text, /Edit or delete/, 'a guest sees no controls');
        const mallory = t.network.addUser('mallory-comments');
        await t.get('/write', { as: mallory });
        assert.doesNotMatch((await t.get('/@eve/notes-without-script', { as: mallory })).text, /Edit or delete/, 'nor someone else');
        let r = await t.get(`/@eve/notes-without-script/comments/${id}/edit`, { as: eve, form: { _csrf: csrf, message: 'First, fixed.' } });
        assert.strictEqual(r.status, 303, r.text);
        assert.match((await t.get('/@eve/notes-without-script')).text, /First, fixed\./);
        const edit = t.community.calls.filter((c) => c.method === 'PATCH').pop();
        assert.strictEqual(edit.subject, eve.subject, 'edited as the author (X-OV-Subject)');
        r = await t.get(`/@eve/notes-without-script/comments/${id}/delete`, { as: mallory, form: { _csrf: t.csrf(mallory) } });
        assert.strictEqual(r.status, 403, 'someone else cannot delete it');
        assert.match(r.text, /Only the person who wrote a comment can change it/);
        r = await t.get(`/@eve/notes-without-script/comments/${id}/delete`, { as: eve, form: { _csrf: csrf } });
        assert.strictEqual(r.status, 303, r.text);
        assert.match((await t.get('/@eve/notes-without-script')).text, /This comment was deleted\./);
        r = await t.get(`/@eve/notes-without-script/comments/${id}/delete`, { as: eve, form: { _csrf: 'stale' } });
        assert.strictEqual(r.status, 403, 'a stale form token is refused');
    });

    await check('Community down: the page still serves and says comments are unavailable', async () => {
        t.community.setDown(true);
        const page = await t.get('/@eve/notes-without-script');
        assert.strictEqual(page.status, 200);
        assert.match(page.text, /Comments could not be loaded/);
        t.community.setDown(false);
    });

    await check('a post that stops being public: its thread is hidden, no thread for non-public posts', async () => {
        await t.get(`/write/posts/${postId}`, { as: eve, form: { _csrf: csrf, visibility: 'private' } });
        await new Promise((r) => setTimeout(r, 100));
        assert.strictEqual([...t.community.threads.values()][0].visibility, 'hidden');
        const page = await t.get('/@eve/notes-without-script', { as: eve });
        assert.match(page.text, /Comments are available on public posts only\./);
    });

    await check('delete needs the confirmation box, then answers 410', async () => {
        let r = await t.get(`/write/posts/${postId}/delete`, { as: eve, form: { _csrf: csrf } });
        assert.strictEqual(r.status, 422);
        r = await t.get(`/write/posts/${postId}/delete`, { as: eve, form: { _csrf: csrf, confirm: '1' } });
        assert.strictEqual(r.status, 303);
        assert.strictEqual((await t.get('/@eve/notes-without-script')).status, 410);
    });

    await check('settings: theme preset, feed switches and members', async () => {
        const mallory = t.network.addUser('mallory');
        await t.get('/write', { as: mallory });   // signs in once: now known by username
        let r = await t.get('/write/@eve/settings', { as: eve, form: { _csrf: csrf, title: 'Eve’s notes', description: 'Field notes', language: 'en', theme: 'paper', rss: '1', atom: '1', itemCount: '10', fullContent: '1' } });
        assert.strictEqual(r.status, 303, r.text);
        const blog = await t.ctx.blogs.byHandle('eve');
        assert.strictEqual(blog.theme, 'paper');
        assert.strictEqual((await t.ctx.blogs.feedSettings(blog)).json, 0);
        assert.strictEqual((await t.get('/@eve/feed.json')).status, 404);
        assert.match((await t.get('/@eve')).text, /data-blog-theme="paper"/);
        r = await t.get('/write/@eve/members', { as: eve, form: { _csrf: csrf, member: 'mallory', role: 'author' } });
        assert.strictEqual(r.status, 303, r.text);
        assert.strictEqual((await t.ctx.blogs.membership(blog, mallory.subject)).role, 'author');
        const bad = await t.get('/write/@eve/settings', { as: eve, form: { _csrf: csrf, title: 'x', theme: 'my-own-css-engine' } });
        assert.strictEqual(bad.status, 422);
        const notOwner = await t.get('/write/@eve/settings', { as: mallory });
        assert.strictEqual(notOwner.status, 404);
    });

    await t.close();
    done();
})();
