'use strict';
/**
 * The models a person writes and draws with on Blog (12-13, plan §11b B4): Shared's model picker asks /api/ai/choices on
 * openvibe.blog, and Blog passes it to OpenVibe.AI as the person. Only the two tasks; a save only signed in, from this
 * origin, with Blog's own origin passed on (AI saves a site session's choice only from a first-party origin); a key never.
 */
const assert = require('assert');
const http = require('http');
const { boot, check, done } = require('./helpers/boot');

(async () => {
    const seen = [];
    const aiSrv = await new Promise((r) => { const s = http.createServer((req, res) => {
        let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => {
            seen.push({ method: req.method, url: req.url, auth: req.headers.authorization || null, origin: req.headers.origin || null, body: b ? JSON.parse(b) : null });
            res.writeHead(200, { 'content-type': 'application/json' });
            if (req.method === 'GET' && req.url.startsWith('/api/v1/choices?task=')) return res.end(JSON.stringify({ task: 'blog.draft_post', choice: { model: 'openvibe/auto', source: 'openvibe' }, options: { openvibe: [{ model: 'openvibe/auto', name: 'Auto' }], keys: [], machines: [] } }));
            if (req.method === 'PUT' && req.url.startsWith('/api/v1/me/choices/')) return res.end(JSON.stringify({ choice: JSON.parse(b) }));
            res.end('{}');
        });
    }).listen(0, '127.0.0.1', () => r(s)); });

    const t = await boot({ env: { OV_AI_INTERNAL_URL: `http://127.0.0.1:${aiSrv.address().port}` } });
    const maticus = t.network.addUser('maticus', { display_name: 'Maticus' });
    await t.get('/api/v1/blogs', { as: maticus, json: {} });

    await check('the Feed your blog panel carries the two model pickers', async () => {
        const page = await t.get('/write/@maticus?tab=feed', { as: maticus });
        assert.match(page.text, /data-task="blog\.draft_post"[^>]*data-endpoint="\/api\/ai\/choices"/);
        assert.match(page.text, /data-task="image\.picture"/);
        assert.match(page.text, /Writes with/);
        assert.match(page.text, /\/shared\/ov-ai-choice\.js/);
    });

    await check('the picker\'s list comes from AI as the person', async () => {
        const r = await t.get('/api/ai/choices?task=blog.draft_post', { as: maticus });
        assert.strictEqual(r.status, 200, r.text);
        assert.strictEqual(r.json().choice.model, 'openvibe/auto');
        assert.match(seen.at(-1).auth || '', /^Bearer /, 'their own session');
        assert.strictEqual((await t.get('/api/ai/choices?task=chat.reply', { as: maticus })).status, 404, 'Blog\'s two tasks only');
    });

    await check('a save goes to AI as the person, from Blog\'s origin; another site, a guest and a key are refused', async () => {
        const ok = await t.get('/api/ai/choices/blog.draft_post', { as: maticus, method: 'PUT', headers: { origin: 'https://openvibe.blog', 'sec-fetch-site': 'same-origin' }, json: { model: 'anthropic/claude-sonnet-5-5', source: 'openvibe' } });
        assert.strictEqual(ok.status, 200, ok.text);
        const put = seen.at(-1);
        assert.deepStrictEqual([put.method, put.url, put.origin], ['PUT', '/api/v1/me/choices/blog.draft_post', 'https://openvibe.blog']);
        assert.deepStrictEqual(put.body, { model: 'anthropic/claude-sonnet-5-5', source: 'openvibe' });
        const n = seen.length;
        const evil = await t.get('/api/ai/choices/blog.draft_post', { as: maticus, method: 'PUT', headers: { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' }, json: { model: 'x', source: 'openvibe' } });
        assert.strictEqual(evil.status, 403);
        const guest = await t.get('/api/ai/choices/blog.draft_post', { method: 'PUT', headers: { origin: 'https://openvibe.blog' }, json: { model: 'x', source: 'openvibe' } });
        assert.strictEqual(guest.status, 401);
        const made = await t.get('/write/keys', { as: maticus, method: 'POST', form: { _csrf: t.csrf(maticus), label: 'Bot', ai: '1' } });
        const key = (made.text.match(/ovbk_[A-Za-z0-9_-]{43}/) || [])[0];
        const byKey = await t.get('/api/ai/choices/blog.draft_post', { as: key, method: 'PUT', headers: { origin: 'https://openvibe.blog' }, json: { model: 'x', source: 'openvibe' } });
        assert.strictEqual(byKey.status, 401, 'a key does not choose the person\'s models');
        assert.strictEqual(seen.length, n, 'AI was never asked');
    });

    aiSrv.close();
    await done(t);
})();
