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

    await check('a deleted post is still 410 under a mixed-case spelling', async () => {
        const del = await t.get(`/api/v1/posts/${post.id}`, { as: dan, method: 'DELETE' });
        assert.strictEqual(del.status, 200, del.text);
        const gone = await t.get('/@dan/Renamed-Post');
        assert.strictEqual(gone.status, 410);
    });

    done();
})().catch((err) => { console.error(err); process.exitCode = 1; });
