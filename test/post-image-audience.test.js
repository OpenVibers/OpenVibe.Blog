'use strict';
/**
 * A picture sent for a post is kept in Media at no wider an audience than the post's own: a draft's, a members-only
 * post's and a private post's picture must not be handed to Media as public, where its URL can be opened by anyone,
 * signed in or not. A published public post's picture stays public, and an unlisted one's stays unlisted (anyone
 * with the link, as with the post itself).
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

    await done(t);
})();
