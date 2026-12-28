'use strict';
/**
 * The AI desks (server/desks/): digests written by OpenVibe.AI from OpenVibe.Sources' items, and the satire desk.
 *   - a desk's period is the day (or Monday-to-Sunday week) before, written after its hour;
 *   - the first pull dates items by when Sources first saw them, a later revision by when Blog saw it, and a removed
 *     item is dropped; a period with fewer items than the desk's minimum gets no post;
 *   - a section the AI did not cite is left out and said so; a failure is retried with a new key; stub output is hidden;
 *   - every page and feed says the text is AI-written (the satire desk: made up), and nothing is indexed;
 *   - staff can hide a post and show it again; nobody else can.
 */
const assert = require('assert');
const http = require('http');
const { boot, check, done } = require('./helpers/boot');
const { duePeriod, periodLabel } = require('../server/desks/desks');
const catalog = require('../server/desks/catalog');

const at = (s) => Date.parse(s);

function stub(handler) {
    return new Promise((resolve) => {
        const s = http.createServer((req, res) => {
            let raw = '';
            req.on('data', (c) => { raw += c; });
            req.on('end', () => {
                const out = handler(req, raw ? JSON.parse(raw) : null) || { status: 404, body: {} };
                res.writeHead(out.status || 200, { 'content-type': 'application/json' });
                res.end(JSON.stringify(out.body));
            });
        }).listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${s.address().port}`, close: () => new Promise((r) => s.close(r)) }));
    });
}

(async () => {
    await check('periods: the day before after the desk\'s hour, Monday-to-Sunday weeks, satire by the day', () => {
        const news = catalog.byKey('news');
        assert.deepStrictEqual(duePeriod(news, at('2026-10-15T05:00:00Z')), { from: at('2026-10-13T00:00:00Z'), to: at('2026-10-14T00:00:00Z') });
        assert.deepStrictEqual(duePeriod(news, at('2026-10-15T06:00:00Z')), { from: at('2026-10-14T00:00:00Z'), to: at('2026-10-15T00:00:00Z') });
        const hosting = catalog.byKey('hosting');
        assert.deepStrictEqual(duePeriod(hosting, at('2026-10-12T07:30:00Z')), { from: at('2026-10-05T00:00:00Z'), to: at('2026-10-12T00:00:00Z') }, 'Monday after 07:00');
        assert.deepStrictEqual(duePeriod(hosting, at('2026-10-18T23:00:00Z')), { from: at('2026-10-05T00:00:00Z'), to: at('2026-10-12T00:00:00Z') }, 'Sunday: still last week');
        assert.strictEqual(periodLabel(news, { from: at('2026-10-14T00:00:00Z'), to: at('2026-10-15T00:00:00Z') }), 'Wednesday 14 October 2026');
        assert.strictEqual(periodLabel(hosting, { from: at('2026-10-05T00:00:00Z'), to: at('2026-10-12T00:00:00Z') }), 'the week of 5 October to 11 October 2026');
        assert.deepStrictEqual(catalog.questionFor(0), { topic: catalog.QUESTIONS[0], angle: catalog.ANGLES[0] });
        assert.strictEqual(catalog.questionFor(catalog.QUESTIONS.length).angle, catalog.ANGLES[1], 'the second round changes the angle');
    });

    // OpenVibe.Sources: the change feed by category.
    let seq = 0;
    const feed = [];
    const add = (category, source_key, item) => {
        const it = { id: item.id, source_key, category, kind: 'article', canonical_url: `https://example.gov/${item.id}`, title: `Item ${item.id}`, summary: `What ${item.id} says.`,
            published_at: null, fields: {}, revision: 1, removed: null, provenance: { first_seen_at: item.first_seen_at }, ...item, change_seq: ++seq };
        const i = feed.findIndex((x) => x.id === it.id);
        if (i >= 0) feed.splice(i, 1);
        feed.push(it);
    };
    const sources = await stub((req) => {
        const u = new URL(req.url, 'http://x');
        if (u.pathname !== '/api/v1/items') return null;
        const after = Number(u.searchParams.get('after'));
        const items = feed.filter((x) => x.category === u.searchParams.get('category') && x.change_seq > after).sort((a, b) => a.change_seq - b.change_seq);
        return { body: { items, next_after: items.length ? items[items.length - 1].change_seq : after, more: false, sources: {} } };
    });
    add('news', 'govuk-news', { id: 'n1', first_seen_at: '2026-10-14T09:00:00Z' });
    add('news', 'eu-press-corner', { id: 'n2', first_seen_at: '2026-10-14T11:00:00Z' });
    add('news', 'nasa-news-releases', { id: 'n3', first_seen_at: '2026-10-14T20:00:00Z' });
    add('news', 'govuk-news', { id: 'n0', first_seen_at: '2026-10-10T09:00:00Z' });
    add('news', 'some-other-feed', { id: 'x1', first_seen_at: '2026-10-14T09:00:00Z' });
    add('news', 'fda-food-recalls', { id: 'f1', first_seen_at: '2026-10-14T15:00:00Z', title: 'Company recalls hummus over undeclared sesame' });
    add('hosting', 'linode-types', { id: 'h1', first_seen_at: '2026-10-01T09:00:00Z', kind: 'plan', fields: { vcpus: 1, price_monthly: 5 } });

    // OpenVibe.AI: blog.write_digest and blog.write_satire.
    const runs = [];
    let mode = 'ok';
    // publishing.review_cited (the AI editor, 12-15) answers on its own list: down until a check turns it on.
    const reviews = [];
    let review = 'down';
    // Like OpenVibe.AI, a key it has seen is answered with that same run (AI down makes no run, so nothing to replay).
    const reviewRuns = new Map();
    const replayed = [];
    // And like its answer cache (cache_mode private, the default for publishing.review_cited: server/cache.js there), a
    // new key is answered from a succeeded run with the same workflow, target and input, as a new run: the key is not
    // part of the cache's scope.
    const reviewCache = new Map();
    const cacheHits = [];
    const cacheKey = (b) => JSON.stringify([b.workflow, b.target ? `${b.target.service}:${b.target.type}:${b.target.id}` : '-', b.input]);
    const freshAi = () => { reviewRuns.clear(); reviewCache.clear(); };
    const ai = await stub((req, body) => {
        if (req.method === 'POST' && req.url.startsWith('/api/v1/runs') && body.workflow === 'publishing.review_cited') {
            reviews.push(body);
            if (reviewRuns.has(body.idempotency_key)) {
                replayed.push(body.idempotency_key);
                return reviewRuns.get(body.idempotency_key);
            }
            const id = `rev_${reviews.length}`;
            if (review === 'down') return { status: 201, body: { run: { id, status: 'failed', error: { code: 'ai.unavailable', detail: 'down' } } } };
            const hit = reviewCache.get(cacheKey(body));
            const out = hit ? { status: 201, body: { run: { ...hit.body.run, id } } } : reviewAnswer(id);
            if (hit) cacheHits.push(body.idempotency_key);
            else if (out.body.run.status === 'succeeded') reviewCache.set(cacheKey(body), out);
            reviewRuns.set(body.idempotency_key, out);
            return out;
        }
        function reviewAnswer(id) {
            // An answer that does not fit the editor's form (12-15: '/problems/1/text' over 600 characters): 'invalid' always,
            // 'invalid-first' only on a post's first key.
            if (review === 'invalid' || (review === 'invalid-first' && !/:r\d+$/.test(body.idempotency_key || ''))) {
                return { status: 201, body: { run: { id, status: 'failed', error: { code: 'output.invalid', detail: '/problems/1/text must NOT have more than 600 characters' } } } };
            }
            const output = review === 'approve' || review === 'invalid-first'
                ? { decision: 'approved', problems: [], note: 'Every paragraph says what its items say.', citations: [0], gaps: [] }
                : { decision: 'rejected', problems: [{ text: 'Two agencies announced things: item 1 says one.', citations: [0] }], note: 'One claim goes beyond its item.', citations: [0], gaps: [] };
            return { status: 201, body: { run: { id, status: 'succeeded', workflow: { key: body.workflow, version: 1 }, synthetic: false, provenance: { model: 'gpt-test' }, output } } };
        }
        if (req.method === 'POST' && req.url.startsWith('/api/v1/runs')) {
            runs.push(body);
            const id = `run_${runs.length}`;
            if (mode === 'fail') return { status: 201, body: { run: { id, status: 'failed', error: { code: 'provider.unavailable', detail: 'down' } } } };
            const n = body.input.sources ? body.input.sources.length : 0;
            const output = body.workflow === 'blog.write_satire'
                ? { title: 'Is it safe to let your air fryer vote?', dek: 'Experts at the Institute of Crisp are alarmed.', body_markdown: '## The crisis\n\nYour air fryer has opinions.\n\n# A stray title\n\nIt does.', tags: ['Appliances', 'democracy'] }
                : body.input.desk === 'Hosting digest'
                    // An answer in the first shape (one body per section) still makes a post.
                    ? { title: 'Hosting digest for the week (5 October 2026)', dek: 'Plans.', sections: [{ heading: 'Plans', body: 'A plan changed its price.', citations: [0] }], citations: [0], gaps: [] }
                    : { title: 'Recalls and releases', dek: 'What was announced.', sections: [
                        { heading: 'Announcements', paragraphs: [{ text: 'Two agencies announced things (Source 0).', citations: [0, 1, 99] }, { text: 'An uncited aside.', citations: [] }] },
                        { heading: 'Unsourced', paragraphs: [{ text: 'Something the AI made up.', citations: [] }] },
                        ...(n > 2 ? [{ heading: 'Space', paragraphs: [{ text: 'NASA said something [2].', citations: [2] }] }] : []),
                    ], citations: [0], gaps: ['Item 3 had no date.'] };
            return { status: 201, body: { run: { id, status: 'succeeded', workflow: { key: body.workflow, version: 1 }, synthetic: mode === 'stub', provenance: { model: 'gpt-test' }, output } } };
        }
        if (/^\/api\/v1\/runs\/[^/]+\/citations$/.test(req.url)) return { body: { citations: [] } };
        return null;
    });

    const t = await boot({ env: { OV_AI_INTERNAL_URL: ai.url, OV_SOURCES_INTERNAL_URL: sources.url } });
    t.clock.set(at('2026-10-15T08:00:00Z'));
    const desks = t.ctx.desks;
    const boss = t.network.addUser('boss', { role: 'admin' });
    const kim = t.network.addUser('kim');
    let news;
    let satire;

    await check('a desk with no post draws the kit empty state and one button', async () => {
        const r = await t.get('/desks/news');
        assert.strictEqual(r.status, 200);
        assert.match(r.text, /class="ovk-empty"/, 'the kit empty state is used, not a bare sentence');
        assert.match(r.text, /Nothing written yet/);
        assert.match(r.text, /class="ovk-btn[^"]*" href="\/desks"/, 'the empty state offers one button forward');
    });

    await check('a tick pulls, then writes the news, food and satire posts; a desk below its minimum writes nothing', async () => {
        assert.ok(desks.enabled);
        const r = await desks.tick();
        assert.ok(r && r.written === 3, JSON.stringify(r));
        const byWorkflow = (w) => runs.filter((x) => x.workflow === w);
        const digests = byWorkflow('blog.write_digest');
        assert.deepStrictEqual(digests.map((x) => x.input.desk).sort(), ['Food safety digest', 'News digest']);
        const n = digests.find((x) => x.input.desk === 'News digest');
        assert.deepStrictEqual(n.input.sources.map((s) => s.source_id), ['n3', 'n2', 'n1'], 'the period\'s items of its own sources, newest first (n0 is older, x1 is another source)');
        assert.strictEqual(n.input.period, 'Wednesday 14 October 2026');
        assert.ok(n.input.sources[0].snippet.includes('New at the source.'));
        assert.match(n.idempotency_key, /^blog\.desk:dsk_[0-9a-f]{20}:1$/);
        assert.deepStrictEqual(byWorkflow('blog.write_satire').map((x) => x.input), [catalog.questionFor(0)]);
        news = await desks.bySlug('news', '2026-10-14');
        assert.strictEqual(news.status, 'published');
        assert.deepStrictEqual(news.body.sections.map((s) => [s.heading, s.paragraphs.map((p) => [p.text, p.cites])]),
            [['Announcements', [['Two agencies announced things.', [0, 1]]]], ['Space', [['NASA said something.', [2]]]]],
            'uncited paragraphs and sections dropped, out-of-range citations dropped, source numbers taken out of the text');
        assert.ok(news.body.gaps.includes('2 paragraph(s) the AI wrote without citing an item were left out.'));
        satire = (await desks.list('satire')).posts[0];
        assert.strictEqual(satire.slug, '2026-10-14-is-it-safe-to-let-your-air-fryer-vote');
        assert.deepStrictEqual(satire.body.tags, ['appliances', 'democracy']);
        assert.strictEqual((await desks.list('deals')).total, 0);
        assert.strictEqual((await desks.list('hosting')).total, 0, 'a plan first seen weeks ago is not news this week');
    });

    await check('nothing is written twice; a changed item is dated when Blog saw it; a removed item is dropped', async () => {
        const before = runs.length;
        await desks.tick();
        assert.strictEqual(runs.length, before, 'the period already has its posts');
        add('hosting', 'linode-types', { id: 'h1', first_seen_at: '2026-10-01T09:00:00Z', kind: 'plan', revision: 2, fields: { vcpus: 1, price_monthly: 6 } });
        add('news', 'govuk-news', { id: 'n1', removed: { at: '2026-10-15T08:00:00Z', reason: 'licence' } });
        await desks.pull();
        const h1 = await t.ctx.store.db.maybe('SELECT * FROM blog_desk_items WHERE item_id = $1', ['h1']);
        assert.strictEqual(Number(h1.changed_at), at('2026-10-15T08:00:00Z'));
        assert.strictEqual(await t.ctx.store.db.maybe('SELECT * FROM blog_desk_items WHERE item_id = $1', ['n1']), null);
        t.clock.set(at('2026-10-19T08:00:00Z'));
        await desks.tick();
        const hosting = (await desks.list('hosting')).posts[0];
        assert.ok(hosting, 'the week with the price change gets a post');
        assert.strictEqual(hosting.slug, '2026-10-12');
        assert.strictEqual(hosting.title, 'Hosting digest: the week of 12 October to 18 October 2026', 'a title naming the format gives way to the desk\'s own');
        assert.deepStrictEqual(hosting.body.sections[0].paragraphs, [{ text: 'A plan changed its price.', cites: [0] }]);
        const req = runs.filter((x) => x.input.desk === 'Hosting digest').pop();
        assert.ok(req.input.sources[0].snippet.includes('Changed at the source (revision 2)') && req.input.sources[0].snippet.includes('price_monthly: 6'));
    });

    await check('a failed run is retried after 30 minutes with a new key, three attempts at most; stub text is hidden', async () => {
        add('news', 'fda-food-recalls', { id: 'f2', first_seen_at: '2026-10-19T10:00:00Z' });
        t.clock.set(at('2026-10-20T08:00:00Z'));
        await desks.pull();
        mode = 'fail';
        await desks.compose();
        let row = await t.ctx.store.db.maybe("SELECT * FROM blog_desk_posts WHERE desk = 'food' AND slug = '2026-10-19'");
        assert.deepStrictEqual([row.status, row.attempts], ['failed', 1]);
        const n = runs.length;
        await desks.compose();
        assert.strictEqual(runs.filter((x) => x.input.desk === 'Food safety digest').length, runs.slice(0, n).filter((x) => x.input.desk === 'Food safety digest').length, 'not before 30 minutes');
        t.clock.advance(31 * 60_000);
        mode = 'stub';
        await desks.compose();
        row = await t.ctx.store.db.maybe("SELECT * FROM blog_desk_posts WHERE desk = 'food' AND slug = '2026-10-19'");
        assert.strictEqual(runs.filter((x) => x.input.desk === 'Food safety digest').pop().idempotency_key, `blog.desk:${row.id}:2`);
        assert.deepStrictEqual([row.status, row.synthetic, row.hidden_reason], ['hidden', true, 'Written by the stub provider (synthetic text).']);
        mode = 'ok';
    });

    await check('pages: labelled as AI, satire says it is made up, cited items linked, never indexed', async () => {
        const index = await t.get('/desks');
        assert.strictEqual(index.status, 200);
        assert.ok(index.text.includes('Written by AI.') && index.text.includes('/desks/news/2026-10-14') && index.text.includes('Is This Real?'));
        assert.match(index.headers.get('x-robots-tag'), /noindex/);
        assert.match(index.text, /<meta name="robots" content="noindex/);
        const page = await t.get('/desks/news/2026-10-14');
        assert.strictEqual(page.status, 200);
        assert.ok(page.text.includes('AI-generated</strong> from 3 items'));
        assert.ok(page.text.includes('href="https://example.gov/n2" rel="nofollow noopener"'));
        assert.ok(page.text.includes('<p>Two agencies announced things. <span class="desk-cites">[<a href="#src-1" aria-label="Item 1">1</a>, <a href="#src-2" aria-label="Item 2">2</a>]</span></p>') && page.text.includes('id="src-3"'));
        assert.ok(!page.text.includes('Something the AI made up'));
        assert.ok(page.text.includes('<h2>The items it cites</h2><ol><li id="src-1" value="1">'), 'cited items first, numbered as cited');
        assert.match(page.headers.get('cache-control'), /max-age=60/);
        const s = await t.get(`/desks/satire/${satire.slug}`);
        assert.ok(s.text.includes('<strong>Satire.</strong> This is made up'));
        assert.ok(s.text.includes('<title>Is it safe to let your air fryer vote? (satire)'));
        assert.ok(s.text.includes('<h2') && !/<h1[^>]*>A stray title/.test(s.text), 'the AI\'s headings sit under the page title');
        const rss = await t.get('/desks/satire/feed.xml');
        assert.ok(rss.text.includes('[Satire] Is it safe to let your air fryer vote?'));
        const atom = await t.get('/desks/news/atom.xml');
        assert.ok(atom.text.includes('<feed') && atom.text.includes('Recalls and releases'));
        const json = (await t.get('/desks/news/2026-10-14.json')).json();
        assert.deepStrictEqual([json.post.authorship.mode, json.post.authorship.reviewed, json.post.sources.length], ['ai', false, 3]);
        assert.strictEqual((await t.get('/desks/food/2026-10-19')).status, 404, 'hidden: not for readers');
        assert.strictEqual((await t.get('/desks/nope')).status, 404);
    });

    await check('the AI editor checks a digest against its items: approved, it, its desk and the index are indexed; satire never', async () => {
        review = 'approve';
        const before = reviews.length;
        const n = await desks.editorSweep({ limit: 10 });
        assert.ok(n >= 1, `reviewed ${n}`);
        const asked = reviews.slice(before);
        assert.ok(asked.length >= 1 && asked.every((r) => r.input.site === 'OpenVibe.Blog' && r.input.sources.length && r.input.sources.every((x) => x.content)),
            'each source goes with the text its writer saw');
        assert.ok(asked.every((r) => r.input.paragraphs.every((p) => p.text && Array.isArray(p.citations))));
        assert.ok(!asked.some((r) => /Is This Real/.test(r.input.kind)), 'satire is never reviewed');
        const page = await t.get('/desks/hosting/2026-10-12');
        assert.strictEqual(page.headers.get('x-robots-tag'), null, 'no noindex header');
        assert.match(page.text, /<meta name="robots" content="index/);
        assert.match(page.text, /Checked by OpenVibe(&#39;|&#x27;|')s AI editor against the items it cites/);
        assert.strictEqual((await t.get('/desks/hosting')).headers.get('x-robots-tag'), null, 'its desk page');
        // The news digest cites an item Sources removed (above): nothing to check it against, so it stays noindex.
        assert.match((await t.get('/desks/news/2026-10-14')).headers.get('x-robots-tag') || '', /noindex/, 'items gone: not indexed');
        assert.strictEqual((await t.get('/desks')).headers.get('x-robots-tag'), null, 'the desks index');
        assert.match((await t.get(`/desks/satire/${satire.slug}`)).headers.get('x-robots-tag') || '', /noindex/, 'satire stays noindex');
        const map = (await t.get('/sitemaps/blogs.xml')).text;
        assert.ok(map.includes('/desks/hosting/2026-10-12</loc>') && map.includes('/desks/hosting</loc>') && map.includes('/desks</loc>'), 'in the sitemap');
        assert.ok(!map.includes('/desks/news/2026-10-14</loc>'), 'not the one whose items are gone');
        assert.ok(!map.includes('/desks/satire'), 'satire is never listed');
        assert.strictEqual((await t.get('/desks/hosting/2026-10-12.json')).json().post.authorship.reviewed, true);
        assert.strictEqual(await desks.editorSweep(), 0, 'nothing reviewed twice');
    });

    await check('one post\'s failed review never holds the others: asked again an hour later with a new key, rejected after three tries', async () => {
        const db = t.ctx.store.db;
        // Each sweep gets a new worker backed by the same database.
        const restart = () => require('../server/desks/desks').createDesks({ config: t.ctx.config, store: t.ctx.store });
        const ids = (await db.many("SELECT id FROM blog_desk_posts WHERE review_decision = 'approved'")).map((r) => r.id);
        // Asking again from scratch: a fresh OpenVibe.AI too, or the keys already answered would only replay those runs.
        const again = () => { freshAi(); return db.query('UPDATE blog_desk_posts SET review_decision = NULL, review_note = NULL, reviewed_at = NULL WHERE id = ANY($1::text[])', [ids]); };
        await again();
        assert.ok(ids.length >= 1, 'an approved digest to ask again');
        const askedFor = (from) => reviews.slice(from).map((r) => [r.target && r.target.id, r.idempotency_key]);
        // Every first try fails for the post: the sweep goes on past each one (it used to stop at the first).
        review = 'invalid-first';
        let from = reviews.length;
        const parallel = await Promise.all([restart().editorSweep({ limit: 10 }), restart().editorSweep({ limit: 10 })]);
        assert.deepStrictEqual(parallel, [0, 0]);
        assert.deepStrictEqual(askedFor(from).map((x) => x[0]).sort(), [...ids].sort(), 'each asked once in one sweep');
        assert.ok(askedFor(from).every(([id, key]) => key === `blog.desk-review:${id}`));
        from = reviews.length;
        assert.strictEqual(await restart().editorSweep({ limit: 10 }), 0);
        assert.strictEqual(reviews.length, from, 'not again within the hour');
        t.clock.advance(61 * 60_000);
        await db.query("UPDATE blog_desk_posts SET review_claim_id = 'crashed', review_not_before = $2 WHERE id = $1", [ids[0], t.ctx.store.now() + 5 * 60_000]);
        assert.strictEqual(await restart().editorSweep({ limit: 10 }), ids.length - 1, 'others proceed while a claim is live');
        t.clock.advance(6 * 60_000);
        assert.strictEqual(await restart().editorSweep({ limit: 10 }), 1, 'a crashed worker’s lease expires without consuming a try');
        assert.strictEqual(askedFor(from).length, ids.length);
        assert.ok((await db.many('SELECT review_decision FROM blog_desk_posts WHERE id = ANY($1::text[])', [ids])).every((r) => r.review_decision === 'approved'));
        assert.ok(askedFor(from).every(([id, key]) => key === `blog.desk-review:${id}:r1`), 'with a new key: the old one only ever returns the failed run');
        // A post whose review keeps failing is recorded as the editor's rejection after three tries, and stays noindex.
        await again();
        review = 'invalid';
        await restart().editorSweep({ limit: 10 });
        t.clock.advance(61 * 60_000);
        await restart().editorSweep({ limit: 10 });
        t.clock.advance(61 * 60_000);
        from = reviews.length;
        await restart().editorSweep({ limit: 10 });
        assert.ok(askedFor(from).every(([, key]) => /:r2$/.test(key)), 'the third try');
        const rows = await db.many('SELECT review_decision, review_note FROM blog_desk_posts WHERE id = ANY($1::text[])', [ids]);
        assert.ok(rows.every((r) => r.review_decision === 'rejected' && /could not finish a review of this post \(3 tries\)/.test(r.review_note)), JSON.stringify(rows));
        // OpenVibe.AI itself down still ends the tick at its first post.
        await again();
        review = 'down';
        from = reviews.length;
        await desks.editorSweep({ limit: 10 });
        assert.strictEqual(reviews.length - from, 1, 'one ask, then the tick ends');
        review = 'approve';
        t.clock.advance(61 * 60_000);
        await desks.editorSweep({ limit: 10 });
    });

    await check('staff hide a post and show it again; a member cannot', async () => {
        const denied = await t.get('/desks/news/2026-10-14/hide', { as: kim, form: { _csrf: t.csrf(kim), reason: 'no' } });
        assert.strictEqual(denied.status, 403);
        const hid = await t.get('/desks/news/2026-10-14/hide', { as: boss, form: { _csrf: t.csrf(boss), reason: 'Wrong numbers' } });
        assert.strictEqual(hid.status, 303);
        assert.strictEqual((await t.get('/desks/news/2026-10-14')).status, 404);
        const staffView = await t.get('/desks/news/2026-10-14', { as: boss });
        assert.ok(staffView.text.includes('Hidden: Wrong numbers') && staffView.text.includes('Show it again'));
        assert.ok(!(await t.get('/desks/news/feed.xml')).text.includes('Recalls and releases'));
        await t.get('/desks/news/2026-10-14/show', { as: boss, form: { _csrf: t.csrf(boss) } });
        assert.strictEqual((await t.get('/desks/news/2026-10-14')).status, 200);
    });

    await check('a review answer that comes back after a staff hide is not kept, even once the digest is shown again', async () => {
        const db = t.ctx.store.db;
        const page = '/desks/hosting/2026-10-12';
        const { id } = await db.maybe("SELECT id FROM blog_desk_posts WHERE desk = 'hosting' AND slug = '2026-10-12'");
        const unreviewed = () => db.query(`UPDATE blog_desk_posts SET review_decision = NULL, review_note = NULL, reviewed_at = NULL,
            review_failures = 0, review_not_before = 0, review_claim_id = NULL WHERE id = $1`, [id]);
        const staff = (action) => t.get(`${page}/${action}`, { as: boss, form: { _csrf: t.csrf(boss), reason: 'Checking it' } });
        // A worker whose review run answers only after staff act on the post (the answer is an approval).
        const inFlight = (during) => require('../server/desks/desks').createDesks({ config: t.ctx.config, store: t.ctx.store, log: { log() {}, info() {}, warn() {}, error() {} },
            fetchImpl: async (url, init) => {
                const res = await fetch(url, init);
                if (init && init.method === 'POST' && String(url).startsWith(`${ai.url}/api/v1/runs`) && /publishing\.review_cited/.test(String(init.body || ''))) await during();
                return res;
            } });
        const state = () => db.maybe('SELECT status, review_decision, review_claim_id FROM blog_desk_posts WHERE id = $1', [id]);
        review = 'approve';

        // Hidden while the run is out: nothing is saved and the claim is let go.
        await unreviewed();
        let from = reviews.length;
        assert.strictEqual(await inFlight(() => staff('hide')).editorSweep({ limit: 10 }), 0);
        assert.strictEqual(reviews.length - from, 1, 'the run was asked');
        assert.deepStrictEqual(await state(), { status: 'hidden', review_decision: null, review_claim_id: null });
        await staff('show');
        assert.strictEqual((await state()).review_decision, null, 'shown again: no verdict carried over');
        assert.match((await t.get(page)).headers.get('x-robots-tag') || '', /noindex/, 'shown again: not indexed on the old answer');

        // Hidden and shown again before the run answers: the answer is still not kept.
        await unreviewed();
        t.clock.advance(6 * 60_000);
        from = reviews.length;
        assert.strictEqual(await inFlight(async () => { await staff('hide'); await staff('show'); }).editorSweep({ limit: 10 }), 0);
        assert.strictEqual(reviews.length - from, 1);
        const beforeHide = reviews[reviews.length - 1];
        assert.deepStrictEqual(await state(), { status: 'published', review_decision: null, review_claim_id: null });
        assert.match((await t.get(page)).headers.get('x-robots-tag') || '', /noindex/);

        // The next review is a new run under a new key, not the pre-hide approval replayed or served again from OpenVibe.AI's
        // answer cache (same text, same target, a new key): this time the editor rejects it.
        review = 'reject';
        assert.strictEqual(await desks.editorSweep({ limit: 10 }), 0, 'not while the old lease runs');
        t.clock.advance(6 * 60_000);
        from = reviews.length;
        const replays = replayed.length;
        const hits = cacheHits.length;
        assert.strictEqual(await desks.editorSweep({ limit: 10 }), 1);
        const afterHide = reviews.slice(from);
        assert.strictEqual(afterHide.length, 1);
        assert.notStrictEqual(afterHide[0].idempotency_key, beforeHide.idempotency_key, 'the hide moved the key on');
        assert.deepStrictEqual(afterHide[0].input, beforeHide.input, 'the same text is asked about');
        assert.notStrictEqual(afterHide[0].target.id, beforeHide.target.id, 'under a target of its own round, so the answer cache cannot match it');
        assert.strictEqual(replayed.length, replays, 'OpenVibe.AI ran it afresh');
        assert.strictEqual(cacheHits.length, hits, 'not from the cached pre-hide approval');
        assert.strictEqual((await state()).review_decision, 'rejected', 'the fresh verdict, not the one asked before the hide');
        assert.match((await t.get(page)).headers.get('x-robots-tag') || '', /noindex/, 'not indexed on the pre-hide approval');

        // An ordinary worker restart keeps the key: a crashed worker's run is the one the next worker gets back.
        await unreviewed();
        freshAi();
        review = 'approve';
        let crashed = null;
        from = reviews.length;
        await inFlight(async () => { crashed = await db.maybe('SELECT review_claim_id FROM blog_desk_posts WHERE id = $1', [id]); throw new Error('worker stopped'); })
            .editorSweep({ limit: 10 }).catch(() => {});
        // The worker died mid-run: put back the claim it held, which a real crash leaves behind until its lease ends.
        await db.query('UPDATE blog_desk_posts SET review_claim_id = $2, review_not_before = $3 WHERE id = $1', [id, crashed.review_claim_id, t.ctx.store.now() + 5 * 60_000]);
        assert.strictEqual(await desks.editorSweep({ limit: 10 }), 0, 'not while the dead worker\'s lease runs');
        t.clock.advance(6 * 60_000);
        assert.strictEqual(await desks.editorSweep({ limit: 10 }), 1);
        const keys = reviews.slice(from).map((r) => r.idempotency_key);
        assert.deepStrictEqual([keys.length, keys[0] === keys[1], replayed[replayed.length - 1] === keys[1]], [2, true, true], 'the same key, replayed');
        assert.strictEqual((await state()).review_decision, 'approved');
        assert.strictEqual((await t.get(page)).headers.get('x-robots-tag'), null, 'recorded as before');
    });

    await t.close();
    await ai.close();
    await sources.close();
    done();
})();
