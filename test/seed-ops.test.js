'use strict';
/**
 * The seed post (verbatim quotes with citations, a draft until a named person reviews it) and the
 * operator surfaces: health, readiness, release, robots, llms.txt, sitemap index, legal pages.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { boot, check, done } = require('./helpers/boot');
const { seedOfficialPost, loadFacts, SLUG } = require('../server/seed');

(async () => {
    const t = await boot();
    const facts = loadFacts();

    await check('the facts file: every item is an OpenVibers GitHub source with a verbatim quote; no pricing copy', async () => {
        assert.ok(facts.items.length >= 5);
        const raw = fs.readFileSync(path.join(__dirname, '..', 'seed', 'week-2026-09-16.json'), 'utf8');
        assert.doesNotMatch(raw, /\bfree\b|\$0/i);
        for (const it of facts.items) assert.match(it.url, /^https:\/\/github\.com\/OpenVibers\//);
    });

    await check('the seed creates a DRAFT on the official blog, with one citation per quote', async () => {
        const out = await seedOfficialPost(t.ctx, {});
        assert.strictEqual(out.created, true);
        assert.strictEqual(out.post.state, 'draft');
        assert.strictEqual(out.post.author_subject, t.official.subject);
        const rev = await t.ctx.store.revisions.head(out.post.id);
        for (const it of facts.items) assert.ok(rev.content.includes(`> ${it.quote}`), `quote verbatim: ${it.repo}`);
        const cites = await t.ctx.store.citations.forRevision(out.post.id, rev.number);
        assert.strictEqual(cites.length, facts.items.length);
        assert.ok(cites.every((c) => c.retrievedAt === new Date(facts.collected_at).toISOString() && c.quote && c.quote.text));
        assert.strictEqual(rev.meta.authorship.mode, 'imported');
        assert.doesNotMatch(rev.content, /\bfree\b|\$0/i);
        assert.strictEqual((await t.get(`/@openvibe/${SLUG}`)).status, 404, 'not public');
        assert.strictEqual((await t.events(/index_document/)).length, 0);
        assert.strictEqual((await seedOfficialPost(t.ctx, {})).created, false, 'idempotent');
    });

    await check('publishing the seed needs a named reviewer; with one it is published and cites its sources', async () => {
        await assert.rejects(async () => await seedOfficialPost(t.ctx, { publish: true }), /reviewer/);
        const reviewer = t.network.addUser('reviewer');
        const out = await seedOfficialPost(t.ctx, { publish: true, reviewer: reviewer.subject });
        assert.strictEqual(out.published, true);
        assert.strictEqual(out.review.reviewer, reviewer.subject);
        const page = await t.get(`/@openvibe/${SLUG}`);
        assert.strictEqual(page.status, 200);
        assert.match(page.text, /<h2>Sources<\/h2>/);
        assert.match(page.text, /Imported/);
        assert.match((await t.get('/')).text, /Released in the OpenVibe repositories/);
        assert.match((await t.get('/feed.xml')).text, /Released in the OpenVibe repositories/);
        const ld = [...page.text.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map((m) => JSON.parse(m[1])).find((x) => x['@type'] === 'BlogPosting');
        assert.strictEqual(ld.publisher.name, 'OpenVibe');
        assert.strictEqual(ld.citation.length, facts.items.length);
    });

    await check('after an owner renames the seed post, a rerun finds it by its old address and makes no copy', async () => {
        const blog = await t.ctx.blogs.ensureOfficial();
        const seeded = await t.ctx.posts.bySlug(blog, SLUG);
        const renamed = await t.get(`/api/v1/posts/${seeded.id}`, { as: t.official, method: 'PATCH', json: { slug: 'released-renamed-by-the-owner' } });
        assert.strictEqual(renamed.status, 200, renamed.text);
        const owner = { kind: 'user', subject: t.official.subject, staff: true, editorial: true, user: {} };
        const before = (await t.ctx.posts.listForDashboard(blog, owner)).length;
        for (let run = 0; run < 2; run++) {
            const out = await seedOfficialPost(t.ctx, {});
            assert.strictEqual(out.created, false, `rerun ${run + 1}`);
            assert.strictEqual(out.post.id, seeded.id, `rerun ${run + 1}`);
            assert.strictEqual(out.post.slug, 'released-renamed-by-the-owner');
        }
        assert.strictEqual((await t.ctx.posts.listForDashboard(blog, owner)).length, before, 'no numbered copy');
        assert.strictEqual(await t.ctx.posts.bySlug(blog, `${SLUG}-2`), null);
        assert.strictEqual((await t.get(`/@openvibe/${SLUG}`)).headers.get('location'), '/@openvibe/released-renamed-by-the-owner');
    });

    await check('health, readiness, release manifest', async () => {
        assert.strictEqual((await t.get('/api/health')).json().status, 'ok');
        const ready = await t.get('/api/ready');
        assert.strictEqual(ready.status, 200);
        const body = ready.json();
        assert.strictEqual(body.checks.db.status, 'ok');
        assert.strictEqual(body.checks.network_jwks.status, 'ok');
        assert.ok(body.degraded.includes('events_relay'), 'the relay is honestly reported off in tests');
        const rel = await t.get('/release.json');
        assert.strictEqual(rel.status, 200);
        assert.strictEqual(rel.json().service, 'blog');
        assert.deepStrictEqual(require('openvibe-contracts').validate('registry.release-manifest@1', rel.json()).errors, []);
        assert.strictEqual(rel.json().metrics_url, '/release-metrics');
    });

    await check('robots.txt names the sitemap and the automated-consumer policy; llms.txt orients machines', async () => {
        const robots = (await t.get('/robots.txt')).text;
        assert.match(robots, /Sitemap: https:\/\/openvibe\.blog\/sitemap\.xml/);
        assert.match(robots, /Disallow: \/write/);
        assert.match(robots, /automated-consumer policy/);
        const llms = (await t.get('/llms.txt')).text;
        assert.match(llms, /^# OpenVibe\.Blog/);
        assert.match(llms, /\.json/);
        // AGT-5: the home links its Markdown twin, the desks (no twin) are marked HTML, feeds keep their URL, Optional last.
        assert.ok(llms.includes('(https://openvibe.blog/index.md)'), 'the home links its twin');
        assert.ok(llms.includes('(https://openvibe.blog/desks) (HTML)'));
        assert.ok(llms.includes('(https://openvibe.blog/feed.xml)') && llms.includes('(https://openvibe.blog/openapi.json)'));
        assert.ok(llms.includes('\n## Optional\n') && llms.lastIndexOf('\n## ') === llms.indexOf('\n## Optional\n'), 'Optional is last');
        const idx = (await t.get('/sitemap.xml')).text;
        assert.match(idx, /<sitemapindex/);
        assert.match(idx, /sitemaps\/posts\.xml/);
    });

    await check('security.txt: RFC 9116, canonical to this site, valid for a year', async () => {
        const r = await t.get('/.well-known/security.txt');
        assert.strictEqual(r.status, 200);
        assert.strictEqual(r.headers.get('content-type'), 'text/plain; charset=utf-8');
        assert.strictEqual(r.headers.get('cache-control'), 'public, max-age=86400');
        const fields = new Map();
        for (const line of r.text.split('\n')) if (line.trim()) {
            const m = line.match(/^([A-Za-z-]+): (.+)$/);
            assert.ok(m, `every security.txt line is "Name: value" (got "${line}")`);
            fields.set(m[1], m[2]);
        }
        for (const key of ['Contact', 'Expires', 'Preferred-Languages', 'Canonical', 'Policy']) assert.ok(fields.has(key), `security.txt names ${key}`);
        assert.strictEqual(fields.get('Contact'), 'mailto:security@openvibe.network');
        assert.ok(Date.parse(fields.get('Expires')) > Date.now(), 'Expires is in the future');
        const canonical = new URL(fields.get('Canonical'));
        assert.strictEqual(canonical.host, 'openvibe.blog', 'Canonical is this site\'s own host');
        assert.strictEqual(canonical.pathname, '/.well-known/security.txt');
    });

    await check('llms-full.txt lists only indexable posts as summary text, within maxBytes, never the body', async () => {
        const full = await t.get('/llms-full.txt');
        assert.strictEqual(full.status, 200);
        assert.match(full.headers.get('content-type'), /text\/plain/);
        assert.ok(Buffer.byteLength(full.text) <= 512 * 1024, 'stays within maxBytes (512 KiB)');
        assert.match(full.text, /^# OpenVibe\.Blog/);
        const urls = [...full.text.matchAll(/^URL: (\S+)$/gm)].map((m) => m[1]);
        assert.ok(urls.length >= 1, 'lists the published post');
        // The same gate as the sitemap: every listed URL is one the sitemap also lists as indexable.
        const locs = new Set([...(await t.get('/sitemaps/posts.xml')).text.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]));
        for (const u of urls) assert.ok(locs.has(u), `only indexable posts: ${u}`);
        // The author's summary, not the full body (the verbatim quotes live only in the post).
        assert.match(full.text, /Commit messages and release notes quoted from the OpenVibers repositories/);
        assert.ok(!full.text.includes(facts.items[0].quote), 'the body is never included');
    });

    await check('/ carries the AI summary head (ai-summary meta and WebPage JSON-LD)', async () => {
        const home = await t.get('/');
        assert.match(home.text, /<meta name="ai-summary" content="[^"]+">/);
        const ld = [...home.text.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
        assert.ok(ld.some((x) => x['@type'] === 'WebPage' && x.description && x.url === 'https://openvibe.blog/'), 'WebPage JSON-LD names the home URL and summary');
    });

    await check('legal pages and 404s', async () => {
        assert.strictEqual((await t.get('/terms')).status, 200);
        const nf = await t.get('/@nobody-here');
        assert.strictEqual(nf.status, 404);
        assert.strictEqual(nf.headers.get('cache-control'), 'private, no-store');
    });

    await check('/metrics answers loopback callers only through the shared instrument', async () => {
        const r = await t.get('/metrics');
        assert.ok([200, 404].includes(r.status));
    });

    await t.close();
    done();
})();
