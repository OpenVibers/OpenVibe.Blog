'use strict';
/**
 * POST /mcp (12-13, plan §11b B3; the owner: "Maticus can feed it, like have his agents"): a person's agent, through
 * Network's Connect with a delegated token naming Blog, lists their blogs, feeds one and has a draft written; a read
 * grant only reads; a token for another service, a stranger's blog and a cookie are refused; the pages and the API never
 * take a delegated token.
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
                    output: { title: 'Treads beat gravel', dek: 'A good week', body_markdown: `## Treads\n\n${LONG}`, tags: [], citations: [], gaps: [] } } });
            }
            if (req.url.startsWith(`/api/v1/runs/${RUN}/citations`)) return json(200, { citations: [] });
            json(404, {});
        });
    }).listen(0, '127.0.0.1', () => r(s)); });

    const t = await boot({ env: { OV_AI_INTERNAL_URL: `http://127.0.0.1:${aiSrv.address().port}` } });
    const maticus = t.network.addUser('maticus', { display_name: 'Maticus' });
    await t.get('/api/v1/blogs', { as: maticus, json: {} });
    const agent = t.network.delegatedToken(maticus, { scope: 'write' });
    const reader = t.network.delegatedToken(maticus, { scope: 'read' });
    let n = 0;
    const rpc = (method, params, token) => fetch(`${t.base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++n, method, params }) }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
    const tool = async (name, args, token = agent) => {
        const r = await rpc('tools/call', { name, arguments: args }, token);
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));
        return r.body.result;
    };

    await check('initialize and tools/list name the four tools', async () => {
        const init = await rpc('initialize', { protocolVersion: '2025-06-18' });
        assert.strictEqual(init.body.result.serverInfo.name, 'openvibe-blog');
        const list = await rpc('tools/list', {});
        assert.deepStrictEqual(list.body.result.tools.map((x) => x.name), ['blogs', 'blog_notes', 'blog_feed', 'blog_draft']);
        assert.strictEqual((await fetch(`${t.base}/mcp`)).status, 405);
    });

    await check('his agent lists his blogs, feeds one and has a draft written', async () => {
        const blogs = await tool('blogs', {});
        assert.strictEqual(blogs.isError, false, JSON.stringify(blogs));
        assert.ok(blogs.structuredContent.blogs.some((b) => b.handle === 'maticus' && b.role === 'owner'));
        const fed = await tool('blog_feed', { blog: 'maticus', notes: ['Treads hold on gravel now.'], links: [{ url: 'https://example.org/gravel', title: 'Gravel run' }] });
        assert.strictEqual(fed.isError, false, JSON.stringify(fed));
        assert.deepStrictEqual(fed.structuredContent.kept.map((k) => k.kind), ['note', 'link']);
        const waiting = await tool('blog_notes', { blog: 'maticus' }, reader);
        assert.strictEqual(waiting.structuredContent.notes.length, 2);
        assert.strictEqual(waiting.structuredContent.notes[0].via, 'key');
        assert.strictEqual(waiting.structuredContent.notes[0].source, 'An agent (Connect)', 'what an agent fed says so');
        const draft = await tool('blog_draft', { blog: 'maticus' });
        assert.strictEqual(draft.isError, false, JSON.stringify(draft));
        assert.match(draft.structuredContent.draft.review, /\/write\/posts\/pst_/);
        assert.strictEqual(draft.structuredContent.used, 2);
        assert.strictEqual(asked.at(-1).input.sources.length, 2);
    });

    await check('a read grant only reads', async () => {
        const r = await tool('blog_feed', { blog: 'maticus', notes: ['x'] }, reader);
        assert.strictEqual(r.isError, true);
        assert.match(r.content[0].text, /may only read/);
    });

    await check('a stranger\'s blog, bad arguments, no token and a token for another service are refused', async () => {
        const stranger = t.network.addUser('stranger');
        await t.get('/api/v1/blogs', { as: stranger, json: {} });
        const theirs = await tool('blog_feed', { blog: 'stranger', notes: ['spam'] });
        assert.strictEqual(theirs.isError, true);
        const bad = await tool('blog_feed', { blog: 'maticus', nope: 1 });
        assert.match(bad.content[0].text, /takes no "nope"/);
        const none = await tool('blogs', {}, null);
        assert.match(none.content[0].text, /Apps page/);
        const bot = t.network.delegatedToken(maticus, { services: ['bot'] });
        assert.strictEqual((await tool('blogs', {}, bot)).isError, true, 'a token naming another service is not his here');
    });

    await check('the API and the pages never take a delegated token', async () => {
        const api = await t.get('/api/v1/blogs/maticus/notes', { as: agent });
        assert.ok(api.status === 401 || api.status === 403, `the API refused it (${api.status})`);
        const page = await t.get('/write/@maticus', { as: agent });
        assert.doesNotMatch(page.text, /Feed your blog/);
    });

    aiSrv.close();
    await done(t);
})();
