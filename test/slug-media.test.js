'use strict';
/**
 * Canonical URLs and feed identities stay stable across slug changes (old paths 301, chains
 * collapse), and a deleted Media object turns into an explicit broken-asset state — never a
 * silently missing image, and never because Media was merely down.
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

const LONG = Array.from({ length: 100 }, (_, i) => `w${i}`).join(' ');
const MED_A = 'med_01J8Z3K4M5N6P7Q8R9S0T1V2W3';
const MED_B = 'med_01J8Z3K4M5N6P7Q8R9S0T1V2W4';

(async () => {
    const t = await boot();
    const dan = t.network.addUser('dan');
    await t.get('/api/v1/blogs', { as: dan, json: {} });
    const post = (await t.get('/api/v1/blogs/dan/posts', { as: dan, json: { title: 'Old name', body: `Intro\n\n[[media:${MED_A}]]\n\n${LONG}` } })).json().post;
    await t.get(`/api/v1/posts/${post.id}/publish`, { as: dan, json: {} });
    const feedIdBefore = (await t.get('/@dan/feed.json')).json().items[0].id;

    await check('slug change: the old URL answers 301 to the new canonical one', async () => {
        const r = await t.get(`/api/v1/posts/${post.id}`, { as: dan, method: 'PATCH', json: { slug: 'new-name' } });
        assert.strictEqual(r.status, 200, r.text);
        assert.strictEqual(r.json().post.url, 'https://openvibe.blog/@dan/new-name');
        const old = await t.get('/@dan/old-name');
        assert.strictEqual(old.status, 301);
        assert.strictEqual(old.headers.get('location'), '/@dan/new-name');
        assert.strictEqual((await t.get('/@dan/old-name.json')).headers.get('location'), '/@dan/new-name.json');
        const page = await t.get('/@dan/new-name');
        assert.match(page.text, /<link rel="canonical" href="https:\/\/openvibe\.blog\/@dan\/new-name">/);
        assert.match(page.text, /"url":"https:\/\/openvibe\.blog\/@dan\/new-name"/);
    });

    await check('custom addresses ignore case: upper-case handle, slug and old address all resolve', async () => {
        assert.strictEqual((await t.get('/@DAN/NEW-NAME')).status, 200, 'upper-case slug serves the post');
        assert.strictEqual((await t.get('/@dan/NEW-NAME')).status, 200);
        assert.strictEqual((await t.get('/@DAN/new-name')).status, 200, 'upper-case handle serves the post');
        const moved = await t.get('/@dan/OLD-NAME');
        assert.strictEqual(moved.status, 301, 'upper-case old address still redirects');
        assert.strictEqual(moved.headers.get('location'), '/@dan/new-name');
        assert.strictEqual((await t.get('/@dan/NOPE-NAME')).status, 404, 'an unknown upper-case address still 404s');
    });

    await check('the feed item id is stable and the feed links the new canonical URL', async () => {
        const jf = (await t.get('/@dan/feed.json')).json();
        assert.strictEqual(jf.items[0].id, feedIdBefore);
        assert.strictEqual(jf.items[0].url, 'https://openvibe.blog/@dan/new-name');
        assert.match((await t.get('/@dan/feed.xml')).text, new RegExp(`<guid isPermaLink="false">${feedIdBefore}</guid>`));
        assert.strictEqual((await t.events('blog.post.updated')).length, 1, 'a canonical change of a published post is an update');
        const docs = await t.events('blog.index_document.upserted');
        assert.strictEqual(docs[docs.length - 1].payload.canonical_url, 'https://openvibe.blog/@dan/new-name');
    });

    await check('a second rename collapses the chain: every old path goes straight to the newest', async () => {
        await t.get(`/api/v1/posts/${post.id}`, { as: dan, method: 'PATCH', json: { slug: 'newest-name' } });
        assert.strictEqual((await t.get('/@dan/old-name')).headers.get('location'), '/@dan/newest-name');
        assert.strictEqual((await t.get('/@dan/new-name')).headers.get('location'), '/@dan/newest-name');
        assert.deepStrictEqual((await t.ctx.store.redirects.history(post.id)).map((h) => h.path).sort(), ['/@dan/new-name', '/@dan/old-name']);
    });

    await check('a new post may take a freed slug; the redirect then yields to it', async () => {
        const p2 = (await t.get('/api/v1/blogs/dan/posts', { as: dan, json: { title: 'Old name', body: LONG } })).json().post;
        assert.strictEqual(p2.slug, 'old-name');
        await t.get(`/api/v1/posts/${p2.id}/publish`, { as: dan, json: {} });
        assert.strictEqual((await t.get('/@dan/old-name')).status, 200);
    });

    await check('a redirect never reveals the new slug of a post the reader may not see', async () => {
        await t.get(`/api/v1/posts/${post.id}`, { as: dan, method: 'PATCH', json: { visibility: 'private' } });
        const r = await t.get('/@dan/new-name');
        assert.strictEqual(r.status, 404);
        assert.strictEqual(r.headers.get('location'), null);
        await t.get(`/api/v1/posts/${post.id}`, { as: dan, method: 'PATCH', json: { visibility: 'public' } });
    });

    await check('attached media renders as a figure while Media has it', async () => {
        const a = await t.get(`/api/v1/posts/${post.id}/attachments`, { as: dan, json: { media_id: MED_A, alt: 'A comet' } });
        assert.strictEqual(a.status, 201, a.text);
        await t.get(`/api/v1/posts/${post.id}/attachments`, { as: dan, json: { media_id: MED_B, role: 'cover', alt: 'Cover' } });
        const bad = await t.get(`/api/v1/posts/${post.id}/attachments`, { as: dan, json: { media_id: 'https://evil.example/x.png' } });
        assert.strictEqual(bad.status, 422);
        t.media.objects.set(MED_A, 'ready');
        t.media.objects.set(MED_B, 'ready');
        await t.ctx.worker.verifyMedia();
        const page = await t.get('/@dan/newest-name');
        assert.match(page.text, new RegExp(`<img src="https://openvibe.media/o/${MED_A}" alt="A comet"`));
        assert.match(page.text, /data-state="available"/);
    });

    await check('Media down: nothing changes (check_failed), the image is not declared missing', async () => {
        t.media.setDown(true);
        const out = await t.ctx.worker.verifyMedia();
        assert.ok(out[0].results.every((r) => r.outcome === 'check_failed'));
        t.media.setDown(false);
        assert.doesNotMatch((await t.get('/@dan/newest-name')).text, /no longer available/);
    });

    await check('Media deleted the object: an explicit broken-asset state in the page, JSON, feed and editor', async () => {
        t.media.objects.set(MED_A, 'deleted');
        t.media.objects.set(MED_B, 'gone');
        const out = await t.ctx.worker.verifyMedia();
        assert.deepStrictEqual(out[0].results.map((r) => `${r.outcome}:${r.reason}`).sort(), ['broken:deleted', 'broken:not_found']);
        const page = await t.get('/@dan/newest-name');
        assert.match(page.text, new RegExp(`data-media-id="${MED_A}" data-state="broken"`));
        assert.match(page.text, /This media is no longer available\./);
        assert.doesNotMatch(page.text, new RegExp(`<img src="https://openvibe.media/o/${MED_A}"`));
        // A broken cover is never advertised: og:image falls back to the site's share card (openvibe-shared 4.0.0).
        assert.doesNotMatch(page.text, new RegExp(`og:image" content="[^"]*${MED_A}`), 'a broken cover is not advertised');
        assert.match(page.text, /og:image" content="[^"]*\/shared\/social\/blog\.jpg/);
        const json = (await t.get('/@dan/newest-name.json')).json();
        const m = json.media.find((x) => x.media_id === MED_A);
        assert.strictEqual(m.state, 'broken');
        assert.strictEqual(m.broken_reason, 'deleted');
        assert.strictEqual(m.url, null);
        assert.match((await t.get('/@dan/feed.json')).text, /no longer available/);
        const item = (await t.get('/@dan/feed.json')).json().items.find((entry) => entry.id === feedIdBefore);
        assert.strictEqual(typeof item.content_html, 'string', 'feeds receive the rendered HTML, not the block result object');
        assert.match(item.content_html, /data-state="broken"/);
        for (const path of ['/@dan/feed.xml', '/@dan/atom.xml']) {
            assert.match((await t.get(path)).text, /no longer available/);
        }
        const editor = await t.get(`/write/posts/${post.id}`, { as: dan });
        assert.match(editor.text, /unavailable \(deleted\)/);
    });

    await check('an id in the text that is not attached says so', async () => {
        const p = (await t.get('/api/v1/blogs/dan/posts', { as: dan, json: { title: 'Dangling', body: `[[media:${MED_B}]]\n\n${LONG}` } })).json().post;
        await t.get(`/api/v1/posts/${p.id}/publish`, { as: dan, json: {} });
        assert.match((await t.get('/@dan/dangling')).text, /data-state="not_attached"/);
    });

    await check('a draft follows its title; a published post keeps its address until someone changes it', async () => {
        const d = (await t.get('/api/v1/blogs/dan/posts', { as: dan, json: { title: 'First try', body: LONG } })).json().post;
        assert.strictEqual(d.slug, 'first-try');
        const head = (await t.get(`/api/v1/posts/${d.id}`, { as: dan })).json().post.revision;
        // the editor's form sends the address it showed: unchanged, so the draft follows the new title
        const r = await t.get(`/api/v1/posts/${d.id}`, { as: dan, method: 'PATCH', json: { title: 'A better title', slug: 'first-try', expectedRevision: head } });
        assert.strictEqual(r.status, 200, r.text);
        assert.strictEqual(r.json().post.slug, 'a-better-title');
        await t.get(`/api/v1/posts/${d.id}/publish`, { as: dan, json: {} });
        const head2 = (await t.get(`/api/v1/posts/${d.id}`, { as: dan })).json().post.revision;
        const r2 = await t.get(`/api/v1/posts/${d.id}`, { as: dan, method: 'PATCH', json: { title: 'Renamed after publishing', slug: 'a-better-title', expectedRevision: head2 } });
        assert.strictEqual(r2.json().post.slug, 'a-better-title', 'a published link never moves by itself');
    });

    await check('the editor offers "Match the title" beside the address', async () => {
        const page = await t.get(`/write/posts/${post.id}`, { as: dan });
        assert.strictEqual(page.status, 200);
        assert.match(page.text, /<button type="button" class="ed-slug-match" data-slug-match hidden>Match the title<\/button>/);
        assert.match(page.text, /data-published="1"/);
    });

    await t.close();
    done();
})();
