'use strict';
/**
 * Searched defaults (M6-1): pages that carry no title or description of their own fell back to the bare
 * site name and "The official OpenVibe blog and a blog for every member." — neither says what people
 * search for (announcements, release notes, member blogs, feeds). The layout defaults and the llms.txt
 * summary/notes now carry those words, and llms.txt links the neighbouring sites descriptively.
 * Exercise the fallback render directly and feed switches through the real settings and public routes.
 */
const assert = require('assert');
// Loopback only: keep the sandbox proxy out of the http.get below (Node's env-proxy agent otherwise
// answers 127.0.0.1 with the proxy's 502).
delete process.env.NODE_USE_ENV_PROXY;
process.env.NO_PROXY = '127.0.0.1,localhost';
const http = require('http');
const express = require('express');
const { renderPage, SITE_SUMMARY } = require('../server/render/layout');
const { createDiscoveryRoutes } = require('../server/http/discovery');

const titleOf = (html) => ((html.match(/<title>([^<]*)<\/title>/) || [])[1] || '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
const metaOf = (html, name) => (html.match(new RegExp(`<meta name="${name}" content="([^"]*)"`)) || [])[1] || '';
const fallbackPage = () => renderPage({
    decision: { indexable: true }, viewer: { kind: 'anonymous' },
    config: { baseUrl: 'https://openvibe.blog' }, path: '/', body: '<p>x</p>',
});
// A cache's conditional request sends the validator without Fetch adding a reload header.
const getLlms = (base, etag) => new Promise((resolve, reject) => {
    const headers = etag ? { 'If-None-Match': etag } : {};
    http.get(base + '/llms.txt', { agent: false, headers }, (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (s) => { text += s; });
        res.on('end', () => resolve({ status: res.statusCode, headers: new Headers(res.headers), text }));
        res.on('error', reject);
    }).on('error', reject);
});

(async () => {
    let failed = 0;
    const check = async (name, fn) => {
        try { await fn(); console.log(`  ✓ ${name}`); }
        catch (e) { failed++; console.log(`  ✗ ${name}\n      ${e.message}`); }
    };

    await check('fallback title and description carry the searched words', () => {
        const html = fallbackPage();
        assert.ok(titleOf(html).includes('Release Notes'), titleOf(html));
        assert.ok(titleOf(html).length <= 60, `fallback title too long (${titleOf(html).length})`);
        const desc = metaOf(html, 'description');
        assert.ok(/announcements/i.test(desc) && /every member/i.test(desc), desc);
        assert.ok(desc.length <= 160, `fallback description too long (${desc.length})`);
    });

    await check('the llms summary is searched, with descriptive network links', async () => {
        assert.ok(/release notes/i.test(SITE_SUMMARY) && /member/i.test(SITE_SUMMARY), SITE_SUMMARY);
        const app = express();
        app.use(createDiscoveryRoutes({
            config: { baseUrl: 'https://openvibe.blog' },
            store: { db: { prepare: () => ({ all: async () => [] }) } },
            blogs: { official: async () => null },
            publication: {}, reading: {},
        }));
        const server = app.listen(0, '127.0.0.1');
        await new Promise((r) => server.once('listening', r));
        try {
            const { status, text } = await getLlms('http://127.0.0.1:' + server.address().port);
            assert.strictEqual(status, 200);
            // Exact served lines (review round): a URL fragment elsewhere in the page, a stale summary or a
            // stale Start here note must fail here — the /agents and network-map links already contain the
            // Network and Community hosts as substrings, so fragment checks would pass with the real links gone.
            assert.ok(text.includes(`> ${SITE_SUMMARY}`), 'served summary is the layout summary');
            assert.ok(text.includes('> The OpenVibe Blog: official announcements and release notes, plus a blog for every member — posts with feeds each blog switches on, sitemaps and JSON twins.'), 'served summary carries the searched words verbatim');
            assert.ok(text.includes('## Start here\n\n- [The OpenVibe Blog](https://openvibe.blog/index.md): official OpenVibe announcements and release notes, plus every member blog with feeds in the formats each blog switches on'), 'Start here section carries the searched note verbatim');
            assert.ok(text.includes('- [OpenVibe.Community — comments and discussion for these posts](https://openvibe.community): post comments and reader threads live on the community forums, with one OpenVibe account'), 'Community link: exact label, destination and note');
            assert.ok(text.includes('- [OpenVibe.Network — one account for every OpenVibe site](https://openvibe.network): sign in once to publish here and on every OpenVibe site'), 'Network root link: exact label, destination and note');
        } finally { server.close(); }
    });

    await check('official llms.txt revalidates across every feed setting', async () => {
        const { boot } = require('./helpers/boot');
        const t = await boot();
        const formats = [
            ['rss', 'RSS', '/feed.xml', 'application/rss+xml'],
            ['atom', 'Atom', '/atom.xml', 'application/atom+xml'],
            ['json', 'JSON Feed', '/feed.json', 'application/feed+json'],
        ];
        const policy = 'public, no-cache, must-revalidate';
        const update = async (blog, owner, bits, itemCount = 20) => {
            const form = { _csrf: t.csrf(owner), itemCount, fullContent: '1' };
            for (const [i, [key]] of formats.entries()) form[key] = bits[i];
            const r = await t.get('/write/@' + blog.handle + '/settings', { as: owner, form });
            assert.strictEqual(r.status, 303, blog.handle + ': settings save');
        };
        const validate = async (r, bits) => {
            assert.strictEqual(r.status, 200);
            for (const [i, [, title, file, type]] of formats.entries()) {
                const enabled = bits[i] === '1';
                assert.strictEqual(r.text.includes('- [' + title + '](https://openvibe.blog' + file + ')'), enabled, bits + ': ' + title + ' link');
                const feed = await t.get(file);
                assert.strictEqual(feed.status, enabled ? 200 : 404, bits + ': ' + file + ' status');
                if (enabled) assert.ok(feed.headers.get('content-type').startsWith(type), bits + ': ' + file + ' type');
            }
            assert.strictEqual(r.text.includes('curl -fsS "https://openvibe.blog/feed.json"'), bits[2] === '1', bits + ': JSON command');
            assert.ok(r.text.includes('each member blog has the feed formats it switches on'));
        };
        const conditional = (prior) => getLlms(t.base, prior.headers.get('etag'));
        try {
            const official = await t.ctx.blogs.official();
            let prev = await t.get('/llms.txt');
            assert.ok(prev.headers.get('etag'), 'the discovery document has a content validator');
            await validate(prev, '111');

            // Real saves instead of fresh-response mocks. This cycle covers all eight combinations
            // and turns each switch both on and off. A stale validator must never resurrect a link.
            for (const bits of ['110', '100', '101', '001', '000', '010', '011', '111']) {
                await update(official, t.official, bits);
                const next = await conditional(prev);
                await validate(next, bits);
                assert.ok(next.headers.get('etag'), bits + ': new validator');
                assert.notStrictEqual(next.headers.get('etag'), prev.headers.get('etag'), bits + ': validator changes');
                assert.strictEqual(next.headers.get('cache-control'), policy, bits + ': caches must revalidate before reuse');
                prev = next;
            }

            // A non-inventory setting changes feed contents, not the discovery document.
            await update(official, t.official, '111', 21);
            const same = await conditional(prev);
            assert.strictEqual(same.status, 304, 'unchanged body reuses its validator');
            assert.strictEqual(same.text, '');
            assert.strictEqual(same.headers.get('cache-control'), policy, '304 must preserve the revalidation rule');

            const member = t.network.addUser('feedcheck');
            const { blog } = await t.ctx.blogs.ensureMemberBlog({ subject: member.subject, handle: 'feedcheck' });
            await update(blog, member, '000');
            for (const [, , file] of formats) assert.strictEqual((await t.get('/@feedcheck' + file)).status, 404);
            assert.strictEqual((await conditional(prev)).status, 304, 'member switches do not change official discovery');
            assert.match((await t.get('/llms-full.txt')).headers.get('cache-control'), /max-age=300\b/, 'the full summary is not feed-dependent (five minutes: the AI training recheck)');
        } finally { await t.close(); }
    });

    if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
    console.log('\nall passed');
})().catch((e) => { console.error(e); process.exit(1); });
