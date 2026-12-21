'use strict';
/**
 * Custom addresses ignore case: slugs are stored lowercase, so a post URL typed or linked in
 * any case resolves — a readable post answers 301 to its canonical lowercase spelling (HTML
 * and .json), an old (pre-rename) address in mixed case follows the same lowercase redirect
 * key to the newest canonical URL, and a deleted post is still 410. The exact lowercase
 * spelling serves 200 directly (no redirect loop).
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

(async () => {
    const t = await boot();
    const dan = t.network.addUser('dan');
    await t.get('/api/v1/blogs', { as: dan, json: {} });
    const post = (await t.get('/api/v1/blogs/dan/posts', { as: dan, json: { title: 'My Post', body: 'Case test body.' } })).json().post;
    assert.strictEqual(post.slug, 'my-post');
    await t.get(`/api/v1/posts/${post.id}/publish`, { as: dan, json: {} });

    const cursor = 'comments_after=cur%2B%2F%3D';
    const variants = [
        ['', '', {}, 'text/html'],
        ['%2E%6Ason', '.json', {}, 'application/json'],
        ['.md', '.md', {}, 'text/markdown'],
        ['', '.md', { accept: 'text/markdown' }, 'text/markdown'],
    ];
    async function checkRedirects(from, to) {
        for (const method of ['GET', 'HEAD']) {
            for (const [suffix, targetSuffix, headers, contentType] of variants) {
                const path = `/@dan/${from}${suffix}?${cursor}`;
                const response = await t.get(path, { method, headers });
                assert.strictEqual(response.status, 301, `${method} ${path} (${contentType})`);
                const location = response.headers.get('location');
                assert.strictEqual(location, `/@dan/${to}${targetSuffix}?${cursor}`);
                const canonical = await t.get(location, { method, headers });
                assert.strictEqual(canonical.status, 200, `${method} ${location}`);
                assert.ok(canonical.headers.get('content-type').startsWith(contentType), location);
                if (method === 'HEAD') assert.strictEqual(canonical.text, '');
            }
        }
    }

    await check('mixed-case custom address 301s to the canonical lowercase slug', async () => {
        const upper = await t.get('/@dan/MY-POST');
        assert.strictEqual(upper.status, 301);
        assert.strictEqual(upper.headers.get('location'), '/@dan/my-post');
        const mixed = await t.get('/@dan/My-Post.json');
        assert.strictEqual(mixed.status, 301);
        assert.strictEqual(mixed.headers.get('location'), '/@dan/my-post.json');
        const exact = await t.get('/@dan/my-post');
        assert.strictEqual(exact.status, 200);
        assert.strictEqual(exact.headers.get('location'), null, 'the canonical spelling does not redirect');
    });

    await check('current mixed-case links keep the article format and comment cursor', async () => {
        await checkRedirects('My-Post', 'my-post');
    });

    await check('an old address in mixed case follows the rename redirect to the newest slug', async () => {
        const r = await t.get(`/api/v1/posts/${post.id}`, { as: dan, method: 'PATCH', json: { slug: 'renamed-post' } });
        assert.strictEqual(r.status, 200, r.text);
        const oldMixed = await t.get('/@dan/My-Post');
        assert.strictEqual(oldMixed.status, 301);
        assert.strictEqual(oldMixed.headers.get('location'), '/@dan/renamed-post');
        const newMixed = await t.get('/@dan/RENAMED-POST');
        assert.strictEqual(newMixed.status, 301);
        assert.strictEqual(newMixed.headers.get('location'), '/@dan/renamed-post');
    });

    await check('renamed article links keep the article format and comment cursor', async () => {
        await checkRedirects('My-Post', 'renamed-post');
    });

    async function checkRestricted(status) {
        for (const method of ['GET', 'HEAD']) {
            for (const slug of ['My-Post', 'Renamed-Post']) {
                for (const [suffix, , headers] of variants) {
                    const path = `/@dan/${slug}${suffix}?${cursor}`;
                    const response = await t.get(path, { method, headers });
                    assert.strictEqual(response.status, status, `${method} ${path}`);
                    assert.strictEqual(response.headers.get('location'), null);
                    assert.doesNotMatch(response.text, /Case test body/);
                }
            }
        }
    }

    await check('a private article does not disclose its canonical URL or body', async () => {
        const share = (audience) => t.get(`/api/v1/post/${post.id}/share`, {
            as: dan, method: 'PUT', headers: { 'x-requested-with': 'ov-share' }, json: { audience },
        });
        assert.strictEqual((await share('private')).status, 200);
        try {
            await checkRestricted(404);
        } finally {
            assert.strictEqual((await share('public')).status, 200);
        }
    });

    await check('a deleted article is still 410 across all of its redirect formats', async () => {
        const del = await t.get(`/api/v1/posts/${post.id}`, { as: dan, method: 'DELETE' });
        assert.strictEqual(del.status, 200, del.text);
        await checkRestricted(410);
    });

    done();
})().catch((err) => { console.error(err); process.exitCode = 1; });
