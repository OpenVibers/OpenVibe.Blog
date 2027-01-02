'use strict';
/**
 * A picture sent for a post is kept in Media at no wider an audience than the post's own: a draft's, a members-only
 * post's and a private post's picture must not be handed to Media as public, where its URL can be opened by anyone,
 * signed in or not. A published public post's picture stays public, and an unlisted one's stays unlisted (anyone
 * with the link, as with the post itself). After that the picture follows its post (domain/file-visibility.js): a
 * draft's picture opens in Media when the post is published, and closes again when it is taken back.
 */
const assert = require('assert');
const sharp = require('sharp');
const { boot, check, done } = require('./helpers/boot');

const MED = (n) => `med_01MB${String(n).padStart(22, '0')}`;
const BODY = 'Open words on the bridge. '.repeat(20);

(async () => {
    const kept = [];
    let media = null;
    const t = await boot({
        env: { BLOG_WORKER: 'off' },
        imageUpload: async (buf, opts) => { const id = MED(kept.length + 1); kept.push({ id, buf, opts }); media.objects.set(id, 'ready'); return { id }; },
    });
    media = t.media;
    const alice = t.network.addUser('alice');
    await t.get('/api/v1/blogs', { as: alice, json: {} });
    const photo = await sharp({ create: { width: 120, height: 80, channels: 3, background: '#2468ac' } }).png().toBuffer();

    const make = async (fields, publish = false) => {
        const r = await t.get('/api/v1/blogs/alice/posts', { as: alice, json: { body: BODY, ...fields } });
        assert.strictEqual(r.status, 201, r.text.slice(0, 300));
        const p = r.json().post;
        if (publish) {
            const live = await t.get(`/api/v1/posts/${p.id}/publish`, { as: alice, json: {} });
            assert.strictEqual(live.status, 200, live.text.slice(0, 300));
        }
        return p;
    };
    // The Media visibility a picture for this post was kept at.
    const keptAs = async (post) => {
        const n = kept.length;
        const r = await t.get(`/api/v1/posts/${post.id}/images?alt=${encodeURIComponent('The arm, mid-wave')}`,
            { as: alice, method: 'POST', body: photo, headers: { 'content-type': 'image/png' } });
        assert.strictEqual(r.status, 201, r.text.slice(0, 300));
        assert.strictEqual(kept.length, n + 1, 'the picture was kept');
        return kept[kept.length - 1].opts.visibility;
    };

    await check('a draft post\u2019s picture is kept private in Media, not public', async () => {
        assert.strictEqual(await keptAs(await make({ title: 'Still a draft' })), 'private');
    });

    await check('a members-only or private published post\u2019s picture is kept private, not public', async () => {
        assert.strictEqual(await keptAs(await make({ title: 'Members only', visibility: 'members' }, true)), 'private');
        assert.strictEqual(await keptAs(await make({ title: 'Only me', visibility: 'private' }, true)), 'private');
    });

    await check('a published public post\u2019s picture is public, and an unlisted one\u2019s is unlisted', async () => {
        assert.strictEqual(await keptAs(await make({ title: 'Out in the open', visibility: 'public' }, true)), 'public');
        assert.strictEqual(await keptAs(await make({ title: 'Anyone with the link', visibility: 'unlisted' }, true)), 'unlisted');
    });

    await check('an unpublished post\u2019s picture is kept private again', async () => {
        const p = await make({ title: 'Out, then back in', visibility: 'public' }, true);
        const gone = await t.get(`/api/v1/posts/${p.id}/unpublish`, { as: alice, json: {} });
        assert.strictEqual(gone.status, 200, gone.text.slice(0, 300));
        assert.strictEqual(await keptAs(p), 'private');
    });

    // Media's rule for GET /o/:id (OpenVibe.Media server/objects/routes.js): public and unlisted objects openly, a
    // private one only with a signature, which a post page never carries. What a reader's browser gets, then.
    const told = (id) => media.visibility.filter((c) => c.id === id).map((c) => c.visibility);
    const opensFor = (id) => { const now = [kept.find((k) => k.id === id).opts.visibility, ...told(id)].pop(); return now === 'public' || now === 'unlisted'; };
    const files = t.ctx.fileVisibility;

    await check('post-images::draft-picture-after-publish: a draft\u2019s picture opens when the post goes out, and closes when it is taken back', async () => {
        const p = await make({ title: 'The bridge, drafted', visibility: 'public' });
        const r = await t.get(`/api/v1/posts/${p.id}/images?alt=${encodeURIComponent('The bridge')}`,
            { as: alice, method: 'POST', body: photo, headers: { 'content-type': 'image/png' } });
        assert.strictEqual(r.status, 201, r.text.slice(0, 300));
        const { image, block, attachment } = r.json();
        assert.deepStrictEqual([image.width, image.height, opensFor(image.media_id)], [120, 80, false], 'private while a draft');
        await files.run();
        assert.deepStrictEqual(told(image.media_id), [], 'a draft\u2019s picture is not opened');
        const saved = await t.get(`/api/v1/posts/${p.id}`, { as: alice, method: 'PATCH', json: { expectedRevision: 1, body: `${BODY}\n\n${block}` } });
        assert.strictEqual(saved.status, 200, saved.text.slice(0, 300));
        const live = await t.get(`/api/v1/posts/${p.id}/publish`, { as: alice, json: {} });
        assert.strictEqual(live.status, 200, live.text.slice(0, 300));
        await files.run();
        const page = (await t.get(new URL(live.json().post.url).pathname)).text;
        assert.match(page, new RegExp(`<img src="https://openvibe\\.media/o/${image.media_id}"[^>]* width="120" height="80"`));
        assert.ok(opensFor(image.media_id), `the reader\u2019s image opens once the post is public: ${JSON.stringify(told(image.media_id))}`);
        assert.deepStrictEqual(told(image.media_id), ['public']);

        const patch = (json) => t.get(`/api/v1/posts/${p.id}`, { as: alice, method: 'PATCH', json });
        assert.strictEqual((await patch({ visibility: 'members' })).status, 200);
        await files.run();
        assert.ok(!opensFor(image.media_id), 'members-only closes it');
        assert.strictEqual((await patch({ visibility: 'unlisted' })).status, 200);
        await files.run();
        assert.deepStrictEqual(told(image.media_id).slice(-1), ['unlisted'], 'an unlisted post\u2019s picture is unlisted, never public');
        assert.strictEqual((await patch({ visibility: 'public' })).status, 200);
        await files.run();
        assert.strictEqual((await t.get(`/api/v1/posts/${p.id}/unpublish`, { as: alice, json: {} })).status, 200);
        await files.run();
        assert.deepStrictEqual(told(image.media_id), ['public', 'private', 'unlisted', 'public', 'private']);
        assert.ok(!opensFor(image.media_id), 'taken back: closed again');

        assert.strictEqual((await t.get(`/api/v1/posts/${p.id}/publish`, { as: alice, json: {} })).status, 200);
        await files.run();
        assert.ok(opensFor(image.media_id));
        const off = await t.get(`/api/v1/posts/${p.id}/attachments/${attachment.id}`, { as: alice, method: 'DELETE' });
        assert.strictEqual(off.status, 200, off.text.slice(0, 300));
        await files.run();
        assert.ok(!opensFor(image.media_id), 'a picture taken off its post closes');
    });

    await check('published first, then attached: the picture is public at once, and Media is not asked again', async () => {
        const p = await make({ title: 'The bridge, live', visibility: 'public' }, true);
        assert.strictEqual(await keptAs(p), 'public');
        const id = kept[kept.length - 1].id;
        await files.run();
        assert.deepStrictEqual([opensFor(id), told(id)], [true, []]);
    });

    await check('a picture attached by hand (no row of its own) is never touched in Media', async () => {
        const p = await make({ title: 'Somebody else\u2019s shot', visibility: 'public' }, true);
        const other = MED(900);
        media.objects.set(other, 'ready');
        const r = await t.get(`/api/v1/posts/${p.id}/attachments`, { as: alice, json: { media_id: other, role: 'inline', alt: 'A shot' } });
        assert.ok([200, 201].includes(r.status), r.text.slice(0, 300));
        assert.strictEqual((await t.get(`/api/v1/posts/${p.id}/unpublish`, { as: alice, json: {} })).status, 200);
        await files.run();
        assert.deepStrictEqual(told(other), []);
    });

    await check('a draft\u2019s picture attached by hand to another blog\u2019s public post stays private', async () => {
        const p = await make({ title: 'Secret bridge' });
        const r = await t.get(`/api/v1/posts/${p.id}/images?alt=${encodeURIComponent('The bridge')}`,
            { as: alice, method: 'POST', body: photo, headers: { 'content-type': 'image/png' } });
        assert.strictEqual(r.status, 201, r.text.slice(0, 300));
        const id = r.json().image.media_id;
        const mallory = t.network.addUser('mallory');
        await t.get('/api/v1/blogs', { as: mallory, json: {} });
        const made = await t.get('/api/v1/blogs/mallory/posts', { as: mallory, json: { title: 'Borrowed', body: BODY } });
        assert.strictEqual(made.status, 201, made.text.slice(0, 300));
        const theirs = made.json().post;
        const on = await t.get(`/api/v1/posts/${theirs.id}/attachments`, { as: mallory, json: { media_id: id, role: 'inline', alt: 'Borrowed' } });
        assert.ok([200, 201].includes(on.status), on.text.slice(0, 300));
        assert.strictEqual((await t.get(`/api/v1/posts/${theirs.id}/publish`, { as: mallory, json: {} })).status, 200);
        await files.run();
        assert.deepStrictEqual([told(id), opensFor(id)], [[], false]);
    });

    await done(t);
})();
