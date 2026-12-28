'use strict';
/**
 * "Write a draft from the notes" writes one draft from them however often it is asked (12-24): the notes are claimed
 * before the AI is asked, so a second click or a retry at the same time asks for no second run and makes no second
 * post; a run that fails gives the notes back; a claim a stopped process left frees them again after its lease; and a
 * run that comes back after its claim was taken over leaves no post.
 */
const assert = require('assert');
const http = require('http');
const { boot, check, done, makeClock } = require('./helpers/boot');
const { createNotes } = require('../server/domain/notes');

const RUN = 'run_01JAB2C3D4E5F6G7H8J9K0MNPQ';
const LONG = Array.from({ length: 120 }, (_, i) => `word${i}`).join(' ');

(async () => {
    const asked = [];
    const held = [];
    let holdNext = 0;
    let failNext = false;
    const aiSrv = await new Promise((r) => { const s = http.createServer((req, res) => {
        let b = ''; req.on('data', (c) => { b += c; }); req.on('end', async () => {
            const json = (st, o) => { res.writeHead(st, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
            if (req.method === 'POST' && req.url.startsWith('/api/v1/runs')) {
                asked.push(JSON.parse(b));
                if (holdNext > 0) { holdNext--; await new Promise((go) => held.push(go)); }
                if (failNext) { failNext = false; return json(201, { run: { id: RUN, status: 'failed', error: { code: 'ai.provider_failed', message: 'The writer failed' } } }); }
                return json(201, { run: { id: RUN, status: 'succeeded', workflow: { key: 'blog.draft_post', version: 3 }, synthetic: false, provenance: { model: 'm-1' },
                    output: { title: 'The arm waves back now', dek: 'And it follows faces', body_markdown: `## It waves back\n\n${LONG}`, tags: ['robot'], citations: [], gaps: [] } } });
            }
            if (req.url.startsWith(`/api/v1/runs/${RUN}/citations`)) return json(200, { citations: [] });
            json(404, {});
        });
    }).listen(0, '127.0.0.1', () => r(s)); });

    const clock = makeClock();
    const t = await boot({ clock, limitsNow: clock.now, env: { OV_AI_INTERNAL_URL: `http://127.0.0.1:${aiSrv.address().port}` } });
    const maticus = t.network.addUser('maticus', { display_name: 'Maticus' });
    await t.get('/api/v1/blogs', { as: maticus, json: {} });
    const db = t.ctx.store.db;
    const { CLAIM_LEASE } = createNotes({ store: t.ctx.store, access: t.ctx.access, aiDrafts: t.ctx.aiDrafts });
    const feed = async (notes) => { const r = await t.get('/api/v1/blogs/maticus/notes', { as: maticus, json: { notes } }); assert.strictEqual(r.status, 201, r.text); return r.json().notes; };
    // Each step is its own minute for the AI drafts' rate limit; the claims' lease runs on the real clock.
    const draft = () => t.get('/api/v1/blogs/maticus/notes/draft', { as: maticus, json: {} });
    const unused = async () => (await t.get('/api/v1/blogs/maticus/notes', { as: maticus })).json().notes;
    const posts = async () => Number((await db.prepare('SELECT COUNT(*) AS n FROM blog_posts').get()).n);
    const waitHeld = async (n) => { const until = Date.now() + 10000; while (held.length < n) { if (Date.now() > until) throw new Error(`${n} runs never started`); await new Promise((r) => setTimeout(r, 10)); } };

    await check('two requests at once: one AI run, one draft; the second is told a draft is being written', async () => {
        await feed(['The arm waves back now', 'It follows faces too']);
        const before = { asked: asked.length, posts: await posts() };
        holdNext = 1;
        const first = draft();
        await waitHeld(1);
        assert.deepStrictEqual(await unused(), [], 'the notes being written about are not offered again');
        const second = await draft();
        assert.strictEqual(second.status, 409, second.text);
        assert.strictEqual(second.json().code, 'notes.drafting');
        held.shift()();
        const r = await first;
        assert.strictEqual(r.status, 201, r.text);
        assert.strictEqual(asked.length - before.asked, 1, 'one AI run');
        assert.strictEqual(await posts() - before.posts, 1, 'one draft');
        const all = (await t.get('/api/v1/blogs/maticus/notes?all=1', { as: maticus })).json().notes;
        assert.ok(all.every((n) => n.used_post_id === r.json().post.id), 'the notes name the post');
    });

    await check('a repeat while 50 of 51 notes are being written is 409, and note 51 stays queued for the next draft', async () => {
        clock.advance(61000);
        const kept = [];
        for (const n of [20, 20, 11]) kept.push(...await feed(Array.from({ length: n }, (_, i) => `Batch note ${kept.length + i + 1}`)));
        assert.strictEqual(kept.length, 51);
        const before = { asked: asked.length, posts: await posts() };
        holdNext = 1;
        const first = draft();
        await waitHeld(1);
        const second = await draft();
        assert.strictEqual(second.status, 409, second.text);
        assert.strictEqual(second.json().code, 'notes.drafting');
        assert.strictEqual(asked.length - before.asked, 1, 'the repeat asked for no second run');
        assert.deepStrictEqual((await unused()).map((n) => n.id), [kept[50].id], 'note 51 is still waiting');
        held.shift()();
        const r = await first;
        assert.strictEqual(r.status, 201, r.text);
        assert.deepStrictEqual(r.json().used, kept.slice(0, 50).map((n) => n.id));
        assert.strictEqual(await posts() - before.posts, 1, 'one draft');
        assert.deepStrictEqual((await unused()).map((n) => n.id), [kept[50].id], 'note 51 is still unused after the first draft');
        const next = await draft();
        assert.strictEqual(next.status, 201, next.text);
        assert.deepStrictEqual(next.json().used, [kept[50].id], 'the next draft writes from note 51');
    });

    await check('a run that fails gives the notes back for the next try', async () => {
        clock.advance(61000);
        const kept = await feed(['Treads hold on gravel']);
        const before = await posts();
        failNext = true;
        const r = await draft();
        assert.ok(r.status >= 400, r.text);
        assert.strictEqual(await posts(), before);
        assert.deepStrictEqual((await unused()).map((n) => n.id), kept.map((n) => n.id));
        const again = await draft();
        assert.strictEqual(again.status, 201, again.text);
        assert.deepStrictEqual(again.json().used, kept.map((n) => n.id));
    });

    await check('a claim a stopped process left frees its notes after the lease, not before', async () => {
        clock.advance(61000);
        const kept = await feed(['Battery lasts four hours']);
        await db.prepare('UPDATE blog_notes SET used_post_id = ?, used_at = ? WHERE id = ?').run('pending:left-by-a-restart', Date.now(), kept[0].id);
        assert.deepStrictEqual(await unused(), []);
        assert.strictEqual((await draft()).json().code, 'notes.drafting', 'a live claim is a draft being written');
        await db.prepare('UPDATE blog_notes SET used_at = ? WHERE id = ?').run(Date.now() - CLAIM_LEASE - 1000, kept[0].id);
        const listed = await unused();
        assert.deepStrictEqual(listed.map((n) => [n.id, n.used_post_id]), [[kept[0].id, null]]);
        const r = await draft();
        assert.strictEqual(r.status, 201, r.text);
        assert.deepStrictEqual(r.json().used, [kept[0].id]);
    });

    await check('a run that comes back after its claim was taken over leaves no post', async () => {
        clock.advance(61000);
        const kept = await feed(['The head turns faster']);
        holdNext = 1;
        const late = draft();
        await waitHeld(1);
        // Its claim outlived the lease (as if its process had stopped); another request takes the notes.
        await db.prepare("UPDATE blog_notes SET used_at = ? WHERE id = ? AND used_post_id LIKE 'pending:%'").run(Date.now() - CLAIM_LEASE - 1000, kept[0].id);
        const won = await draft();
        assert.strictEqual(won.status, 201, won.text);
        const count = await posts();
        held.shift()();
        const r = await late;
        assert.strictEqual(r.status, 409, r.text);
        assert.strictEqual(await posts(), count, 'no second post');
        const row = await db.prepare('SELECT used_post_id FROM blog_notes WHERE id = ?').get(kept[0].id);
        assert.strictEqual(row.used_post_id, won.json().post.id, 'the note keeps the post that was made');
    });

    await check('pending-notes-reserve-capacity: notes held by a draft still count toward the 200, and a refusal leaves 200', async () => {
        clock.advance(61000);
        const { MAX_UNUSED } = createNotes({ store: t.ctx.store, access: t.ctx.access, aiDrafts: t.ctx.aiDrafts });
        const free = async () => Number((await db.prepare("SELECT COUNT(*) AS n FROM blog_notes WHERE used_post_id IS NULL OR used_post_id LIKE 'pending:%'").get()).n);
        assert.strictEqual(await free(), 0, 'the earlier steps used their notes');
        for (let i = 0; i < MAX_UNUSED / 20; i++) await feed(Array.from({ length: 20 }, (_, j) => `Note ${i * 20 + j}`));
        assert.strictEqual(await free(), MAX_UNUSED);
        const full = await t.get('/api/v1/blogs/maticus/notes', { as: maticus, json: { notes: ['One too many'] } });
        assert.strictEqual(full.status, 409, full.text);
        holdNext = 1;
        failNext = true;
        const refused = draft();
        await waitHeld(1);
        const open = Number((await db.prepare('SELECT COUNT(*) AS n FROM blog_notes WHERE used_post_id IS NULL').get()).n);
        assert.strictEqual(open, MAX_UNUSED - 50, 'the draft holds 50 of them');
        assert.ok((await unused()).every((n) => n.used_post_id === null), 'only notes nobody holds are listed');
        const r = await t.get('/api/v1/blogs/maticus/notes', { as: maticus, json: { notes: ['Added while a draft holds 50'] } });
        assert.strictEqual(r.status, 409, r.text);
        assert.strictEqual(r.json().code, 'notes.full');
        held.shift()();
        assert.ok((await refused).status >= 400, 'the run was refused');
        assert.strictEqual(await free(), MAX_UNUSED, 'the refused draft gave back its 50 and nothing went past the limit');
    });

    holdNext = 0; for (const go of held.splice(0)) go();   // nothing left waiting when a step failed
    aiSrv.close();
    await done(t);
})();
