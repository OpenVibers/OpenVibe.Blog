'use strict';
/**
 * Short links (12-17, the owner: "admin can set a custom url for a blog post, 'example123' makes openvibe.blog/example123
 * redirect to that blog post"). Staff set one per post in the editor or the API; /<slug> serves a published, public
 * post and to nothing else; the site's own addresses are never taken; a writer who is not staff cannot set one.
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

(async () => {
    const t = await boot({ env: { BLOG_WORKER: 'off' } });
    const boss = t.network.addUser('boss', { role: 'admin' });
    const writer = t.network.addUser('writer');
    let postId = null, postPath = null;

    await check('a writer makes and publishes a post', async () => {
        const blog = await t.get('/api/v1/blogs', { as: writer, json: { handle: 'writer', title: 'Writer' } });
        assert.ok([200, 201].includes(blog.status), blog.text);
        const made = await t.get('/api/v1/blogs/writer/posts', { as: writer, json: { title: 'Hello world', body: 'A first post.' } });
        assert.strictEqual(made.status, 201, made.text);
        postId = made.json().post.id;
        const pub = await t.get(`/api/v1/posts/${postId}/publish`, { as: writer, json: {} });
        assert.strictEqual(pub.status, 200, pub.text);
        postPath = `/@writer/${pub.json().post.slug}`;
    });

    await check('only staff set a short link; the writer is refused', async () => {
        const no = await t.get(`/api/v1/posts/${postId}/short-link`, { as: writer, method: 'PUT', json: { slug: 'example123' } });
        assert.strictEqual(no.status, 403, no.text);
        const yes = await t.get(`/api/v1/posts/${postId}/short-link`, { as: boss, method: 'PUT', json: { slug: '/Example123' } });
        assert.strictEqual(yes.status, 200, yes.text);
        assert.strictEqual(yes.json().short_link.slug, 'example123', 'cleaned to one lowercase segment');
        const seen = await t.get(`/api/v1/posts/${postId}/short-link`, { as: boss });
        assert.strictEqual(seen.json().short_link.slug, 'example123');
    });

    await check('/example123 serves the post at its permanent alias', async () => {
        const r = await t.get('/example123');
        assert.strictEqual(r.status, 200, r.text.slice(0, 200));
        assert.ok(r.text.includes('<link rel="canonical" href="https://openvibe.blog' + postPath + '">'));
        assert.match(r.headers.get('cache-control'), /(?:^|,\s*)no-store(?:,|$)/);
        const slash = await t.get('/example123/');
        assert.strictEqual(slash.status, 301, 'a trailing slash redirects to the stored address');
        assert.strictEqual(slash.headers.get('location'), '/example123');
    });

    await check('the same short link stops serving after access is revoked or its blog is suspended', async () => {
        const db = t.ctx.store.db;
        const post = await t.ctx.posts.get(postId);
        const setAudience = (audience) => db.prepare('UPDATE shares SET audience = ? WHERE service = ? AND kind = ? AND resource_id = ?')
            .run(audience, 'blog', 'post', postId);
        const setStatus = (status) => db.prepare('UPDATE blogs SET status = ? WHERE id = ?').run(status, post.blog_id);
        const setVisibility = (visibility) => db.prepare('UPDATE blog_posts SET visibility = ? WHERE id = ?').run(visibility, postId);
        const expectHidden = async (as, reason) => {
            const response = await t.get('/example123', { as });
            assert.strictEqual(response.status, 404, reason);
            assert.strictEqual(response.headers.get('location'), null, reason);
        };
        try {
            assert.strictEqual(post.visibility, 'public');
            // Deliberately leave the legacy column stale to verify the share row wins.
            for (const audience of ['people', 'link', 'private']) {
                assert.strictEqual((await t.get('/example123')).status, 200, 'warm the public alias');
                await setAudience(audience);
                assert.strictEqual((await t.ctx.sharing.shareOf(postId)).audience, audience);
                await expectHidden(undefined, audience);
                await expectHidden(boss, 'staff may not turn a short link into a private entry point');
                await setAudience('public');
            }
            assert.strictEqual((await t.get('/example123')).status, 200, 'warm before projection narrows');
            await setVisibility('unlisted');
            await expectHidden(undefined, 'unlisted post, even with a public share row');
            await setVisibility('public');
            assert.strictEqual((await t.get('/example123')).status, 200, 'warm again before suspension');
            await setStatus('suspended');
            await expectHidden(undefined, 'suspended blog');
            await expectHidden(boss, 'suspended blog even for staff');
        } finally {
            await setVisibility('public');
            await setAudience('public');
            await setStatus('active');
        }
        assert.strictEqual((await t.get('/example123')).status, 200, 'access can be restored');
    });

    await check('the site\'s own addresses, bad slugs and taken slugs are refused', async () => {
        const reserved = await t.get(`/api/v1/posts/${postId}/short-link`, { as: boss, method: 'PUT', json: { slug: 'write' } });
        assert.strictEqual(reserved.status, 409, reserved.text);
        const bad = await t.get(`/api/v1/posts/${postId}/short-link`, { as: boss, method: 'PUT', json: { slug: '../admin' } });
        assert.strictEqual(bad.status, 422, bad.text);
        const other = await t.get('/api/v1/blogs/writer/posts', { as: writer, json: { title: 'Second', body: 'Two.' } });
        const taken = await t.get(`/api/v1/posts/${other.json().post.id}/short-link`, { as: boss, method: 'PUT', json: { slug: 'example123' } });
        assert.strictEqual(taken.status, 409, taken.text);
        const docs = await t.get('/docs/api');
        assert.notStrictEqual(docs.status, 302, 'a real page is never a short link');
    });

    await check('an unpublished post\'s short link answers nothing, and a removed one is gone', async () => {
        await t.get(`/api/v1/posts/${postId}/unpublish`, { as: writer, json: {} });
        const hidden = await t.get('/example123');
        assert.strictEqual(hidden.status, 404, 'nothing through a short link to an unpublished post');
        await t.get(`/api/v1/posts/${postId}/publish`, { as: writer, json: {} });
        assert.strictEqual((await t.get('/example123')).status, 200);
        const removed = await t.get(`/api/v1/posts/${postId}/short-link`, { as: boss, method: 'DELETE' });
        assert.strictEqual(removed.status, 200, removed.text);
        assert.strictEqual((await t.get('/example123')).status, 404);
    });

    await check('the editor shows staff the Short link card and saves it; a writer does not see it', async () => {
        const page = await t.get(`/write/posts/${postId}`, { as: boss });
        assert.ok(page.text.includes('Short link') && page.text.includes('/short-link'), 'staff see the card');
        const saved = await t.get(`/write/posts/${postId}/short-link`, { as: boss, method: 'POST', form: { _csrf: t.csrf(boss), slug: 'hello-post' } });
        assert.strictEqual(saved.status, 303, saved.text.slice(0, 200));
        assert.strictEqual((await t.get('/hello-post')).status, 200);
        const mine = await t.get(`/write/posts/${postId}`, { as: writer });
        assert.ok(!mine.text.includes('ed-short'), 'a writer who is not staff does not see it');
    });

    await done(t, 'short links: staff set them, /<slug> serves a public post, the site\'s own addresses never');
})();
