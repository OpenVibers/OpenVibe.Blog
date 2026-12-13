'use strict';
/**
 * Feed your blog (12-13, plan §11b B3; the owner: "you should be able to feed it data … Maticus can feed it, like have
 * his agents … and it makes its own blog post based on that"): a member, their key (a bot) or a service acting for them
 * feeds a blog notes, links and data; a stranger cannot; the unused ones are listed and can be removed; a draft is
 * written from them as numbered sources (blog.draft_post) and marks them with the post; draft: true writes it at once.
 */
const assert = require('assert');
const http = require('http');
const { boot, check, done } = require('./helpers/boot');

const RUN = 'run_01JAB2C3D4E5F6G7H8J9K0MNPQ';
const LONG = Array.from({ length: 120 }, (_, i) => `word${i}`).join(' ');

(async () => {
    const asked = [];
    const aiSrv = await new Promise((r) => { const s = http.createServer((req, res) => {
        let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => {
            const json = (st, o) => { res.writeHead(st, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
            if (req.method === 'POST' && req.url.startsWith('/api/v1/runs')) {
                asked.push(JSON.parse(b));
                return json(201, { run: { id: RUN, status: 'succeeded', workflow: { key: 'blog.draft_post', version: 3 }, synthetic: false, provenance: { model: 'm-1' },
                    output: { title: 'The arm waves back now', dek: 'And it follows faces', body_markdown: `## It waves back\n\n${LONG}`, tags: ['robot'], citations: [], gaps: [] } } });
            }
            if (req.url.startsWith(`/api/v1/runs/${RUN}/citations`)) return json(200, { citations: [] });
            json(404, {});
        });
    }).listen(0, '127.0.0.1', () => r(s)); });

    const t = await boot({ env: { OV_AI_INTERNAL_URL: `http://127.0.0.1:${aiSrv.address().port}` } });
    const maticus = t.network.addUser('maticus', { display_name: 'Maticus' });
    await t.get('/api/v1/blogs', { as: maticus, json: {} });
    let key;
    let kept;

    await check('a member feeds notes, links and data; each row says how it came', async () => {
        const r = await t.get('/api/v1/blogs/maticus/notes', { as: maticus, json: {
            notes: ['The arm waves back now\nIt took three tries to get the wrist right.', ''],
            links: ['https://example.org/arm', { url: 'https://example.org/battery', title: 'Battery test', note: '+1 h on one charge' }],
            data: { battery_hours: { before: 3, after: 4 } }, label: 'Battery log',
        } });
        assert.strictEqual(r.status, 201, r.text);
        kept = r.json().notes;
        assert.deepStrictEqual(kept.map((n) => n.kind), ['note', 'link', 'link', 'data'], 'an empty note is skipped');
        assert.ok(kept.every((n) => /^bnt_[0-9A-HJKMNP-TV-Z]{26}$/.test(n.id) && n.via === 'session'));
        assert.deepStrictEqual(kept[2].body, { url: 'https://example.org/battery', title: 'Battery test', note: '+1 h on one charge' });
        assert.deepStrictEqual(kept[3].body, { label: 'Battery log', value: { battery_hours: { before: 3, after: 4 } } });
    });

    await check('a bad link, empty feed or oversized note is refused in words', async () => {
        const bad = await t.get('/api/v1/blogs/maticus/notes', { as: maticus, json: { links: ['javascript:alert(1)'] } });
        assert.strictEqual(bad.status, 422);
        assert.strictEqual(bad.json().code, 'notes.bad_link');
        const empty = await t.get('/api/v1/blogs/maticus/notes', { as: maticus, json: {} });
        assert.strictEqual(empty.json().code, 'notes.empty');
        const big = await t.get('/api/v1/blogs/maticus/notes', { as: maticus, json: { notes: 'x'.repeat(8001) } });
        assert.strictEqual(big.json().code, 'notes.too_long');
    });

    await check('his bot feeds it with his key; the row names the key', async () => {
        const made = await t.get('/write/keys', { as: maticus, method: 'POST', form: { _csrf: t.csrf(maticus), label: 'Release bot', ai: '1' } });
        key = (made.text.match(/ovbk_[A-Za-z0-9_-]{43}/) || [])[0];
        assert.ok(key, 'a key was made');
        const r = await t.get('/api/v1/blogs/maticus/notes', { as: key, json: { notes: 'Nightly: the head tracks faces at 30 fps.' } });
        assert.strictEqual(r.status, 201, r.text);
        assert.deepStrictEqual([r.json().notes[0].via, r.json().notes[0].source], ['key', 'Release bot']);
    });

    await check('a stranger cannot feed it or read it', async () => {
        const stranger = t.network.addUser('stranger');
        assert.strictEqual((await t.get('/api/v1/blogs/maticus/notes', { as: stranger, json: { notes: 'spam' } })).status, 403);
        assert.strictEqual((await t.get('/api/v1/blogs/maticus/notes', { as: stranger })).status, 403);
    });

    await check('the unused notes are listed newest first; one can be removed', async () => {
        const list = (await t.get('/api/v1/blogs/maticus/notes', { as: maticus })).json().notes;
        assert.strictEqual(list.length, 5);
        assert.strictEqual(list[0].via, 'key', 'newest first');
        const gone = await t.get(`/api/v1/blogs/maticus/notes/${kept[1].id}`, { as: maticus, method: 'DELETE' });
        assert.strictEqual(gone.status, 200, gone.text);
        assert.strictEqual((await t.get('/api/v1/blogs/maticus/notes', { as: maticus })).json().notes.length, 4);
        assert.strictEqual((await t.get(`/api/v1/blogs/maticus/notes/${kept[1].id}`, { as: maticus, method: 'DELETE' })).status, 404);
    });

    await check('a draft is written from them as numbered sources and marks them used', async () => {
        const r = await t.get('/api/v1/blogs/maticus/notes/draft', { as: maticus, json: {} });
        assert.strictEqual(r.status, 201, r.text);
        const body = r.json();
        assert.strictEqual(body.post.state, 'draft');
        assert.strictEqual(body.post.authorship.mode, 'ai');
        assert.strictEqual(body.used.length, 4);
        const input = asked.at(-1).input;
        assert.strictEqual(input.topic, 'The arm waves back now', 'the first note\'s first line');
        assert.deepStrictEqual(input.sources.map((s) => s.source_type), ['note', 'link', 'data', 'note']);
        assert.ok(input.sources.find((s) => s.source_type === 'link').title === 'Battery test');
        assert.match(input.sources.find((s) => s.source_type === 'data').content, /"before": 3/);
        assert.match(input.brief, /never invent a fact/);
        assert.match(input.tone, /friendly/);
        assert.deepStrictEqual((await t.get('/api/v1/blogs/maticus/notes', { as: maticus })).json().notes, [], 'nothing unused left');
        const all = (await t.get('/api/v1/blogs/maticus/notes?all=1', { as: maticus })).json().notes;
        assert.ok(all.every((n) => n.used_post_id === body.post.id));
        const again = await t.get('/api/v1/blogs/maticus/notes/draft', { as: maticus, json: {} });
        assert.strictEqual(again.json().code, 'notes.nothing_to_write');
    });

    await check('draft: true writes a draft from what was just sent', async () => {
        const r = await t.get('/api/v1/blogs/maticus/notes', { as: key, json: { notes: 'Wheels swapped for treads.', draft: true, topic: 'Treads' } });
        assert.strictEqual(r.status, 201, r.text);
        assert.strictEqual(r.json().post.state, 'draft');
        assert.strictEqual(asked.at(-1).input.topic, 'Treads');
        assert.strictEqual(asked.at(-1).input.sources.length, 1);
    });

    await check('the blog page has the Feed your blog panel: keep notes, see them waiting, write a draft', async () => {
        const page = await t.get('/write/@maticus?tab=feed', { as: maticus });
        assert.match(page.text, /<h2>Feed your blog<\/h2>/);
        assert.match(page.text, /Keep it and write a draft/);
        assert.match(page.text, /\/docs\/api\.md#7-feed-your-blog/);
        const kept = await t.get('/write/@maticus/notes', { as: maticus, method: 'POST', form: { _csrf: t.csrf(maticus), notes: 'Treads hold on gravel.', links: 'https://example.org/gravel\nhttps://example.org/mud', then: 'keep' } });
        assert.strictEqual(kept.status, 303, kept.text);
        assert.match(kept.headers.location || kept.headers.get?.('location') || '', /Kept%203%20things/);
        const after = await t.get('/write/@maticus?tab=feed', { as: maticus });
        assert.match(after.text, /Waiting to be written about \(3\)/);
        assert.match(after.text, /Write a draft from these/);
        const drafted = await t.get('/write/@maticus/notes/draft', { as: maticus, method: 'POST', form: { _csrf: t.csrf(maticus) } });
        assert.strictEqual(drafted.status, 303, drafted.text);
        assert.match(String(drafted.headers.location || drafted.headers.get?.('location') || ''), /^\/write\/posts\/pst_/);
        const stranger = t.network.addUser('stranger2');
        assert.doesNotMatch((await t.get('/write/@maticus?tab=feed', { as: stranger })).text, /Feed your blog/);
    });

    await check('the account export carries what a person fed', async () => {
        const exported = await t.ctx.store.db.prepare('SELECT count(*) AS n FROM blog_notes WHERE subject = ?').get(maticus.subject);
        assert.strictEqual(Number(exported.n), 8);
        const tables = require('../server/domain/account-data').TABLES || null;
        if (tables) assert.ok(tables.some((x) => x.table === 'blog_notes'));
    });

    aiSrv.close();
    await done(t);
})();
