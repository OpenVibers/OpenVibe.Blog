'use strict';
/**
 * The ai.activity producer (plan-ai-activity-1217, order item 3): Blog emits one consent-scoped
 * activity event when an AI-authored post first publishes publicly — counts only, actor null
 * (this producer never attests naming consent), minute-rounded time, contract payload shape.
 * Human posts, non-public AI posts and unapproved AI drafts emit nothing.
 */
const assert = require('assert');
const http = require('http');
const { boot, check, done } = require('./helpers/boot');

const RUN = 'run_01JAB2C3D4E5F6G7H8J9K0MNPQT';
const LONG = Array.from({ length: 120 }, (_, i) => `word${i}`).join(' ');
const AT_RE = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:00(?:\.000)?Z$/;

(async () => {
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
    const aiDraft = async (topic) => {
        const r = await t.get('/api/v1/blogs/fay/posts/ai-draft', { as: fay, json: { topic } });
        assert.strictEqual(r.status, 201, r.text);
        return r.json().post;
    };
    const approve = async (post) => {
        const r = await t.get(`/api/v1/posts/${post.id}/reviews`, { as: fay, json: { revision: 1, decision: 'approved' } });
        assert.strictEqual(r.status, 201, r.text);
    };

    await check('an unapproved AI draft cannot publish and emits no activity', async () => {
        const draft = await aiDraft('Why we self-host');
        const p = await t.get(`/api/v1/posts/${draft.id}/publish`, { as: fay, json: {} });
        assert.notStrictEqual(p.status, 200, p.text);
        assert.strictEqual((await t.events('ai.activity')).length, 0);
        await approve(draft);
        const pub = await t.get(`/api/v1/posts/${draft.id}/publish`, { as: fay, json: {} });
        assert.strictEqual(pub.status, 200, pub.text);
        const events = await t.events('ai.activity');
        assert.strictEqual(events.length, 1, 'exactly one activity event for the publish');
        const ev = events[0];
        assert.strictEqual(ev.visibility, 'public');
        assert.deepStrictEqual(ev.actor, { type: 'service', id: 'blog' }, 'the service emits; no person is named');
        assert.deepStrictEqual(ev.subject, { type: 'post', id: draft.id, revision: 1 });
        assert.strictEqual(ev.payload.kind, 'blog_draft');
        assert.strictEqual(ev.payload.site, 'blog');
        assert.match(ev.payload.at, AT_RE, 'minute-rounded UTC instant');
        assert.strictEqual(Number(ev.payload.at.slice(17, 19)), 0, 'seconds are zeroed');
        assert.deepStrictEqual(ev.payload.counts, { actions: 1 });
        assert.strictEqual(ev.payload.actor, null, 'no consent attested: nobody named');
        assert.deepStrictEqual(Object.keys(ev.payload).sort(), ['actor', 'at', 'counts', 'kind', 'site'], 'contract-exact payload fields');
    });

    await check('a human post publishing emits no activity', async () => {
        const r = await t.get('/api/v1/blogs/fay/posts', { as: fay, json: { title: 'Handwritten', body: `Mine.\n\n${LONG}` } });
        assert.strictEqual(r.status, 201, r.text);
        const pub = await t.get(`/api/v1/posts/${r.json().post.id}/publish`, { as: fay, json: {} });
        assert.strictEqual(pub.status, 200, pub.text);
        assert.strictEqual((await t.events('ai.activity')).length, 1, 'still just the AI one');
    });

    await check('an AI draft published as members-only emits no public activity', async () => {
        const draft = await aiDraft('Members only AI piece');
        await approve(draft);
        const upd = await t.get(`/api/v1/posts/${draft.id}`, { as: fay, method: 'PATCH', json: { expected_revision: 1, visibility: 'members' } });
        assert.strictEqual(upd.status, 200, upd.text);
        const pub = await t.get(`/api/v1/posts/${draft.id}/publish`, { as: fay, json: {} });
        assert.strictEqual(pub.status, 200, pub.text);
        assert.strictEqual((await t.events('ai.activity')).length, 1, 'non-public work never enters public aggregates');
    });

    await t.close();
    aiSrv.close();
    done();
})().catch((err) => { console.error(err); process.exit(1); });
