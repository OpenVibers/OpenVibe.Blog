'use strict';
/**
 * Custom addresses ignore case: slugs are stored lowercase, so a post URL typed or linked in
 * any case resolves — a readable post answers 301 to its canonical lowercase spelling (HTML
 * and .json), an old (pre-rename) address in mixed case follows the same lowercase redirect
 * key to the newest canonical URL, and a deleted post is still 410. The exact lowercase
 * spelling serves 200 directly (no redirect loop).
 *
 * The Markdown twin (.md, ?format=markdown, Accept: text/markdown; GET and HEAD) keeps its page's cache
 * policy: an article's twin redirect carries the HTML redirect's Cache-Control (made private when chosen
 * by Accept, with Vary: Accept, since it goes elsewhere than the HTML one), an unlisted article's twin
 * and its redirects stay private, no-store with the page's X-Robots-Tag, a restricted article never
 * redirects, and a path that names its own representation (.json) has no twin.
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
    // [suffix, extra query, target suffix, headers, content type, twin: 'named' | 'negotiated' | null]
    const variants = [
        ['', '', '', {}, 'text/html', null],
        ['%2E%6Ason', '', '.json', {}, 'application/json', null],
        ['.md', '', '.md', {}, 'text/markdown', 'named'],
        ['', 'format=markdown&', '.md', {}, 'text/markdown', 'named'],
        ['', '', '.md', { accept: 'text/markdown' }, 'text/markdown', 'negotiated'],
    ];
    const policyOf = (r) => ({ cache: r.headers.get('cache-control'), vary: String(r.headers.get('vary') || ''), robots: r.headers.get('x-robots-tag') });
    /** A twin answer keeps the page's policy: the same one by its own address, a private one by Accept alone. */
    function assertTwinPolicy(twin, page, kind, label) {
        const got = policyOf(twin), want = policyOf(page);
        assert.ok(want.cache, `${label}: the page has a policy`);
        if (kind === 'named') assert.strictEqual(got.cache, want.cache, `${label}: Cache-Control`);
        else {
            assert.match(String(got.cache), /\bprivate\b/, `${label}: Accept-negotiated is private`);
            assert.doesNotMatch(String(got.cache), /\bpublic\b/, label);
            for (const d of ['no-store', 'max-age=60']) if (want.cache.includes(d)) assert.ok(got.cache.includes(d), `${label}: keeps ${d}`);
        }
        assert.match(got.vary, /\bAccept\b/, `${label}: Vary: Accept`);
        if (want.robots) assert.strictEqual(got.robots, want.robots, `${label}: X-Robots-Tag`);
    }
    async function checkRedirects(from, to) {
        for (const method of ['GET', 'HEAD']) {
            const htmlRedirect = await t.get(`/@dan/${from}?${cursor}`, { method });
            for (const [suffix, query, targetSuffix, headers, contentType, twin] of variants) {
                const path = `/@dan/${from}${suffix}?${query}${cursor}`;
                const response = await t.get(path, { method, headers });
                assert.strictEqual(response.status, 301, `${method} ${path} (${contentType})`);
                const location = response.headers.get('location');
                assert.strictEqual(location, `/@dan/${to}${targetSuffix}?${cursor}`);
                if (twin) assertTwinPolicy(response, htmlRedirect, twin, `${method} ${path} ${JSON.stringify(headers)}`);
                const canonical = await t.get(location, { method, headers });
                assert.strictEqual(canonical.status, 200, `${method} ${location}`);
                assert.ok(canonical.headers.get('content-type').startsWith(contentType), location);
                if (method === 'HEAD') assert.strictEqual(canonical.text, '');
            }
        }
    }

    await check('an unlisted article\'s twin and its mixed-case redirects stay private, no-store', async () => {
        const quiet = (await t.get('/api/v1/blogs/dan/posts', { as: dan, json: { title: 'Quiet One', body: 'Unlisted body.', visibility: 'unlisted' } })).json().post;
        assert.strictEqual((await t.get(`/api/v1/posts/${quiet.id}/publish`, { as: dan, json: {} })).status, 200);
        for (const method of ['GET', 'HEAD']) {
            const page = await t.get('/@dan/quiet-one', { method });
            assert.strictEqual(page.status, 200);
            assert.strictEqual(policyOf(page).cache, 'private, no-store');
            const moved = await t.get('/@dan/Quiet-One', { method });
            assert.strictEqual(moved.status, 301);
            assert.strictEqual(policyOf(moved).cache, 'private, no-store');
            for (const [suffix, query, , headers, , twin] of variants.filter((v) => v[5])) {
                const label = `${method} ${suffix}${query} ${JSON.stringify(headers)}`;
                const body = await t.get(`/@dan/quiet-one${suffix}?${query}`, { method, headers });
                assert.strictEqual(body.status, 200, label);
                assert.ok(body.headers.get('content-type').startsWith('text/markdown'), label);
                assert.strictEqual(policyOf(body).cache, 'private, no-store', label);
                assertTwinPolicy(body, page, twin, label);
                const redirect = await t.get(`/@dan/Quiet-One${suffix}?${query}`, { method, headers });
                assert.strictEqual(redirect.status, 301, label);
                assert.strictEqual(redirect.headers.get('location'), '/@dan/quiet-one.md', label);
                assert.strictEqual(policyOf(redirect).cache, 'private, no-store', label);
                assertTwinPolicy(redirect, moved, twin, label);
            }
        }
    });

    await check('a path that names its own representation (.json) has no Markdown twin', async () => {
        for (const method of ['GET', 'HEAD']) {
            for (const slug of ['my-post.json', 'My-Post.json', 'My-Post%2E%6Ason']) {
                for (const path of [`/@dan/${slug}.md`, `/@dan/${slug}?format=markdown`]) {
                    const r = await t.get(path, { method });
                    assert.strictEqual(r.status, 404, `${method} ${path}`);
                    assert.strictEqual(r.headers.get('location'), null, path);
                    assert.strictEqual(policyOf(r).cache, 'private, no-store', path);
                }
                // By Accept alone, the representation answers as it does for everyone, with its own policy.
                const native = await t.get(`/@dan/${slug}`, { method });
                const negotiated = await t.get(`/@dan/${slug}`, { method, headers: { accept: 'text/markdown' } });
                assert.strictEqual(negotiated.status, native.status, slug);
                assert.strictEqual(negotiated.headers.get('location'), native.headers.get('location'), slug);
                assert.strictEqual(policyOf(negotiated).cache, policyOf(native).cache, slug);
                assert.ok(!String(negotiated.headers.get('content-type') || '').startsWith('text/markdown'), slug);
            }
        }
    });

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
                for (const [suffix, query, , headers] of variants) {
                    const path = `/@dan/${slug}${suffix}?${query}${cursor}`;
                    const response = await t.get(path, { method, headers });
                    assert.strictEqual(response.status, status, `${method} ${path}`);
                    assert.strictEqual(response.headers.get('location'), null);
                    assert.match(String(response.headers.get('cache-control')), /\bno-store\b/, `${method} ${path} ${JSON.stringify(headers)}`);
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
