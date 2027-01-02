'use strict';
// A cover is cropped to a card's shape, a wide opening, a banner: the writer says which part stays in view, that all of it
// shows, or its shape on the post's page. Through POST, PATCH, the preview, the JSON twin, the home's card and the API guide.
const assert = require('node:assert/strict');
const { boot, check, done } = require('./helpers/boot');
const read = (r, status) => { assert.equal(r.status, status, r.text); return r.json(); };
(async () => {
    let tick = 0;
    const t = await boot({ entitlementCheck: async () => false, limitsNow: () => Date.now() + tick++ * 61000 });
    try {
        const writer = t.network.addUser('covermaker');
        read(await t.get('/api/v1/blogs', { as: writer, json: {} }), 201);
        const patch = (p, n, fields) => t.get('/api/v1/posts/' + p.id, { as: writer, method: 'PATCH', json: { expected_revision: n, ...fields } });
        const preview = async (p) => { const r = await t.get('/api/v1/posts/' + p.id + '/preview', { as: writer }); assert.equal(r.status, 200, r.text); return r.text; };
        const MED = 'med_01M8J8KRZZEZFYHP1Q4C0JKFF1';

        await check('POST keeps it, PATCH changes only what it names, null clears it, and a wrong word is said', async () => {
            const p = read(await t.get('/api/v1/blogs/covermaker/posts', { as: writer, json: { title: 'A screenshot', body: 'Words.', layout: 'devblog', cover: { focus: 'left bottom', ratio: '16:9' } } }), 201).post;
            assert.deepEqual(p.cover, { focus: 'left bottom', ratio: '16:9' });
            let out = read(await patch(p, 1, { cover: { fit: 'whole', ratio: null } }), 200).post;
            assert.deepEqual(out.cover, { focus: 'left bottom', fit: 'whole' });
            out = read(await patch(p, 2, { title: 'A screenshot, sharper' }), 200).post;
            assert.deepEqual(out.cover, { focus: 'left bottom', fit: 'whole' }, 'an edit that does not name it keeps it');
            const no = await patch(p, 3, { cover: { focus: 'down there' } });
            assert.equal(no.status, 422);
            assert.match(no.text, /cover\.focus is the part that must stay visible/);
            assert.equal((await patch(p, 3, { cover: { ratio: '90:1' } })).status, 422);
            assert.equal((await patch(p, 3, { cover: { fit: 'stretch' } })).status, 422);
            assert.equal(read(await patch(p, 3, { cover: null }), 200).post.cover, null);
        });

        await check('the post\'s page, the head, the card on the index and the twin carry it', async () => {
            const covers = require('../server/domain/covers');
            const home = require('../server/render/home');
            const p = read(await t.get('/api/v1/blogs/covermaker/posts', { as: writer, json: { title: 'With a cover', body: 'Words.', cover: { focus: '30% 80%', ratio: '21:9' } } }), 201).post;
            read(await t.get('/api/v1/posts/' + p.id + '/publish', { as: writer, json: {} }), 200);
            assert.deepEqual(read(await t.get('/@covermaker/' + p.slug + '.json'), 200).cover, { focus: '30% 80%', ratio: '21:9' });
            assert.ok(!(await preview(p)).includes('data-cover-ratio'), 'no cover, nothing to place');
            assert.equal(covers.figureAttrs({ focus: '30% 80%', ratio: '21:9' }), ' style="--cover-ratio:21 / 9;--cover-at:30% 80%" data-cover-ratio');
            const item = { post: { id: p.id, slug: p.slug, published_at: '2027-01-02T00:00:00.000Z' }, rev: { content: 'Words.', fields: { title: 'With a cover', cover: { focus: 'left bottom', fit: 'whole' } } }, url: '/x', author: null, tags: [], categories: [], art: { url: 'https://openvibe.media/o/' + MED }, blog: { kind: 'member' } };
            const list = home.indexList({ items: [item, item], pager: null });
            assert.match(list, /ovdb-hero[^>]*--ovdb-at:left bottom;--ovdb-fit:contain;/, 'the banner');
            assert.match(list, /ovdb-card-art is-cover[^>]*--ovdb-at:left bottom;--ovdb-fit:contain;/, 'the card');
        });

        await check('the API guide and /openapi.json say it', async () => {
            const guide = (await t.get('/docs/api.md')).text;
            assert.match(guide, /\| `cover` \| .*"focus": "left bottom"/);
            const api = read(await t.get('/openapi.json'), 200);
            assert.ok(JSON.stringify(api).includes('"whole shows all of it"'));
        });
    } finally { await t.close(); }
    done();
})().catch((e) => { console.error(e); process.exit(1); });
