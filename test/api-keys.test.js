'use strict';
/**
 * Blog keys and the API guide (11-29, the owner: "is there even an API? … I need to be able to give Maticus the docs so
 * his AI can interact with the blog system and it can make these pretty blogs"). A person makes a key at /write/keys;
 * their bot posts a devblog update as them with it; the key never makes keys, never approves, never opens pages, and
 * stops at once when revoked. The guide at /docs/api(.md) names only routes and fields the API takes.
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

(async () => {
    const t = await boot({ env: { BLOG_WORKER: 'off' } });
    const maticus = t.network.addUser('maticus');
    const sam = t.network.addUser('sam');
    let key = null;
    let keyId = null;

    await check('a signed-in person makes a key on /write/keys; it is shown once and only its hash is kept', async () => {
        const page = await t.get('/write/keys', { as: maticus });
        assert.strictEqual(page.status, 200, page.text.slice(0, 200));
        assert.ok(page.text.includes('Keys for your bots') && page.text.includes('/docs/api.md'));
        const made = await t.get('/write/keys', { as: maticus, method: 'POST', form: { _csrf: t.csrf(maticus), label: 'Release bot', ai: '1' } });
        assert.strictEqual(made.status, 200, made.text.slice(0, 300));
        assert.strictEqual(made.headers.get('cache-control'), 'no-store');
        key = (made.text.match(/ovbk_[A-Za-z0-9_-]{43}/) || [])[0];
        assert.ok(key, 'the key is on the page');
        const rows = await t.ctx.store.db.prepare('SELECT * FROM blog_api_keys').all();
        assert.strictEqual(rows.length, 1);
        keyId = rows[0].id;
        assert.ok(!JSON.stringify(rows).includes(key), 'the database holds the hash, never the key');
        const list = await t.get('/write/keys', { as: maticus });
        assert.ok(list.text.includes('Release bot') && !list.text.includes(key), 'the list shows the name and its start, not the key');
        const forged = await t.get('/write/keys', { as: maticus, method: 'POST', form: { _csrf: 'nope', label: 'x' } });
        assert.strictEqual(forged.status, 403, 'a form without its token is refused');
    });

    let postId = null;
    await check('the bot makes its blog and a devblog post as the person, marked AI-assisted, and publishes it', async () => {
        const blog = await t.get('/api/v1/blogs', { as: key, json: { handle: 'maticus', title: "Maticus's updates" } });
        assert.ok([200, 201].includes(blog.status), blog.text);
        const made = await t.get('/api/v1/blogs/maticus/posts', { as: key, json: {
            title: 'The arm learns to wave', summary: 'The arm waves back and the battery lasts an hour longer.',
            body: 'We spent the week on the arm.\n\n## The arm waves back\n\nWave at it.\n\n## An hour more battery\n\nThe motors sleep.',
            layout: 'devblog', art: { style: 'neon', hue: 280, kicker: 'Update 2.3' }, site: 'My Bot',
            sections: [{ heading: 'The arm waves back', author: { name: 'Arm team' } }, { heading: 'An hour more battery', author: { name: 'Maticus' } }],
            categories: ['Devblog'],
        } });
        assert.strictEqual(made.status, 201, made.text);
        postId = made.json().post.id;
        const head = await t.ctx.posts.head(await t.ctx.posts.get(postId));
        assert.strictEqual(head.meta.authorship.mode, 'hybrid', 'an AI key writes AI-assisted');
        assert.deepStrictEqual(head.meta.authorship.authors, [maticus.subject], 'the person is accountable');
        assert.strictEqual(head.meta.authorship.source.label, 'Release bot');
        assert.match(head.author, /via key Release bot/);
        const pub = await t.get(`/api/v1/posts/${postId}/publish`, { as: key, json: {} });
        assert.strictEqual(pub.status, 200, pub.text);
        const page = await t.get(`/@maticus/${pub.json().post.slug}`);
        assert.strictEqual(page.status, 200);
        assert.ok(page.text.includes('with AI assistance'), 'readers see it');
        // Once, in one sentence (12-16, UI note #1340: the label, then the same words again in the sentence).
        assert.strictEqual((page.text.match(/with AI assistance/g) || []).length, 1, 'said once');
    });

    await check('a key never approves, never makes keys, never opens pages, and never reaches another person\'s blog', async () => {
        const review = await t.get(`/api/v1/posts/${postId}/reviews`, { as: key, json: { revision: 1, decision: 'approved' } });
        assert.strictEqual(review.status, 403);
        assert.strictEqual(review.json().code, 'key.cannot_review');
        const page = await t.get('/write/keys', { as: key });
        assert.notStrictEqual(page.status, 200, 'pages ignore a key: /write is for a signed-in person');
        await assert.rejects(() => t.ctx.apiKeys.create({ kind: 'user', subject: maticus.subject, via: 'key' }, { label: 'x' }), /cannot make keys/);
        await t.get('/api/v1/blogs', { as: sam, json: { handle: 'sam' } });
        const other = await t.get('/api/v1/blogs/sam/posts', { as: key, json: { title: 'Not mine', body: 'x' } });
        assert.ok([403, 404].includes(other.status), `another person's blog is refused (${other.status})`);
    });

    await check('a revoked or made-up key is a 401 that says what to do', async () => {
        const revoked = await t.get(`/write/keys/${keyId}/revoke`, { as: maticus, method: 'POST', form: { _csrf: t.csrf(maticus) } });
        assert.strictEqual(revoked.status, 303);
        const after = await t.get('/api/v1/blogs/maticus/posts', { as: key, json: { title: 'After', body: 'x' } });
        assert.strictEqual(after.status, 401);
        assert.strictEqual(after.json().code, 'key.invalid');
        assert.match(after.json().detail, /write\/keys/);
        const fake = await t.get('/api/v1/blogs/maticus/posts', { as: `ovbk_${'A'.repeat(43)}`, json: { title: 'x', body: 'x' } });
        assert.strictEqual(fake.status, 401);
    });

    await check('the guide: a page for people, Markdown for agents, linked from llms.txt, naming only real routes', async () => {
        const md = await t.get('/docs/api.md');
        assert.strictEqual(md.status, 200);
        assert.match(md.headers.get('content-type'), /text\/markdown/);
        assert.ok(md.text.includes('Authorization: Bearer ovbk_') && md.text.includes('/write/keys'));
        const page = await t.get('/docs/api');
        assert.strictEqual(page.status, 200);
        assert.ok(page.text.includes('The OpenVibe Blog API') && /<table/.test(page.text), 'rendered, tables and all');
        assert.strictEqual((await t.get('/docs')).status, 301);
        const llms = await t.get('/llms.txt');
        assert.ok(llms.text.includes('/docs/api.md'), 'llms.txt points agents at it');
        // Every /api/v1 path the guide uses is one the OpenAPI document lists.
        const spec = (await t.get('/openapi.json')).json();
        const paths = Object.keys(spec.paths).map((p) => new RegExp(`^${p.replace(/\{[^}]+\}/g, '[^/]+')}$`));
        const used = [...new Set((md.text.match(/\/api\/v1\/[A-Za-z0-9_{}./…-]+/g) || []).map((p) => p.replace(/[.…]+$/, '').replace(/pst_$/, 'pst_x').replace(/\/mybot\b/, '/mybot')))];
        assert.ok(used.length >= 6, used.join(' '));
        for (const u of used) assert.ok(paths.some((re) => re.test(u)), `the guide's ${u} is a real route`);
    });

    await done(t);
})();
