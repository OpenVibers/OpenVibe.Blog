'use strict';
/**
 * Searched defaults (M6-1): pages that carry no title or description of their own fell back to the bare
 * site name and "The official OpenVibe blog and a blog for every member." — neither says what people
 * search for (announcements, release notes, member blogs, feeds). The layout defaults and the llms.txt
 * summary/notes now carry those words, and llms.txt links the neighbouring sites descriptively.
 * Boot-free on purpose: the fallback render and the discovery router are exercised directly, so the
 * test needs no network stub. The editor route is not mounted here and stays private (see layout.test.js).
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
        assert.ok(/announcements/i.test(desc) && /member blogs/i.test(desc), desc);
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
            const text = await new Promise((resolve, reject) => {
                http.get({ host: '127.0.0.1', port: server.address().port, path: '/llms.txt', agent: false }, (res) => {
                    assert.strictEqual(res.statusCode, 200);
                    let body = '';
                    res.setEncoding('utf8');
                    res.on('data', (d) => { body += d; });
                    res.on('end', () => resolve(body));
                }).on('error', reject);
            });
            // Exact served lines (review round): a URL fragment elsewhere in the page, a stale summary or a
            // stale Start here note must fail here — the /agents and network-map links already contain the
            // Network and Community hosts as substrings, so fragment checks would pass with the real links gone.
            assert.ok(text.includes(`> ${SITE_SUMMARY}`), 'served summary is the layout summary');
            assert.ok(text.includes('> The OpenVibe Blog: official announcements and release notes, plus a blog for every member — server-rendered posts with RSS, Atom and JSON feeds, sitemaps and a JSON twin of every post.'), 'served summary carries the searched words verbatim');
            assert.ok(text.includes('## Start here\n\n- [The OpenVibe Blog](https://openvibe.blog/index.md): official OpenVibe announcements and release notes, plus every member blog with RSS, Atom and JSON feeds'), 'Start here section carries the searched note verbatim');
            assert.ok(text.includes('- [OpenVibe.Community — comments and discussion for these posts](https://openvibe.community): post comments and reader threads live on the community forums, with one OpenVibe account'), 'Community link: exact label, destination and note');
            assert.ok(text.includes('- [OpenVibe.Network — one account for every OpenVibe site](https://openvibe.network): sign in once to publish here and on every OpenVibe site'), 'Network root link: exact label, destination and note');
        } finally { server.close(); }
    });

    if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
    console.log('\nall passed');
})().catch((e) => { console.error(e); process.exit(1); });
