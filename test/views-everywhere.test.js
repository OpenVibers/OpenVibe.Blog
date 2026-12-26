'use strict';
/**
 * Views on every post (12-25, the owner: "add the views feature to everything else, like pastes and posts"). Every
 * card of a published public post (the home's banner, art cards and members' cards, a blog's index, the devblog, a
 * tag page, a writer's page) carries data-ov-view="blog:post:<id>" with a <span data-ov-view-count> inside it; the
 * post's own page (both layouts) names the post in data-ov-open and a count place of its own, and loads the shared
 * views client and post-views.js. An unlisted, members-only or private post, and a preview, carry neither, on any page.
 * A suspended blog's post, which staff can still open, carries neither. post-views.js opens each article once, and once
 * it has opened one every move from the page is a full load, so the post left behind stops counting reading time.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { boot, check, done } = require('./helpers/boot');

const LONG = 'The quick brown fox jumps over the lazy dog while the network ships. '.repeat(8);

/** Each element that carries data-ov-view, from its opening tag to its own closing tag. */
function cards(html) {
    const out = [];
    const re = /<(li|section|article)\b[^>]*\sdata-ov-view="([^"]*)"[^>]*>/g;
    let m;
    while ((m = re.exec(html))) {
        const tag = m[1];
        const open = new RegExp(`<${tag}\\b|</${tag}>`, 'g');
        open.lastIndex = m.index + m[0].length;
        let depth = 1;
        let end = html.length;
        let n;
        while ((n = open.exec(html))) {
            depth += n[0].startsWith('</') ? -1 : 1;
            if (!depth) { end = n.index; break; }
        }
        out.push({ key: m[2], tag: m[0], inner: html.slice(m.index + m[0].length, end) });
    }
    return out;
}
const keys = (html) => cards(html).map((c) => c.key);

(async () => {
    const t = await boot();
    const alice = t.network.addUser('alice', { display_name: 'Alice' });
    const publish = async (as, handle, input) => {
        const r = await t.get(`/api/v1/blogs/${handle}/posts`, { as, json: { body: `${input.title} body.\n\n${LONG}`, ...input } });
        assert.strictEqual(r.status, 201, r.text);
        const p = await t.get(`/api/v1/posts/${r.json().post.id}/publish`, { as, json: {} });
        assert.strictEqual(p.status, 200, p.text);
        t.clock.advance(60_000);
        return r.json().post;
    };
    const P = {};

    await check('setup: official posts, a member blog with public, unlisted, members-only and private posts', async () => {
        P.o1 = await publish(t.official, 'openvibe', { title: 'Patch notes: Voice channels', tags: 'live' });
        P.o2 = await publish(t.official, 'openvibe', { title: 'Patch notes: The Rundown', tags: 'live', categories: 'Devblog' });
        P.o2b = await publish(t.official, 'openvibe', { title: 'Printed and polished', tags: 'live', categories: 'Devblog' });
        P.o3 = await publish(t.official, 'openvibe', { title: 'A letter from the team', tags: 'live' });
        P.o4 = await publish(t.official, 'openvibe', { title: 'The newest word', tags: 'live' });
        assert.strictEqual((await t.get('/api/v1/blogs', { as: alice, json: {} })).status, 201);
        P.pub = await publish(alice, 'alice', { title: 'My first stream', tags: 'live' });
        P.unl = await publish(alice, 'alice', { title: 'Unlisted notes', tags: 'live', visibility: 'unlisted' });
        P.mem = await publish(alice, 'alice', { title: 'Members notes', tags: 'live', visibility: 'members', entitlement_key: 'vip:alice' });
        P.prv = await publish(alice, 'alice', { title: 'Private notes', tags: 'live', visibility: 'private' });
    });
    const publicIds = () => [P.o1, P.o2, P.o2b, P.o3, P.o4, P.pub].map((p) => `blog:post:${p.id}`);
    const hiddenIds = () => [P.unl, P.mem, P.prv].map((p) => p.id);
    const assertCards = (html, want, what) => {
        const found = cards(html);
        for (const key of want) assert.ok(found.some((c) => c.key === key), `${what}: a card for ${key}`);
        for (const c of found) {
            assert.match(c.key, /^blog:post:[A-Za-z0-9_-]+$/, `${what}: ${c.key}`);
            assert.ok(publicIds().includes(c.key), `${what}: ${c.key} is a public post`);
            assert.match(c.inner, /<span class="bl-views" data-ov-view-count><\/span>/, `${what}: ${c.key} has its count place`);
            assert.strictEqual((c.inner.match(/data-ov-view-count/g) || []).length, 1, `${what}: one count place in ${c.key}`);
            assert.ok(!/data-ov-view="/.test(c.inner), `${what}: no card inside a card`);
        }
        for (const id of hiddenIds()) assert.ok(!html.includes(`blog:post:${id}`), `${what}: a hidden post is never named`);
        return found;
    };

    await check('the home: the banner, the art cards and members\' cards each carry the ref and the count place', async () => {
        const r = await t.get('/');
        assert.strictEqual(r.status, 200);
        const found = assertCards(r.text, publicIds(), 'home');
        const banner = found.find((c) => c.key === `blog:post:${P.o4.id}`);
        assert.match(banner.tag, /^<section class="ovdb ovdb-hero[^"]*" style="[^"]*" data-ov-view=/, 'the banner keeps its class and style');
        assert.match(banner.inner, /<p class="ovdb-hero-go"><a class="ovdb-btn" [^>]*>Read more<\/a><span class="ovdb-date bl-views-chip"><span class="bl-views" data-ov-view-count><\/span><\/span><\/p>/, 'the banner\'s count, in the date\'s chip look, beside Read more (no line more on a phone)');
        const card = found.find((c) => c.key === `blog:post:${P.o1.id}`);
        assert.match(card.tag, /^<li class="ovdb-card" style="[^"]*" data-ov-view=/);
        assert.match(card.inner, /<p class="ovdb-card-meta"><time class="ovdb-date"[^>]*>[^<]*<\/time><span class="ovdb-date bl-views-chip"><span class="bl-views" data-ov-view-count><\/span><\/span>/, 'the card\'s count follows its date, in its chip');
        const member = found.find((c) => c.key === `blog:post:${P.pub.id}`);
        assert.match(member.tag, /^<li class="bh-card" data-ov-view="blog:post:[^"]+" data-ov-view-creator="usr_[0-9A-Z]{26}">$/, 'a member\'s card names its writer for the real numbers');
        assert.match(member.inner, /<p class="meta"><time[\s\S]*?<\/time> · <span[^>]*>Alice<\/span><span class="bl-views" data-ov-view-count><\/span><\/p>/, 'after the time and the author');
    });

    await check('a blog\'s index, the devblog, tag pages and a writer\'s pages: every card carries it, a hidden post none', async () => {
        for (const [url, want] of [
            ['/@alice', [P.pub]], ['/devblog', [P.o2, P.o2b]],
            ['/tags/live', [P.o1, P.pub]], ['/@alice/tags/live', [P.pub]], ['/@alice/authors/alice', [P.pub]], ['/authors/alice', [P.pub]],
        ]) {
            const r = await t.get(url);
            assert.strictEqual(r.status, 200, `${url}: ${r.status}`);
            assertCards(r.text, want.map((p) => `blog:post:${p.id}`), url);
        }
        // The writer sees their own unlisted, members-only and private posts in their lists: still never counted.
        for (const url of ['/@alice', '/@alice/authors/alice']) {
            const r = await t.get(url, { as: alice });
            assert.strictEqual(r.status, 200);
            assertCards(r.text, [`blog:post:${P.pub.id}`], `${url} as its writer`);
        }
    });

    const postPath = (p, handle) => `/@${handle}/${p.slug}`;
    await check('a public post\'s own page, both layouts: data-ov-open, its own count place, the views scripts; no impression', async () => {
        for (const [p, handle, layout] of [[P.o1, 'openvibe', 'post post-devblog'], [P.pub, 'alice', 'post']]) {
            const r = await t.get(postPath(p, handle));
            assert.strictEqual(r.status, 200, r.text.slice(0, 200));
            const key = `blog:post:${p.id}`;
            assert.match(r.text, new RegExp(`<article class="${layout}" data-post-id="${p.id}" data-revision="\\d+" data-ov-open="${key}"( data-ov-view-creator="usr_[0-9A-Z]{26}")?>`));
            assert.strictEqual((r.text.match(new RegExp(`<span class="bl-views" data-ov-view-count="${key}"></span>`, 'g')) || []).length, 1, 'one count place');
            const line = layout === 'post'
                ? /<p class="byline">By <a [^>]*>Alice<\/a> · [\s\S]*?min read<\/span><span class="bl-views" data-ov-view-count="[^"]+"><\/span><\/p>/
                : /<p class="ovdb-hero-meta"><time class="ov-ts"[\s\S]*?<\/time><span class="bl-views" data-ov-view-count="[^"]+"><\/span>/;
            assert.match(r.text, line, `${layout}: the count stands with the date and the author`);
            assert.match(r.text, /<script src="\/shared\/ov-views\.js\?v=[^"]+" defer><\/script><script src="\/js\/post-views\.js\?v=[0-9a-f]{10}" defer><\/script>/, 'the shared client before post-views.js');
            assert.ok(!cards(r.text).some((c) => c.key === key), 'the page itself is an open, not an impression');
        }
        const js = await t.get('/js/post-views.js');
        assert.strictEqual(js.status, 200);
        const shared = await t.get('/shared/ov-views.js');
        assert.strictEqual(shared.status, 200, 'the pinned openvibe-shared serves ov-views.js');
    });

    await check('unlisted, members-only and private pages, and a preview of a public post: no ref, no count, no scripts', async () => {
        const pagesOf = [
            ['unlisted', postPath(P.unl, 'alice'), {}], ['unlisted, its writer', postPath(P.unl, 'alice'), { as: alice }],
            ['members, its writer', postPath(P.mem, 'alice'), { as: alice }], ['members, a guest', postPath(P.mem, 'alice'), {}],
            ['private, its writer', postPath(P.prv, 'alice'), { as: alice }],
            ['preview', `/write/posts/${P.pub.id}/preview`, { as: alice }],
        ];
        for (const [what, url, o] of pagesOf) {
            const r = await t.get(url, o);
            assert.ok([200, 403].includes(r.status), `${what}: ${r.status}`);
            assert.ok(!/data-ov-open|data-ov-view|post-views\.js|ov-views\.js/.test(r.text), `${what}: says and sends nothing`);
        }
        const pv = await t.get(`/write/posts/${P.pub.id}/preview`, { as: alice });
        assert.match(pv.text, /My first stream/, 'the preview did render the post');
    });

    await check('a suspended blog\'s post that staff can still open: no ref, no count, no scripts, so their visit is never sent', async () => {
        const bob = t.network.addUser('bob', { display_name: 'Bob' });
        const staff = t.network.addUser('boss', { role: 'admin' });
        assert.strictEqual((await t.get('/api/v1/blogs', { as: bob, json: {} })).status, 201);
        const post = await publish(bob, 'bob', { title: 'Before the suspension', tags: 'live' });
        const url = postPath(post, 'bob');
        assert.match((await t.get(url, { as: staff })).text, new RegExp(`data-ov-open="blog:post:${post.id}"`), 'an active blog\'s post counts');
        const blog = await t.ctx.blogs.byHandle('bob');
        await t.ctx.store.db.prepare("UPDATE blogs SET status = 'suspended' WHERE id = ?").run(blog.id);
        assert.strictEqual((await t.get(url)).status, 404, 'a reader is told nothing is there');
        const r = await t.get(url, { as: staff });
        assert.strictEqual(r.status, 200, 'staff still open it (access.canReadPost)');
        assert.match(r.text, /Before the suspension/);
        assert.ok(!/data-ov-open|data-ov-view|post-views\.js|ov-views\.js/.test(r.text), 'staff\'s visit to a suspended blog says and sends nothing');
    });

    // The browser side runs the pinned openvibe-shared/ov-views.js (as /shared serves it) and post-views.js together on a
    // simulated clock and page: what reaches Media is what the review measured, not what a stub records.
    const sharedSrc = (await t.get('/shared/ov-views.js')).text;
    const ownSrc = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'post-views.js'), 'utf8');
    const browser = () => {
        let now = Date.parse('2026-12-26T12:00:00Z');
        let seq = 0;
        const timers = new Map();
        const sent = [];
        const clock = {
            advance(ms) {
                const end = now + ms;
                for (;;) {
                    let due = null;
                    for (const [id, tm] of timers) if (tm.at <= end && (!due || tm.at < due[1].at)) due = [id, tm];
                    if (!due) break;
                    timers.delete(due[0]);
                    now = due[1].at;
                    due[1].fn();
                }
                now = end;
            },
        };
        /** One loaded page: its document, its window, its boost controller (openvibe-shared/boost.js's swap and stop). */
        const page = (articles, { boost = 'before' } = {}) => {
            const pg = { dead: false, stopped: false, navigations: [], shown: articles };
            const on = (bag) => ({
                addEventListener(type, fn, o) { (bag[type] = bag[type] || []).push({ fn, once: Boolean(o && o.once) }); },
                removeEventListener(type, fn) { bag[type] = (bag[type] || []).filter((l) => l.fn !== fn); },
                fire(type, ev = { type }) { for (const l of [...(bag[type] || [])]) { if (l.once) this.removeEventListener(type, l.fn); l.fn(ev); } },
            });
            const document = Object.assign(on({}), {
                hidden: false, readyState: 'interactive', currentScript: null, body: null,
                querySelectorAll: (sel) => (sel === 'article[data-ov-open]' ? pg.shown : []),
            });
            const leave = (how, href) => {
                if (pg.dead) return;
                pg.navigations.push(how === 'assign' ? href : how);
                win.fire('pagehide', { type: 'pagehide', persisted: false });
                pg.dead = true;
                for (const [id, tm] of timers) if (tm.page === pg) timers.delete(id);   // the document is gone, its timers with it
            };
            const win = Object.assign(on({}), {
                document, navigator: {}, console,
                location: { hostname: 'openvibe.blog', href: 'https://openvibe.blog/', assign: (href) => leave('assign', href), reload: () => leave('reload') },
                sessionStorage: { getItem: () => null, setItem() {} },
                fetch: (url, init) => { if (!pg.dead) for (const e of JSON.parse(init.body).events) sent.push({ id: e.ref.id, how: e.how, seconds: e.seconds, at: now }); },
                setTimeout: (fn, ms) => { const id = ++seq; timers.set(id, { at: now + Math.max(0, Number(ms) || 0), fn, page: pg }); return id; },
                clearTimeout: (id) => { timers.delete(id); },
                Date: class extends Date { static now() { return now; } },
            });
            win.window = win;
            const controller = {
                stop() { pg.stopped = true; },
                go(href, next) {   // a click on a same-site link: a stopped controller loads the page, else it swaps <main>
                    if (pg.stopped) return win.location.assign(href);
                    pg.shown = next;
                    document.fire('ov:boost:load', { type: 'ov:boost:load', detail: { url: href } });
                },
            };
            const ctx = vm.createContext(win);
            const setBoost = () => { win.OVBoost = { controller }; };
            if (boost === 'before') setBoost();
            vm.runInContext(sharedSrc, ctx);
            vm.runInContext(ownSrc, ctx);
            if (boost === 'after') { setBoost(); document.fire('DOMContentLoaded'); }
            Object.assign(pg, { win, document, controller, ctx });
            return pg;
        };
        const of = (id) => sent.filter((e) => e.id === id).map((e) => `${e.how}:${e.seconds}`);
        return { clock, page, sent, of };
    };
    const art = (open, creator = null) => ({ getAttribute: (n) => (n === 'data-ov-open' ? open : n === 'data-ov-view-creator' ? creator : null) });

    await check('post-views.js: from post A to post B after a second, A sends 0 s and its 1 s at the move, never 5 s or 60 s; B its own', async () => {
        for (const boost of ['before', 'after']) {
            const b = browser();
            const A = b.page([art('blog:post:pst_A', 'usr_01JQ8Z6K6M0V8Y2Q3R4S5T6V7W')], { boost });
            assert.strictEqual(A.stopped, true, `${boost}: a counted post stops boost, so every move from it is a page load`);
            b.clock.advance(1000);
            A.controller.go('/@alice/b', [art('blog:post:pst_B')]);   // the reader follows a link to post B
            assert.deepStrictEqual(A.navigations, ['/@alice/b'], `${boost}: a full page load, not a swap`);
            const B = b.page([art('blog:post:pst_B')], { boost });
            b.clock.advance(63_000);   // a minute read, and the 2 s batch after it
            assert.deepStrictEqual(b.of('pst_A'), ['open:0', 'open:1'], `${boost}: A ends at the move`);
            assert.deepStrictEqual(b.of('pst_B'), ['open:0', 'open:5', 'open:60'], `${boost}: B is read for a minute`);
            assert.strictEqual(B.stopped, true);
        }
    });

    await check('post-views.js: a swap that happens all the same reloads the page it brought, so A ends there and opens nothing more', async () => {
        const b = browser();
        const A = b.page([art('blog:post:pst_A')], { boost: 'none' });
        b.clock.advance(1000);
        A.shown = [art('blog:post:pst_B')];   // boost started where post-views.js could not stop it, and swapped in B
        A.document.fire('ov:boost:load');
        assert.deepStrictEqual(A.navigations, ['reload']);
        b.page([art('blog:post:pst_B')], { boost: 'none' });
        b.clock.advance(63_000);   // a minute read, and the 2 s batch after it
        assert.deepStrictEqual(b.of('pst_A'), ['open:0', 'open:1']);
        assert.deepStrictEqual(b.of('pst_B'), ['open:0', 'open:5', 'open:60'], 'B is opened once, by its own page');
    });

    await check('post-views.js: one open per article and page, its ref and writer; a bad ref, a missing or failing client send nothing', async () => {
        const b = browser();
        const A = b.page([art('blog:post:pst_A', 'usr_01JQ8Z6K6M0V8Y2Q3R4S5T6V7W')]);
        vm.runInContext(ownSrc, A.ctx);   // the same script twice on one page: still one open
        b.clock.advance(3000);
        assert.deepStrictEqual(b.of('pst_A'), ['open:0']);
        const once = [];
        const window = { OpenVibeViews: { open: (ref) => once.push(JSON.parse(JSON.stringify(ref))) } };
        const document = { readyState: 'complete', querySelectorAll: () => [art('blog:post:pst_A', 'usr_01JQ8Z6K6M0V8Y2Q3R4S5T6V7W'), art('not a ref')], addEventListener() {} };
        vm.runInNewContext(ownSrc, { window, document });
        assert.deepStrictEqual(once, [{ service: 'blog', kind: 'post', id: 'pst_A', creator: 'usr_01JQ8Z6K6M0V8Y2Q3R4S5T6V7W' }], 'the ref and its writer; a malformed ref is never sent');
        const none = { readyState: 'complete', querySelectorAll: () => { throw new Error('looked without a client'); }, addEventListener() {} };
        vm.runInNewContext(ownSrc, { window: {}, document: none });   // the client did not load: nothing happens
        let stopped = false;
        const failing = { OpenVibeViews: { open: () => { throw new Error('Media is down'); } }, OVBoost: { controller: { stop: () => { stopped = true; } } } };
        vm.runInNewContext(ownSrc, { window: failing, document: { readyState: 'complete', querySelectorAll: () => [art('blog:post:pst_A')], addEventListener() {} } });
        assert.strictEqual(stopped, false, 'a failed client leaves the page as it was, boost included');
    });

    await t.close();
    done();
})();
