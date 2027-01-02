'use strict';
/**
 * Ask Vibe in the writing surface (openvibe-shared ov-write, 2027-01-02): the words a writer selected come back shorter or
 * corrected from OpenVibe.AI's blog.draft_post, on the writer's own allowance, and take the selection's place in the editor.
 * The route saves nothing, keeps the selection's edges, has its own budget, and is offered only where AI is configured
 * (the editor page carries data-ask then, and the surface shows no Vibe button without it).
 */
const assert = require('assert');
const http = require('http');
const { boot, check, done } = require('./helpers/boot');
const { BUDGETS } = require('../server/http/actor-limits');

const RUN = 'run_01JAB2C3D4E5F6G7H8J9K0MNPQ';

(async () => {
    const asked = [];
    let answer = 'Fewer words.';
    const aiSrv = await new Promise((r) => { const s = http.createServer((req, res) => {
        let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => {
            const json = (st, o) => { res.writeHead(st, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
            if (req.method === 'POST' && req.url.startsWith('/api/v1/runs')) {
                asked.push(JSON.parse(b));
                return json(201, { run: { id: RUN, status: 'succeeded', workflow: { key: 'blog.draft_post', version: 3 }, synthetic: false, provenance: { model: 'm-1' },
                    output: { title: 'Ignored', dek: '', body_markdown: answer, tags: [], citations: [], gaps: [] } } });
            }
            if (req.url === `/api/v1/runs/${RUN}/citations`) return json(200, { citations: [] });
            json(404, {});
        });
    }).listen(0, '127.0.0.1', () => r(s)); });

    const t = await boot({ env: { OV_AI_INTERNAL_URL: `http://127.0.0.1:${aiSrv.address().port}` } });
    const fay = t.network.addUser('fay', { display_name: 'Fay' });
    await t.get('/api/v1/blogs', { as: fay, json: {} });
    const made = await t.get('/api/v1/blogs/fay/posts', { as: fay, json: { title: 'A post', body: 'Words.' } });
    const postId = made.json().post.id;
    const ask = (form, as = fay) => t.get('/write/@fay/ask', { as, form: { _csrf: t.csrf(as), ...form } });
    const posts = async () => (await t.ctx.store.db.prepare('SELECT count(*) AS n FROM blog_posts').get()).n;

    await check('the editor pages hand the surface Ask Vibe when AI is configured', async () => {
        for (const path of ['/write/@fay/new', `/write/posts/${postId}`]) {
            const page = await t.get(path, { as: fay });
            assert.strictEqual(page.status, 200, page.text.slice(0, 200));
            assert.match(page.text, /data-ask="\/write\/@fay\/ask"/, `${path} names the Vibe call`);
            assert.match(page.text, /<textarea id="body" name="body" rows="22" data-ov="write" data-blocks="\/api\/v1\/blocks" data-preview="\/write\/preview"/, `${path} draws the body as the writing surface`);
        }
    });

    await check('shorter: the selected words come back from blog.draft_post for the writer, with their edges, and nothing is saved', async () => {
        const before = await posts();
        const r = await ask({ how: 'shorter', text: '  A long and winding sentence that says little.\n' });
        assert.strictEqual(r.status, 200, r.text);
        assert.deepStrictEqual({ text: r.json().text, runId: r.json().runId }, { text: '  Fewer words.\n', runId: RUN });
        const run = asked[asked.length - 1];
        assert.strictEqual(run.workflow, 'blog.draft_post');
        assert.strictEqual(run.input.topic, 'Make this passage shorter');
        assert.ok(run.input.brief.endsWith('\n\nA long and winding sentence that says little.'), run.input.brief);
        assert.ok(run.input.brief.length <= 4000, 'within the workflow\'s brief');
        assert.deepStrictEqual(run.on_behalf_of, { type: 'user', id: fay.subject }, 'on the writer\'s own allowance');
        assert.strictEqual(await posts(), before, 'no post was made');
        const page = await t.get(`/write/posts/${postId}`, { as: fay });
        assert.ok(page.text.includes('>Words.</textarea>'), 'the post is as it was');
    });

    await check('correct asks to change nothing but the mistakes', async () => {
        answer = 'Their house is there.';
        const r = await ask({ how: 'correct', text: 'There house is their.' });
        assert.strictEqual(r.json().text, 'Their house is there.');
        assert.strictEqual(asked[asked.length - 1].input.topic, 'Correct this passage');
        assert.match(asked[asked.length - 1].input.brief, /change nothing else/);
    });

    await check('what is not a rewrite is refused, and so is anyone who may not write here', async () => {
        const n = asked.length;
        assert.strictEqual((await ask({ how: 'longer', text: 'x' })).json().code, 'ai_edit.how');
        assert.strictEqual((await ask({ how: 'shorter', text: '   ' })).json().code, 'ai_edit.text_required');
        const long = await ask({ how: 'shorter', text: 'a'.repeat(3001) });
        assert.deepStrictEqual([long.status, long.json().code], [422, 'ai_edit.too_long']);
        assert.strictEqual(asked.length, n, 'none of them reached OpenVibe.AI');
        answer = 'x'.repeat(400);
        assert.strictEqual((await ask({ how: 'shorter', text: 'Short.' })).json().code, 'ai_edit.empty', 'an answer far longer than the words is not put in');
        answer = 'Fewer words.';
        const stranger = t.network.addUser('stranger');
        assert.strictEqual((await ask({ how: 'shorter', text: 'Mine now.' }, stranger)).status, 404);
        assert.strictEqual((await t.get('/write/@fay/ask', { as: fay, form: { how: 'shorter', text: 'x' } })).status, 403, 'the form token is needed');
    });

    await check('Ask Vibe has its own budget: past it the writer waits', async () => {
        assert.deepStrictEqual(BUDGETS['blog.post.ai_edit'], { minute: 10, hour: 120 });
        const rex = t.network.addUser('rex');
        await t.get('/api/v1/blogs', { as: rex, json: {} });
        const statuses = [];
        for (let i = 0; i < 11; i++) statuses.push((await t.get('/write/@rex/ask', { as: rex, form: { _csrf: t.csrf(rex), how: 'shorter', text: `Words ${i}.` } })).status);
        assert.deepStrictEqual(statuses.slice(0, 10), Array(10).fill(200), statuses.join(' '));
        assert.strictEqual(statuses[10], 429, 'the eleventh in a minute');
    });

    await t.close();
    const t2 = await boot();
    await check('without OpenVibe.AI the editor offers no Vibe and the route says so', async () => {
        const eve = t2.network.addUser('eve');
        await t2.get('/api/v1/blogs', { as: eve, json: {} });
        const page = await t2.get('/write/@eve/new', { as: eve });
        assert.match(page.text, /data-ov="write"/, 'the surface is there');
        assert.doesNotMatch(page.text, /data-ask=/, 'but no Vibe');
        const r = await t2.get('/write/@eve/ask', { as: eve, form: { _csrf: t2.csrf(eve), how: 'shorter', text: 'x' } });
        assert.deepStrictEqual([r.status, r.json().code], [503, 'ai.not_configured']);
    });
    await t2.close();
    aiSrv.close();
    done();
})();
