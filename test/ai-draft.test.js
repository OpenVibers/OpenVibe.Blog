'use strict';
/**
 * Draft with AI (W13, proof flow 5 on Blog): a member asks OpenVibe.AI's blog.draft_post for a draft;
 * Blog files the answer as an AI-authored, noindex draft with the run's citations. The API and the
 * no-JS editor form both work, a failed run makes no post, and without AI configured nothing is offered.
 */
const assert = require('assert');
const http = require('http');
const { boot, check, done } = require('./helpers/boot');

const RUN = 'run_01JAB2C3D4E5F6G7H8J9K0MNPQ';
const LONG = Array.from({ length: 120 }, (_, i) => `word${i}`).join(' ');

(async () => {
    const asked = [];
    let mode = 'ok';
    const aiSrv = await new Promise((r) => { const s = http.createServer((req, res) => {
        let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => {
            const json = (st, o) => { res.writeHead(st, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
            if (req.method === 'POST' && req.url.startsWith('/api/v1/runs')) {
                asked.push({ auth: req.headers.authorization || null, body: JSON.parse(b) });
                if (mode === 'fail') return json(201, { run: { id: RUN, status: 'failed', error: { code: 'provider.unavailable', detail: 'down' } } });
                return json(201, { run: { id: RUN, status: 'succeeded', workflow: { key: 'blog.draft_post', version: 3 }, synthetic: false, provenance: { model: 'm-1' },
                    output: { title: 'Why we self-host', dek: 'Owning the stack', body_markdown: `## Why\n\n${LONG}`, tags: ['hosting', 'open source'], citations: [], gaps: [] } } });
            }
            if (req.url === `/api/v1/runs/${RUN}/citations`) return json(200, { citations: [{ url: 'https://example.org/self-hosting', title: 'Self-hosting notes', snippet: 'Costs fell.' }] });
            json(404, {});
        });
    }).listen(0, '127.0.0.1', () => r(s)); });

    const t = await boot({ env: { OV_AI_INTERNAL_URL: `http://127.0.0.1:${aiSrv.address().port}` } });
    const fay = t.network.addUser('fay', { display_name: 'Fay' });
    await t.get('/api/v1/blogs', { as: fay, json: {} });
    let draft;

    await check('the API writes an AI-authored draft for the member who asked', async () => {
        const r = await t.get('/api/v1/blogs/fay/posts/ai-draft', { as: fay, json: { topic: 'Why we self-host', tone: 'plain' } });
        assert.strictEqual(r.status, 201, r.text);
        draft = r.json().post;
        assert.strictEqual(draft.state, 'draft');
        assert.strictEqual(draft.authorship.mode, 'ai');
        assert.deepStrictEqual({ id: draft.authorship.workflow.id, runId: draft.authorship.workflow.runId }, { id: 'blog.draft_post', runId: RUN });
        assert.deepStrictEqual(draft.authorship.authors, [], 'the text is never attributed to the person');
        assert.strictEqual(asked[0].body.workflow, 'blog.draft_post');
        assert.deepStrictEqual(asked[0].body.input, { topic: 'Why we self-host', tone: 'plain' });
        assert.deepStrictEqual(asked[0].body.on_behalf_of, { type: 'user', id: fay.subject });
        assert.strictEqual(asked[0].body.target.service, 'blog');
        assert.ok(/^Bearer /.test(asked[0].auth), 'Blog\'s service token');
        const cites = await t.ctx.posts.citations(await t.ctx.store.db.prepare('SELECT * FROM blog_posts WHERE id = ?').get(draft.id) || { id: draft.id }, 1);
        assert.ok(cites.some((c) => c.url === 'https://example.org/self-hosting'), 'the run\'s citations are on revision 1');
    });

    await check('it cannot be published before a person reviews it', async () => {
        const p = await t.get(`/api/v1/posts/${draft.id}/publish`, { as: fay, json: {} });
        assert.notStrictEqual(p.status, 200, p.text);
    });

    await check('the no-JS editor offers the form and files the draft', async () => {
        const page = await t.get('/write/@fay/new', { as: fay });
        assert.ok(page.text.includes('Draft with AI') && page.text.includes('/write/@fay/ai-draft'));
        const r = await t.get('/write/@fay/ai-draft', { as: fay, form: { _csrf: t.csrf(fay), topic: 'A second one' } });
        assert.strictEqual(r.status, 303, r.text.slice(0, 200));
        assert.ok(/^\/write\/posts\/[^?]+\?saved=/.test(r.headers.get('location')));
    });

    await check('a failed run makes no post; a stranger cannot ask', async () => {
        mode = 'fail';
        const before = (await t.ctx.store.db.prepare('SELECT count(*) AS n FROM blog_posts').get()).n;
        const r = await t.get('/api/v1/blogs/fay/posts/ai-draft', { as: fay, json: { topic: 'x' } });
        assert.strictEqual(r.status, 502);
        assert.strictEqual(r.json().code, 'ai.run_failed');
        assert.strictEqual((await t.ctx.store.db.prepare('SELECT count(*) AS n FROM blog_posts').get()).n, before);
        mode = 'ok';
        const stranger = t.network.addUser('stranger');
        assert.strictEqual((await t.get('/api/v1/blogs/fay/posts/ai-draft', { as: stranger, json: { topic: 'x' } })).status, 403);
        assert.strictEqual((await t.get('/api/v1/blogs/fay/posts/ai-draft', { as: fay, json: {} })).status, 422, 'a topic is required');
    });

    await check('publishing a public AI draft emits one anonymous ai.activity; private and human publishes emit none', async () => {
        const activities = async () => t.ctx.store.db.prepare("SELECT envelope FROM event_outbox WHERE envelope->>'event_type' LIKE '%ai.activity'").all();
        const editor = t.network.signService({ sub: 'svc:orchestrator', aud: ['openvibe.blog'], cap: ['blog.review.ai_editor'] });
        assert.strictEqual((await activities()).length, 0);
        await t.ctx.store.db.prepare("UPDATE blog_posts SET visibility = 'public' WHERE id = ?").run(draft.id);
        const rev = await t.get(`/api/v1/posts/${draft.id}/reviews`, { as: editor, json: { revision: 1, decision: 'approved' } });
        assert.strictEqual(rev.status, 201, rev.text);
        const pub = await t.get(`/api/v1/posts/${draft.id}/publish`, { as: fay, json: { revision: 1 } });
        assert.strictEqual(pub.status, 200, pub.text);
        const rows = await activities();
        assert.strictEqual(rows.length, 1, 'one anonymous activity event for the public AI publish');
        const ev = rows[0].envelope.payload;
        assert.strictEqual(ev.kind, 'blog_draft');
        assert.strictEqual(ev.site, 'blog');
        assert.strictEqual(ev.actor, null, 'no naming consent is verified yet, so nobody is named');
        assert.deepStrictEqual(ev.counts, { actions: 1 });
        assert.ok(/T\d{2}:\d{2}:00(\.000)?Z$/.test(ev.at), `at is rounded down to the minute: ${ev.at}`);

        const draft2r = await t.get('/api/v1/blogs/fay/posts/ai-draft', { as: fay, json: { topic: 'Second topic' } });
        assert.strictEqual(draft2r.status, 201, draft2r.text);
        const draft2 = draft2r.json().post;
        await t.ctx.store.db.prepare("UPDATE blog_posts SET visibility = 'private' WHERE id = ?").run(draft2.id);
        await t.get(`/api/v1/posts/${draft2.id}/reviews`, { as: editor, json: { revision: 1, decision: 'approved' } });
        assert.strictEqual((await t.get(`/api/v1/posts/${draft2.id}/publish`, { as: fay, json: { revision: 1 } })).status, 200);
        assert.strictEqual((await activities()).length, 1, 'a private AI publish emits no ai.activity');

        const human = await t.get('/api/v1/blogs/fay/posts', { as: fay, json: { title: 'By hand', body: 'Written by Fay herself, in full sentences, for people to read.', visibility: 'public' } });
        assert.strictEqual(human.status, 201, human.text);
        assert.strictEqual((await t.get(`/api/v1/posts/${human.json().post.id}/publish`, { as: fay, json: {} })).status, 200);
        assert.strictEqual((await activities()).length, 1, 'a human publish emits no ai.activity');
    });

    await t.close();
    const t2 = await boot();
    await check('without OV_AI_INTERNAL_URL nothing is offered', async () => {
        const eve = t2.network.addUser('eve');
        await t2.get('/api/v1/blogs', { as: eve, json: {} });
        assert.ok(!(await t2.get('/write/@eve/new', { as: eve })).text.includes('Draft with AI'));
        assert.strictEqual((await t2.get('/api/v1/blogs/eve/posts/ai-draft', { as: eve, json: { topic: 'x' } })).status, 503);
    });
    await t2.close();
    aiSrv.close();
    done();
})();
