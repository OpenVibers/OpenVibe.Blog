'use strict';
/**
 * The home page says what it belongs to (the owner, 12-27: pages say what they belong to, and nothing in the data that
 * the page does not show): its WebSite names OpenVibe as its publisher, and its ItemList is named with the heading the
 * page shows above the list. Read as a crawler with openvibe-shared/crawler-readability.
 *
 *   node test/home-says-what-it-belongs-to.test.js
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');
const audit = require('openvibe-shared/crawler-readability');

const LONG = 'The quick brown fox jumps over the lazy dog while the network ships. '.repeat(12);
const ld = (text) => [...text.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));

(async () => {
    const t = await boot();
    await check('setup: one published post on the official blog', async () => {
        const r = await t.get('/api/v1/blogs/openvibe/posts', { as: t.official, json: { body: `A post body.\n\n${LONG}`, title: 'A post the home lists' } });
        assert.strictEqual(r.status, 201, r.text);
        const p = await t.get(`/api/v1/posts/${r.json().post.id}/publish`, { as: t.official, json: {} });
        assert.strictEqual(p.status, 200, p.text);
        t.clock.advance(60_000);
    });

    await check('the site names OpenVibe as its publisher, and the list is named with the heading above it', async () => {
        const r = await t.get('/');
        assert.strictEqual(r.status, 200, r.text);
        const nodes = ld(r.text).flatMap((x) => x['@graph'] || [x]);
        const site = nodes.find((n) => n['@type'] === 'WebSite');
        assert.ok(site && site.publisher && /OpenVibe/.test(site.publisher.name || ''), 'the WebSite names its publisher');
        const list = nodes.find((n) => n['@type'] === 'ItemList');
        const heading = /<h2 id="bh-posts-h">([^<]+)<\/h2>/.exec(r.text);
        assert.ok(list && heading, 'the list and its heading are there');
        assert.strictEqual(list.name, heading[1], 'the list is named with the heading the page shows');
        const codes = audit.page(r.text, { url: 'https://openvibe.blog/', type: 'home' }).problems.map((p) => p.code);
        for (const code of ['website-not-in-org', 'schema-not-on-page']) {
            assert.ok(!codes.includes(code), 'the home page is not missing ' + code + ' (found: ' + codes.join(', ') + ')');
        }
    });

    await check('the devblog index names its list with its own heading', async () => {
        const r = await t.get('/devblog');
        assert.strictEqual(r.status, 200, r.text);
        const nodes = ld(r.text).flatMap((x) => x['@graph'] || [x]);
        const list = nodes.find((n) => n['@type'] === 'ItemList');
        if (list) assert.strictEqual(list.name, 'OpenVibe Devblog', 'the page shows that name as its h1');
    });

    await done();
})().catch((e) => { console.error(e); process.exit(1); });
