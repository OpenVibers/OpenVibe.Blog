'use strict';
/**
 * A new cover from the editor (12-13, Blog plan B5; the owner on the covers: "bland, boring"): on the official blog's
 * posts, someone who may edit the post sees a Cover card (the current cover, a style, Make a new cover) and gets a new
 * cover in that style (covers.make, which replaces the old one). A member's blog has no card and no route (covers are
 * drawn on Blog's own budget).
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

(async () => {
    const made = [];
    const covers = {
        enabled: true, styleFor: () => ({ id: 'clay' }),
        async make(viewer, post, opts) { made.push({ post: post.id, ...opts }); return { mediaId: 'med_01JAB2C3D4E5F6G7H8J9K0MNPQ', composed: !!opts.shot, art: 'ai', style: opts.styleId === 'any' ? 'neon' : opts.styleId }; },
    };
    const t = await boot({ covers });
    const lead = t.official;
    let postId;

    await check('the official blog\'s post editor has the Cover card', async () => {
        const r = await t.get('/api/v1/blogs/openvibe/posts', { as: lead, json: { title: 'Pick your button icon', body: 'Words about icons.' } });
        assert.strictEqual(r.status, 201, r.text);
        postId = r.json().post.id;
        const page = await t.get(`/write/posts/${postId}`, { as: lead });
        assert.match(page.text, /<h2 id="ed-cover-h">Cover<\/h2>/);
        assert.match(page.text, /<option value="any" selected>Surprise me<\/option>/);
        assert.match(page.text, /<option value="clay">Clay<\/option>/);
        assert.match(page.text, /Make a new cover/);
    });

    await check('Make a new cover draws one in the chosen style and says so', async () => {
        const r = await t.get(`/write/posts/${postId}/cover`, { as: lead, method: 'POST', form: { _csrf: t.csrf(lead), style: 'clay' } });
        assert.strictEqual(r.status, 303, r.text);
        assert.match(String(r.headers.location || (r.headers.get && r.headers.get('location')) || ''), /New%20cover%20made%20\(clay\)/);
        assert.deepStrictEqual([made.at(-1).post, made.at(-1).styleId, made.at(-1).title], [postId, 'clay', 'Pick your button icon']);
        await t.get(`/write/posts/${postId}/cover`, { as: lead, method: 'POST', form: { _csrf: t.csrf(lead), style: 'not-a-style' } });
        assert.strictEqual(made.at(-1).styleId, 'any', 'an unknown style is a surprise');
    });

    await check('a member\'s blog has no card and no route', async () => {
        const fay = t.network.addUser('fay', { display_name: 'Fay' });
        await t.get('/api/v1/blogs', { as: fay, json: {} });
        const r = await t.get('/api/v1/blogs/fay/posts', { as: fay, json: { title: 'Mine', body: 'Words.' } });
        const id = r.json().post.id;
        const page = await t.get(`/write/posts/${id}`, { as: fay });
        assert.doesNotMatch(page.text, /ed-cover-h/);
        const n = made.length;
        const post = await t.get(`/write/posts/${id}/cover`, { as: fay, method: 'POST', form: { _csrf: t.csrf(fay), style: 'clay' } });
        assert.strictEqual(post.status, 404);
        assert.strictEqual(made.length, n, 'nothing drawn');
    });

    await done(t);
})();
