'use strict';
/**
 * Views on every post (12-25, the owner: "add the views feature to everything else, like pastes and posts"). Every
 * card of a published public post (the home's banner, art cards and members' cards, a blog's index, the devblog, a
 * tag page, a writer's page) carries data-ov-view="blog:post:<id>" with a <span data-ov-view-count> inside it; the
 * post's own page (both layouts) names the post in data-ov-open and a count place of its own, and loads the shared
 * views client and post-views.js. An unlisted, members-only or private post, and a preview, carry neither, on any page.
 * post-views.js opens each article once, also across a boosted swap.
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

    await check('post-views.js: each article opened once with its ref and writer, a boosted swap opens the new one', async () => {
        const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'post-views.js'), 'utf8');
        const article = (open, creator) => ({ getAttribute: (n) => (n === 'data-ov-open' ? open : n === 'data-ov-view-creator' ? creator : null) });
        let shown = [article('blog:post:pst_A', 'usr_01JQ8Z6K6M0V8Y2Q3R4S5T6V7W')];
        const listeners = {};
        const seen = [];
        const opened = { push: (ref) => seen.push(JSON.parse(JSON.stringify(ref))), get length() { return seen.length; } };
        const document = { querySelectorAll: (sel) => { assert.strictEqual(sel, 'article[data-ov-open]'); return shown; }, addEventListener: (e, f) => { listeners[e] = f; } };
        const window = { OpenVibeViews: { open: (ref) => opened.push(ref) } };
        vm.runInNewContext(src, { window, document });
        vm.runInNewContext(src, { window, document });   // the same script twice on one page: still one listener
        assert.deepStrictEqual(seen, [{ service: 'blog', kind: 'post', id: 'pst_A', creator: 'usr_01JQ8Z6K6M0V8Y2Q3R4S5T6V7W' }]);
        listeners['ov:boost:load']();
        assert.strictEqual(opened.length, 1, 'the same article is not opened again');
        shown = [article('blog:post:pst_B', null)];
        listeners['ov:boost:load']();
        assert.deepStrictEqual(seen[1], { service: 'blog', kind: 'post', id: 'pst_B' });
        shown = [article('not a ref', null)];
        listeners['ov:boost:load']();
        assert.strictEqual(opened.length, 2, 'a malformed ref is never sent');
        const none = { querySelectorAll: () => { throw new Error('looked without a client'); }, addEventListener() {} };
        vm.runInNewContext(src, { window: {}, document: none });   // the client did not load: nothing happens
    });

    await t.close();
    done();
})();
