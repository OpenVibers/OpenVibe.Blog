'use strict';
/**
 * Blog's ai.activity@1 producer (plan-ai-activity-1217): an AI-generated public post published for the
 * first time emits one consented-shape count event (actor null, UTC minute, no words or ids in the
 * payload); drafts, private/unlisted posts, later revisions and quiet backlog publishes emit nothing.
 */
const assert = require('assert');
const http = require('http');
const contracts = require('openvibe-contracts');
const { boot, check, done } = require('./helpers/boot');
const aiActivity = require('../server/domain/ai-activity');

const RUN = 'run_01JAB2C3D4E5F6G7H8J9K0MNPQ';
const LONG = Array.from({ length: 120 }, (_, i) => `word${i}`).join(' ');
const AI_REV = { meta: { authorship: { mode: 'ai', workflow: { id: 'blog.draft_post', runId: RUN } } } };

(async () => {
    await check('publishedDraft: public, published, first publication, AI mode, not quiet — valid ai.activity@1', () => {
        const payload = aiActivity.publishedDraft({ post: { id: 7, state: 'published', visibility: 'public' }, revision: AI_REV, action: 'published', quiet: false, at: Date.UTC(2026, 11, 19, 15, 43, 27, 456) });
        assert.ok(payload);
        assert.deepStrictEqual(payload.payload, { kind: 'blog_draft', site: 'blog', at: '2026-12-19T15:43:00.000Z', counts: { actions: 1 }, actor: null });
        assert.deepStrictEqual(contracts.validate('ai.activity@1', payload.payload), { valid: true, errors: [] });
        assert.ok(!JSON.stringify(payload.payload).includes('7'), 'no post id in the payload');
        const base = { post: { id: 7, state: 'published', visibility: 'public' }, revision: AI_REV, action: 'published', quiet: false, at: 1000 };
        assert.strictEqual(aiActivity.publishedDraft({ ...base, quiet: true }), null);
        assert.strictEqual(aiActivity.publishedDraft({ ...base, action: 'updated' }), null);
        assert.strictEqual(aiActivity.publishedDraft({ ...base, action: 'unpublished' }), null);
        for (const visibility of ['unlisted', 'members', 'private']) assert.strictEqual(aiActivity.publishedDraft({ ...base, post: { ...base.post, visibility } }), null);
        assert.strictEqual(aiActivity.publishedDraft({ ...base, post: { ...base.post, state: 'draft' } }), null);
        for (const mode of ['human', 'hybrid', 'imported', undefined]) {
            assert.strictEqual(aiActivity.publishedDraft({ ...base, revision: mode ? { meta: { authorship: { mode } } } : {} }), null);
        }
        assert.strictEqual(aiActivity.publishedDraft({ ...base, revision: null }), null);
        assert.strictEqual(aiActivity.publishedDraft({ ...base, at: null }), null);
    });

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

    await check('an AI draft creates no activity; approving and publishing it publicly emits exactly one ai.activity event in the transaction', async () => {
        await t.get('/api/v1/blogs', { as: fay, json: {} });
        const dr = await t.get('/api/v1/blogs/fay/posts/ai-draft', { as: fay, json: { topic: 'Why we self-host' } });
        assert.strictEqual(dr.status, 201, dr.text);
        const post = dr.json().post;
        assert.strictEqual((await t.events('ai.activity')).length, 0, 'a draft emits nothing');
        const rv = await t.get(`/api/v1/posts/${post.id}/reviews`, { as: fay, json: { revision: 1, decision: 'approved', note: 'Checked.' } });
        assert.strictEqual(rv.status, 201, rv.text);
        const pub = await t.get(`/api/v1/posts/${post.id}/publish`, { as: fay, json: {} });
        assert.strictEqual(pub.status, 200, pub.text);
        const events = await t.events('ai.activity');
        assert.strictEqual(events.length, 1);
        const ev = events[0];
        assert.strictEqual(ev.visibility, 'internal');
        assert.strictEqual(ev.payload.kind, 'blog_draft');
        assert.strictEqual(ev.payload.site, 'blog');
        assert.strictEqual(ev.payload.actor, null);
        assert.strictEqual(ev.payload.counts.actions, 1);
        assert.match(ev.payload.at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\.000Z$/);
        assert.deepStrictEqual(contracts.validate('ai.activity@1', ev.payload), { valid: true, errors: [] });
        assert.ok(!JSON.stringify(ev.payload).includes('Why we self-host'), 'no title in the payload');
    });

    await check('a private AI post publishes no activity; a human post publishes no activity', async () => {
        const pr = await t.get('/api/v1/blogs/fay/posts/ai-draft', { as: fay, json: { topic: 'Private thoughts' } });
        const priv = pr.json().post;
        await t.get(`/api/v1/posts/${priv.id}/reviews`, { as: fay, json: { revision: 1, decision: 'approved' } });
        const vis = await t.get(`/api/v1/posts/${priv.id}`, { as: fay, method: 'PATCH', json: { visibility: 'private' } });
        assert.strictEqual(vis.status, 200, vis.text);
        const pub = await t.get(`/api/v1/posts/${priv.id}/publish`, { as: fay, json: {} });
        assert.strictEqual(pub.status, 200, pub.text);
        assert.strictEqual((await t.events('ai.activity')).length, 1, 'the private publish added none');
        const human = await t.get('/api/v1/blogs/fay/posts', { as: fay, json: { title: 'By hand', body: `Hand written.\n\n${LONG}` } });
        const hp = human.json().post;
        assert.strictEqual((await t.get(`/api/v1/posts/${hp.id}/publish`, { as: fay, json: {} })).status, 200);
        assert.strictEqual((await t.events('ai.activity')).length, 1, 'a human publish added none');
    });

    await t.close();
    aiSrv.close();
    done();
})();
