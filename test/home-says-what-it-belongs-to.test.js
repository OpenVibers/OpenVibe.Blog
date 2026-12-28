'use strict';
/**
 * The home page says what it belongs to (the owner, 12-27: pages say what they belong to, and nothing in the data that
 * the page does not show): its WebSite names OpenVibe as its publisher, and each index's ItemList is named with the
 * heading the page shows above the list: the home (/), its later pages (/?page=N) and the devblog index (/devblog).
 *
 *   node test/home-says-what-it-belongs-to.test.js
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

const LONG = 'The quick brown fox jumps over the lazy dog while the network ships. '.repeat(12);
const ld = (text) => [...text.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
const nodesOf = (text) => ld(text).flatMap((x) => x['@graph'] || [x]);
// The heading as a reader sees it (the page escapes it; the JSON-LD does not).
const unescape = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

(async () => {
    const t = await boot();
    const publish = async (input) => {
        const r = await t.get('/api/v1/blogs/openvibe/posts', { as: t.official, json: input });
        assert.strictEqual(r.status, 201, r.text);
        const p = await t.get(`/api/v1/posts/${r.json().post.id}/publish`, { as: t.official, json: {} });
        assert.strictEqual(p.status, 200, p.text);
        t.clock.advance(60_000);
    };

    await check('setup: one post on the official blog, and enough devblog posts for a second page', async () => {
        await publish({ body: `A post body.\n\n${LONG}`, title: 'A post the home lists' });
        // 15 a page (server/http/public.js PER_PAGE): 17 posts leave two on the home's page two.
        for (let i = 0; i < 16; i++) await publish({ title: `Devblog ${i}`, categories: 'Devblog', body: `An update.\n\n${LONG}` });
    });

    await check('the site names OpenVibe as its publisher, and the list is named with the heading above it', async () => {
        const r = await t.get('/');
        assert.strictEqual(r.status, 200, r.text);
        const nodes = nodesOf(r.text);
        const site = nodes.find((n) => n['@type'] === 'WebSite');
        assert.ok(site && site.publisher && site.publisher['@type'] === 'Organization' && site.publisher.name === 'OpenVibe', 'the WebSite names OpenVibe as its publisher');
        const list = nodes.find((n) => n['@type'] === 'ItemList');
        const heading = /<h2 id="bh-posts-h">([^<]+)<\/h2>/.exec(r.text);
        assert.ok(list, 'the home has its ItemList');
        assert.ok(heading, 'the home shows the heading above its list');
        assert.strictEqual(list.name, unescape(heading[1]), 'the list is named with the heading the page shows');
    });

    await check('the home\'s later page names its list with the same heading it shows', async () => {
        const r = await t.get('/?page=2');
        assert.strictEqual(r.status, 200, r.text);
        const list = nodesOf(r.text).find((n) => n['@type'] === 'ItemList');
        const heading = /<h2 id="bh-posts-h">([^<]+)<\/h2>/.exec(r.text);
        assert.ok(list, 'page two has its ItemList');
        assert.ok(heading, 'page two shows the heading above its list');
        assert.strictEqual(list.name, unescape(heading[1]), 'page two\'s list is named with the heading it shows');
    });

    await check('the devblog index names its list with its own heading', async () => {
        const r = await t.get('/devblog');
        assert.strictEqual(r.status, 200, r.text);
        // The check below must not pass for want of a list: /devblog lists the devblog posts made above.
        const list = nodesOf(r.text).find((n) => n['@type'] === 'ItemList');
        assert.ok(list, '/devblog has its ItemList');
        assert.ok(list.numberOfItems > 0, '/devblog lists posts');
        const h1 = /<header class="bh-devbog-head"><h1>([^<]+)<\/h1>/.exec(r.text);
        assert.ok(h1, '/devblog shows its heading');
        assert.strictEqual(list.name, unescape(h1[1]), 'the list is named with the h1 the page shows');
    });

    await done();
})().catch((e) => { console.error(e); process.exit(1); });
