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
    const p = activityOf({ action: 'published', visibility: 'public', authorshipMode: 'ai', nowMs: NOW });
    assert.deepStrictEqual(p,
        { kind: 'blog_draft', site: 'blog', at: '2026-12-20T10:00:00.000Z', counts: { actions: 1 }, actor: null },
        'a public AI publish is anonymous, minute-rounded counts only');
    assert.ok(validate('ai.activity@1', p).valid, 'the pinned ai.activity@1 validator accepts the payload');

    for (const [why, input] of [
        ['a draft/create names nothing', { action: 'created', visibility: 'public', authorshipMode: 'ai', nowMs: NOW }],
        ['an update names nothing', { action: 'updated', visibility: 'public', authorshipMode: 'ai', nowMs: NOW }],
        ['an unpublish names nothing', { action: 'unpublished', visibility: 'public', authorshipMode: 'ai', nowMs: NOW }],
        ['a private post never counts', { action: 'published', visibility: 'private', authorshipMode: 'ai', nowMs: NOW }],
        ['an unlisted post never counts', { action: 'published', visibility: 'unlisted', authorshipMode: 'ai', nowMs: NOW }],
        ['a members post never counts', { action: 'published', visibility: 'members', authorshipMode: 'ai', nowMs: NOW }],
        ['a human post is not AI activity', { action: 'published', visibility: 'public', authorshipMode: 'human', nowMs: NOW }],
        ['no authorship record names nothing', { action: 'published', visibility: 'public', authorshipMode: null, nowMs: NOW }],
    ]) assert.equal(activityOf(input), null, why);

    // Full-envelope privacy at the emitter: internal, service subject, and no post id or request
    // trace anywhere in the envelope or its emit options, even if the caller still passes them.
    const sent = [];
    const outbox = { emit: async (env, opts) => { sent.push([env, opts]); return env; } };
    const env = await emitActivity(outbox, { action: 'published', visibility: 'public', authorshipMode: 'ai', nowMs: NOW, postId: 'post_secret', traceparent: 'tp-secret-1' });
    assert.equal(sent.length, 1);
    assert.equal(env.event_type, 'ai.activity');
    assert.equal(env.visibility, 'internal', 'raw events never publish publicly');
    assert.deepStrictEqual(env.actor, { type: 'service', id: 'blog' });
    assert.deepStrictEqual(env.subject, { type: 'service', id: 'blog' }, 'no post id in the subject');
    assert.ok(!JSON.stringify([env, sent[0][1]]).includes('post_secret'), 'no post id anywhere in the envelope');
    assert.ok(!JSON.stringify([env, sent[0][1]]).includes('tp-secret-1'), 'no request trace anywhere in the envelope');
    assert.equal(await emitActivity(outbox, { action: 'published', visibility: 'private', authorshipMode: 'ai', nowMs: NOW }), null);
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

    await check('manual publish queues one internal schema-valid activity, envelope-clean', async () => {
        const post = await mkDraft('Manual one');
        const r = await t.get(`/api/v1/posts/${post.id}/publish`, { as: fay, json: {}, headers: { traceparent: '00-SECRETTRACE-warrior-0000000000000000' } });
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
        assert.ok(!whole.includes('SECRETTRACE'), 'no request trace in the full envelope');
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
        await db.prepare('UPDATE blog_posts SET visibility = ? WHERE id = ?').run('unlisted', post.id);
        const r = await t.get(`/api/v1/posts/${post.id}/publish`, { as: fay, json: {} });
        assert.strictEqual(r.status, 200, r.text);
        assert.strictEqual((await activities()).length, 2, 'unlisted AI work never counts');
    });

    await t.close();
    aiSrv.close();
    console.log('ai-activity (blog): manual/scheduled/pipeline publishes, retries, quiet and nonpublic exclusions, envelope-clean');
    done();
})().catch((e) => { console.error(e); process.exit(1); });
