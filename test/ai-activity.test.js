'use strict';
// Item 172 (Blog producer): publishing an AI-authored post to the public queues one anonymous
// INTERNAL raw ai.activity (pinned ai.activity@1: kind blog_draft, counts.actions — never an
// author, blog, post id, title or request trace). Raw events never publish publicly: Network's
// consumer rolls them into cohort-floored aggregates. Drafts, private/unlisted/members posts,
// human posts, quiet backdated publishes and other transitions queue none. Delivery is tested
// through the real publish paths (manual, scheduled, pipeline) against the real outbox.
const assert = require('assert');
const http = require('http');
const { activityOf, emitActivity } = require('../server/domain/ai-activity');
const { validate } = require('openvibe-contracts');
const { boot, check, done } = require('./helpers/boot');

const NOW = Date.parse('2026-12-20T10:00:37.123Z');
const RUN = 'run_01JAB2C3D4E5F6G7H8J9K0MNPQ';
const LONG = Array.from({ length: 120 }, (_, i) => `word${i}`).join(' ');

(async () => {
    const enters = { before: { state: 'draft', visibility: 'public' }, after: { state: 'published', visibility: 'public' }, blogStatus: 'active', authorshipMode: 'ai', nowMs: NOW };
    const p = activityOf(enters);
    assert.deepStrictEqual(p,
        { kind: 'blog_draft', site: 'blog', at: '2026-12-20T10:00:00.000Z', counts: { actions: 1 }, actor: null },
        'entering published+public is anonymous, minute-rounded counts only');
    assert.ok(validate('ai.activity@1', p).valid, 'the pinned ai.activity@1 validator accepts the payload');
    assert.ok(activityOf({ ...enters, authorshipMode: 'hybrid' }), 'a hybrid (person-edited AI) post counts');
    assert.ok(activityOf({ ...enters, before: { state: 'published', visibility: 'unlisted' } }), 'making an unlisted published post public counts');

    for (const [why, input] of [
        ['already public names nothing again', { ...enters, before: { state: 'published', visibility: 'public' } }],
        ['a suspended blog never counts', { ...enters, blogStatus: 'suspended' }],
        ['quiet names nothing', { ...enters, quiet: true }],
        ['a private post never counts', { ...enters, after: { state: 'published', visibility: 'private' } }],
        ['an unlisted post never counts', { ...enters, after: { state: 'published', visibility: 'unlisted' } }],
        ['a members post never counts', { ...enters, after: { state: 'published', visibility: 'members' } }],
        ['a draft never counts', { ...enters, after: { state: 'draft', visibility: 'public' } }],
        ['a human post is not AI activity', { ...enters, authorshipMode: 'human' }],
        ['an imported post is not AI activity', { ...enters, authorshipMode: 'imported' }],
        ['no authorship record names nothing', { ...enters, authorshipMode: null }],
    ]) assert.equal(activityOf(input), null, why);

    // Full-envelope privacy + durable receipt at the emitter: internal, service subject, its own
    // preset trace_id (the SDK would otherwise stamp the publication batch's trace onto this row),
    // no post id anywhere, and a second emission for the same post is receipt-blocked.
    const sent = [];
    let claimedRow = { post_id: 'post_secret' };
    const fakeStore = {
        tx: async (fn) => fn(),
        db: { prepare: () => ({ get: () => claimedRow, run: () => ({}) }) },
    };
    const outbox = { emit: async (env, opts) => { sent.push([env, opts]); return { ...env, event_id: 'evt_test123' }; } };
    const env = await emitActivity(outbox, fakeStore, { ...enters, postId: 'post_secret', traceparent: 'tp-secret-1' });
    assert.equal(sent.length, 1);
    assert.equal(env.event_type, 'ai.activity');
    assert.equal(env.visibility, 'internal', 'raw events never publish publicly');
    assert.deepStrictEqual(env.actor, { type: 'service', id: 'blog' });
    assert.deepStrictEqual(env.subject, { type: 'service', id: 'blog' }, 'no post id in the subject');
    assert.match(env.trace_id, /^[0-9a-f]{32}$/, 'the envelope carries its own preset trace_id');
    assert.ok(!JSON.stringify([env, sent[0][1]]).includes('post_secret'), 'no post id anywhere in the envelope');
    assert.ok(!JSON.stringify([env, sent[0][1]]).includes('tp-secret-1'), 'no caller trace anywhere in the envelope');
    claimedRow = undefined;
    assert.equal(await emitActivity(outbox, fakeStore, { ...enters, postId: 'post_secret' }), null, 'the durable receipt blocks a second emission');
    assert.equal(sent.length, 1, 'a receipted post queues nothing more');
    assert.equal(await emitActivity(outbox, fakeStore, { ...enters, after: { state: 'published', visibility: 'private' }, postId: 'post_secret' }), null);
    assert.equal(sent.length, 1, 'the private publish queued nothing');

    // Actual delivery through the publish paths, against the real outbox rows.
    const aiSrv = await new Promise((r) => { const s = http.createServer((req, res) => {
        let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => {
            const json = (st, o) => { res.writeHead(st, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
            if (req.method === 'POST' && req.url.startsWith('/api/v1/runs')) {
                return json(201, { run: { id: RUN, status: 'succeeded', workflow: { key: 'blog.draft_post', version: 3 }, synthetic: false, provenance: { model: 'm-1' },
                    output: { title: 'Why we self-host', dek: 'Owning the stack', body_markdown: `## Why\n\n${LONG}`, tags: ['hosting'], citations: [], gaps: [] } } });
            }
            if (req.url === `/api/v1/runs/${RUN}/citations`) return json(200, { citations: [] });
            json(404, {});
        });
    }).listen(0, '127.0.0.1', () => r(s)); });

    const t = await boot({ env: { OV_AI_INTERNAL_URL: `http://127.0.0.1:${aiSrv.address().port}` } });
    const fay = t.network.addUser('fay', { display_name: 'Fay' });
    await t.get('/api/v1/blogs', { as: fay, json: {} });
    const db = t.ctx.store.db;
    const mkDraft = async (topic) => {
        const r = await t.get('/api/v1/blogs/fay/posts/ai-draft', { as: fay, json: { topic } });
        assert.strictEqual(r.status, 201, r.text);
        const post = r.json().post;
        const review = await t.get(`/api/v1/posts/${post.id}/reviews`, { as: fay, json: { revision: 1, decision: 'approved', note: 'Checked' } });
        assert.ok([200, 201].includes(review.status), `review: ${review.status} ${review.text.slice(0, 200)}`);
        return post;
    };
    const activities = () => t.events('ai.activity');

    let manualPost = null;
    let unlistedPost = null;
    await check('manual publish queues one internal schema-valid activity, envelope-clean', async () => {
        const post = await mkDraft('Manual one');
        manualPost = post;
        const r = await t.get(`/api/v1/posts/${post.id}/publish`, { as: fay, json: {}, headers: { traceparent: '00-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-bbbbbbbbbbbbbbbb-01' } });
        assert.strictEqual(r.status, 200, r.text);
        const acts = await activities();
        assert.strictEqual(acts.length, 1, 'exactly one activity event');
        const ev = acts[0];
        assert.strictEqual(ev.visibility, 'internal');
        assert.deepStrictEqual(ev.payload, { kind: 'blog_draft', site: 'blog', at: ev.payload.at, counts: { actions: 1 }, actor: null });
        assert.ok(/T\d\d:\d\d:00(\.000)?Z$/.test(ev.payload.at), `minute-rounded: ${ev.payload.at}`);
        assert.ok(validate('ai.activity@1', ev.payload).valid, 'queued payload passes the pinned validator');
        assert.deepStrictEqual(ev.subject, { type: 'service', id: 'blog' });
        const whole = JSON.stringify(ev);
        assert.ok(!whole.includes(post.id), 'no post id in the full envelope');
        assert.ok(!whole.includes('Why we self-host'), 'no title in the full envelope');
        assert.ok(!whole.includes('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'), 'no request trace in the full envelope');
        assert.match(ev.trace_id, /^[0-9a-f]{32}$/, 'the stored envelope carries its own trace_id');
        assert.notStrictEqual(ev.trace_id, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'the publication batch trace was not copied onto the raw activity');
        const receipt = await db.prepare('SELECT * FROM ai_activity_receipts WHERE post_id = ?').get(post.id);
        assert.ok(receipt && receipt.event_id === ev.event_id, 'the durable receipt links this post to the emitted event (private reference)');
        // Retry: publishing the same revision again changes nothing and queues nothing more.
        const again = await t.get(`/api/v1/posts/${post.id}/publish`, { as: fay, json: {} });
        assert.strictEqual(again.status, 200, again.text);
        assert.strictEqual((await activities()).length, 1, 'a publish retry queues no second activity');
    });

    await check('scheduled publish queues its activity when the worker runs it', async () => {
        const post = await mkDraft('Scheduled one');
        const when = new Date(t.clock.now() + 10 * 60 * 1000).toISOString();
        const s = await t.get(`/api/v1/posts/${post.id}/schedule`, { as: fay, json: { at: when } });
        assert.strictEqual(s.status, 201, s.text);
        assert.strictEqual((await activities()).length, 1, 'nothing queues before the hour');
        t.clock.advance(11 * 60 * 1000);
        const ran = await t.ctx.worker.scheduleTick();
        assert.strictEqual(ran.done.length, 1, 'the scheduled publish ran');
        const acts = await activities();
        assert.strictEqual(acts.length, 2, 'the scheduled public AI publish counts once');
        assert.ok(validate('ai.activity@1', acts[1].payload).valid);
    });

    await check('a quiet (backdated pipeline) publish queues no activity', async () => {
        const post = await mkDraft('Quiet one');
        const out = await t.ctx.posts.applyPublish(post.id, 1, { kind: 'user', subject: fay.subject }, { at: t.clock.now() - 3 * 86400000 });
        assert.strictEqual(out.changed, true, 'the pipeline publish lands');
        assert.strictEqual((await activities()).length, 2, 'quiet publishes stay out of the hourly counts');
    });

    await check('a nonpublic AI publish queues no activity', async () => {
        const post = await mkDraft('Unlisted one');
        unlistedPost = post;
        await db.prepare('UPDATE blog_posts SET visibility = ? WHERE id = ?').run('unlisted', post.id);
        const r = await t.get(`/api/v1/posts/${post.id}/publish`, { as: fay, json: {} });
        assert.strictEqual(r.status, 200, r.text);
        assert.strictEqual((await activities()).length, 2, 'unlisted AI work never counts');
    });

    await check('republishing counts once: receipt blocks the second publish', async () => {
        const post = manualPost;   // reuse: the ai-draft rate limit allows five a minute
        assert.strictEqual((await t.get(`/api/v1/posts/${post.id}/publish`, { as: fay, json: {} })).status, 200);
        const before = (await activities()).length;
        assert.strictEqual((await t.get(`/api/v1/posts/${post.id}/unpublish`, { as: fay, json: {} })).status, 200);
        assert.strictEqual((await t.get(`/api/v1/posts/${post.id}/publish`, { as: fay, json: {} })).status, 200);
        assert.strictEqual((await activities()).length, before, 'unpublish + republish queued no second activity');
        assert.strictEqual((await db.prepare('SELECT COUNT(*) AS n FROM ai_activity_receipts WHERE post_id = ?').get(post.id)).n, 1, 'exactly one durable receipt');
    });

    await check('making an unlisted published post public counts once (editor/share convergence)', async () => {
        const post = unlistedPost;   // already published unlisted by the nonpublic check (no receipt yet)
        const before = (await activities()).length;
        const upd = await t.get(`/api/v1/posts/${post.id}`, { as: fay, method: 'PATCH', json: { visibility: 'public' } });
        assert.strictEqual(upd.status, 200, upd.text.slice(0, 200));
        assert.strictEqual((await activities()).length, before + 1, 'becoming public counted exactly once across editor and share paths');
    });

    await check('the due scheduled path rechecks blog status: a suspended blog queues nothing', async () => {
        const post = await mkDraft('Suspended one');
        const when = new Date(t.clock.now() + 10 * 60 * 1000).toISOString();
        assert.strictEqual((await t.get(`/api/v1/posts/${post.id}/schedule`, { as: fay, json: { at: when } })).status, 201);
        const before = (await activities()).length;
        await db.prepare("UPDATE blogs SET status = 'suspended' WHERE handle = 'fay'").run();
        t.clock.advance(11 * 60 * 1000);
        await t.ctx.worker.scheduleTick();
        assert.strictEqual((await activities()).length, before, 'no activity while the blog is suspended');
        await db.prepare("UPDATE blogs SET status = 'active' WHERE handle = 'fay'").run();
    });

    await t.close();
    aiSrv.close();
    console.log('ai-activity (blog): manual/scheduled/pipeline publishes, retries, quiet and nonpublic exclusions, envelope-clean');
    done();
})().catch((e) => { console.error(e); process.exit(1); });
