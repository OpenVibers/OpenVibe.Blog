'use strict';
/**
 * Short links (12-17, the owner: "admin can set a custom url for a blog post, 'example123' makes openvibe.blog/example123
 * redirect to that blog post"). Staff set one per post in the editor or the API; /<slug> redirects to a published, public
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

    await check('/example123 redirects to the post in either case', async () => {
        for (const method of ['GET', 'HEAD']) {
            for (const path of ['/example123', '/Example123/']) {
                const r = await t.get(path, { method });
                assert.strictEqual(r.status, 302, `${method} ${path}`);
                assert.strictEqual(new URL(r.headers.get('location'), t.base).pathname, postPath);
                assert.match(r.headers.get('cache-control'), /(?:^|,\s*)no-store(?:,|$)/);
            }
        }
    });

    await check('the short link keeps the comments cursor on its redirect, in either case', async () => {
        for (const path of ['/example123', '/Example123/']) {
            const r = await t.get(path + '?comments_after=cur%2B%2F%3D&utm_source=x');
            assert.strictEqual(r.status, 302, path);
            assert.strictEqual(r.headers.get('location'), postPath + '?comments_after=cur%2B%2F%3D', path);
        }
    });

    await check('the short link\'s Markdown twin moves with it and keeps its private, no-store policy', async () => {
        const twins = [['.md', {}], ['?format=markdown', {}], ['', { accept: 'text/markdown' }]];
        for (const method of ['GET', 'HEAD']) {
            for (const alias of ['/example123', '/Example123']) {
                for (const [suffix, headers] of twins) {
                    const label = `${method} ${alias}${suffix} ${JSON.stringify(headers)}`;
                    const r = await t.get(alias + suffix, { method, headers });
                    assert.strictEqual(r.status, 302, label);
                    assert.strictEqual(r.headers.get('location'), `${postPath}.md`, label);
                    assert.strictEqual(r.headers.get('cache-control'), 'private, no-store', label);
                    assert.match(String(r.headers.get('vary')), /\bAccept\b/, label);
                }
            }
        }
    });

    await check('the same short link stops redirecting after access is revoked or its blog is suspended', async () => {
        const db = t.ctx.store.db;
        const post = await t.ctx.posts.get(postId);
        const setAudience = (audience) => db.prepare('UPDATE shares SET audience = ? WHERE service = ? AND kind = ? AND resource_id = ?')
            .run(audience, 'blog', 'post', postId);
        const setStatus = (status) => db.prepare('UPDATE blogs SET status = ? WHERE id = ?').run(status, post.blog_id);
        const setVisibility = (visibility) => db.prepare('UPDATE blog_posts SET visibility = ? WHERE id = ?').run(visibility, postId);
        const expectHidden = async (as, reason) => {
            for (const path of ['/example123', '/Example123', '/Example123.md']) {
                const response = await t.get(path, { as });
                assert.strictEqual(response.status, 404, reason);
                assert.strictEqual(response.headers.get('location'), null, reason);
            }
        };
        try {
            assert.strictEqual(post.visibility, 'public');
            // Deliberately leave the legacy column stale to verify the share row wins.
            for (const audience of ['people', 'link', 'private']) {
                assert.strictEqual((await t.get('/example123')).status, 302, 'warm the public redirect');
                await setAudience(audience);
                assert.strictEqual((await t.ctx.sharing.shareOf(postId)).audience, audience);
                await expectHidden(undefined, audience);
                await expectHidden(boss, 'staff may not turn a short link into a private entry point');
                await setAudience('public');
            }
            assert.strictEqual((await t.get('/example123')).status, 302, 'warm before projection narrows');
            await setVisibility('unlisted');
            await expectHidden(undefined, 'unlisted post, even with a public share row');
            await setVisibility('public');
            assert.strictEqual((await t.get('/example123')).status, 302, 'warm again before suspension');
            await setStatus('suspended');
            await expectHidden(undefined, 'suspended blog');
            await expectHidden(boss, 'suspended blog even for staff');
        } finally {
            await setVisibility('public');
            await setAudience('public');
            await setStatus('active');
        }
        assert.strictEqual((await t.get('/example123')).status, 302, 'access can be restored');
    });

    await check('the site\'s own addresses, bad slugs and taken slugs are refused', async () => {
        for (const slug of ['write', 'Write']) {
            const reserved = await t.get(`/api/v1/posts/${postId}/short-link`, { as: boss, method: 'PUT', json: { slug } });
            assert.strictEqual(reserved.status, 409, reserved.text);
        }
        const bad = await t.get(`/api/v1/posts/${postId}/short-link`, { as: boss, method: 'PUT', json: { slug: '../admin' } });
        assert.strictEqual(bad.status, 422, bad.text);
        const other = await t.get('/api/v1/blogs/writer/posts', { as: writer, json: { title: 'Second', body: 'Two.' } });
        const taken = await t.get(`/api/v1/posts/${other.json().post.id}/short-link`, { as: boss, method: 'PUT', json: { slug: 'example123' } });
        assert.strictEqual(taken.status, 409, taken.text);
        const docs = await t.get('/docs/api');
        assert.strictEqual(docs.status, 200, 'a real page is never a short link');
    });

    await check('an unpublished post\'s short link answers nothing, and a removed one is gone', async () => {
        await t.get(`/api/v1/posts/${postId}/unpublish`, { as: writer, json: {} });
        const hidden = await t.get('/example123');
        assert.strictEqual(hidden.status, 404, 'no redirect to an unpublished post');
        await t.get(`/api/v1/posts/${postId}/publish`, { as: writer, json: {} });
        assert.strictEqual((await t.get('/example123')).status, 302);
        const removed = await t.get(`/api/v1/posts/${postId}/short-link`, { as: boss, method: 'DELETE' });
        assert.strictEqual(removed.status, 200, removed.text);
        assert.strictEqual((await t.get('/example123')).status, 404);
    });

    await check('the editor shows staff the Short link card and saves it; a writer does not see it', async () => {
        const page = await t.get(`/write/posts/${postId}`, { as: boss });
        assert.ok(page.text.includes('Short link') && page.text.includes('/short-link'), 'staff see the card');
        const saved = await t.get(`/write/posts/${postId}/short-link`, { as: boss, method: 'POST', form: { _csrf: t.csrf(boss), slug: 'hello-post' } });
        assert.strictEqual(saved.status, 303, saved.text.slice(0, 200));
        assert.strictEqual((await t.get('/hello-post')).status, 302);
        const mine = await t.get(`/write/posts/${postId}`, { as: writer });
        assert.ok(!mine.text.includes('ed-short'), 'a writer who is not staff does not see it');
    });

    await done(t, 'short links: staff set them, /<slug> redirects to a public post, the site\'s own addresses never');
})();
