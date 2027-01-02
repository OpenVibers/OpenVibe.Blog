'use strict';
const assert = require('node:assert/strict');
const { boot, check, done } = require('./helpers/boot');
const { SCENES } = require('openvibe-shared/title-hand');
const look = (p) => ({ art: p.art, layout: p.layout, site: p.site });
const read = (r, status) => { assert.equal(r.status, status, r.text); return r.json(); };
(async () => {
    let tick = 0;
    const t = await boot({ entitlementCheck: async () => false, limitsNow: () => Date.now() + tick++ * 61000 });
    try {
        const writer = t.network.addUser('lookwriter'), other = t.network.addUser('lookreader');
        read(await t.get('/api/v1/blogs', { as: writer, json: {} }), 201);
        const create = async (title, fields = {}) => read(await t.get('/api/v1/blogs/lookwriter/posts', {
            as: writer, json: { title, body: 'A post with its own look.', ...fields },
        }), 201);
        const get = (p, as) => t.get('/api/v1/posts/' + p.id, as ? { as } : {});
        const page = (p, as) => t.get('/@lookwriter/' + p.slug + '.json', as ? { as } : {});
        const patch = (p, n, fields) => t.get('/api/v1/posts/' + p.id, { as: writer, method: 'PATCH', json: { expected_revision: n, ...fields } });
        const publish = (p, json = {}) => t.get('/api/v1/posts/' + p.id + '/publish', { as: writer, json });

        await check('every hand-letter scene round-trips in writer and published answers', async () => {
            for (const [scene, sc] of Object.entries(SCENES)) {
                // Every line the scene needs (a boarding pass needs three), each within its length.
                const words = Object.fromEntries(Object.keys(sc.slots).filter(k => sc.slots[k].needed).map(k => [k, 'Hello world'.slice(0, sc.slots[k].max)]));
                const want = { layout: 'devblog', site: 'Look test', art: { scene, words, hue: 40 } };
                const made = await create('Look ' + scene, want);
                assert.deepEqual(look(made.post), want, scene + ' POST');
                assert.equal(made.post.revision, made.revision);
                assert.deepEqual(look(read(await get(made.post, writer), 200).post), want);
                const pub = read(await publish(made.post), 200).post;
                assert.deepEqual(look(pub), want);
                assert.deepEqual(look(read(await page(pub), 200)), want);
                assert.deepEqual(look(read(await get(pub), 200).post), want);
            }
        });

        await check('partial field and word edit preserve the rest; public still sees the published revision', async () => {
            const original = { layout: 'devblog', site: 'Look test', art: { hue: 20, kicker: 'First look', scene: 'homework', words: { text: 'First look', name: 'Writer', wrong: 'First' } } };
            const { post: p } = await create('A revision look', original);
            read(await publish(p), 200);
            const updated = { ...original, art: { ...original.art, hue: 40, words: { ...original.art.words, text: 'Second look' } } };
            let out = read(await patch(p, 1, { art: { hue: 40, words: { text: 'Second look' } } }), 200);
            assert.equal(out.revision, out.post.revision);
            assert.deepEqual(look(out.post), updated);
            assert.deepEqual(look(read(await get(p, writer), 200).post), updated);
            const old = read(await page(p), 200);
            assert.equal(old.revision, 1);
            assert.deepEqual(look(old), original);
            assert.deepEqual(look(read(await get(p, other), 200).post), original);
            const published = read(await publish(p, { revision: 1 }), 200).post;
            assert.equal(published.published_revision, 1);
            assert.equal(published.revision, 2);
            assert.deepEqual(look(published), updated, 'the writer DTO describes the named head, not the receipt');
            const stale = await patch(p, 1, { art: { hue: 84 } });
            assert.equal(stale.status, 412);
            assert.deepEqual(look(read(await get(p, writer), 200).post), updated);

            out = read(await patch(p, 2, { art: null }), 200);
            assert.deepEqual(look(out.post), { ...original, art: null });
            assert.deepEqual(look(read(await page(p), 200)), original);
            out = read(await t.get('/api/v1/posts/' + p.id + '/revert', { as: writer, json: { to_revision: 1, expected_revision: 3 } }), 201);
            assert.equal(out.revision, out.post.revision);
            assert.deepEqual(look(out.post), original);
            const cleared = read(await patch(p, out.revision, { art: null, layout: null, site: null }), 200);
            assert.deepEqual(look(cleared.post), { art: null, layout: null, site: null });
            read(await publish(p), 200);
            assert.deepEqual(look(read(await page(p), 200)), { art: null, layout: null, site: null });
        });

        await check('a full old-style look replaces a hand scene; a new scene requires its own words', async () => {
            const { post: p } = await create('Replace look', { art: { scene: 'homework', words: { text: 'First look' }, hue: 20 } });
            const invalid = await patch(p, 1, { art: { scene: 'ransom' } });
            assert.equal(invalid.status, 422);
            const replacement = { style: 'neon', hue: 99, kicker: 'New look' };
            assert.deepEqual(read(await patch(p, 1, { art: replacement }), 200).post.art, replacement);
            const full = { style: null, hue: 77, kicker: null, scene: 'homework', words: { text: 'Fresh scene', name: 'Writer' } };
            const kept = { hue: 77, scene: 'homework', words: { text: 'Fresh scene', name: 'Writer' } };
            assert.deepEqual(read(await patch(p, 2, { art: full }), 200).post.art, kept);
            assert.deepEqual(read(await patch(p, 3, { art: { hue: 40 } }), 200).post.art, { ...kept, hue: 40 });
            assert.deepEqual(read(await patch(p, 4, { art: { words: { name: null } } }), 200).post.art, { ...kept, hue: 40, words: { text: 'Fresh scene' } });
            assert.equal((await patch(p, 5, { art: { words: { text: null } } })).status, 422);
        });

        await check('ordinary posts get nulls; private and draft looks stay out of public answers', async () => {
            const { post: old } = await create('Ordinary post');
            assert.deepEqual(look(old), { art: null, layout: null, site: null });
            read(await publish(old), 200);
            assert.deepEqual(look(read(await page(old), 200)), { art: null, layout: null, site: null });
            const safe = { layout: 'devblog', site: 'private-look-marker', art: { style: 'stamp', kicker: 'private-look-marker' } };
            const { post: priv } = await create('Private look', { visibility: 'private', ...safe });
            const { post: draft } = await create('Draft look', safe);
            read(await publish(priv), 200);
            assert.deepEqual(look(read(await get(priv, writer), 200).post), safe);
            for (const p of [priv, draft]) {
                for (const as of [null, other]) {
                    for (const r of [await get(p, as), await page(p, as)]) {
                        assert.equal(r.status, 404);
                        assert.ok(!r.text.includes('private-look-marker'));
                    }
                }
            }
            const list = await t.get('/api/v1/blogs/lookwriter/posts');
            assert.equal(list.status, 200);
            assert.ok(!list.text.includes('private-look-marker'));
        });

        await check('OpenAPI and guide name returned and accepted presentation fields and partial art', async () => {
            const doc = read(await t.get('/openapi.json'), 200);
            const reply = doc.components.schemas.Post.properties;
            const schema = doc.paths['/api/v1/posts/{id}'].patch.requestBody.content['application/json'].schema;
            const request = schema.properties;
            assert.deepEqual(schema.examples[0], { expected_revision: 1, art: { hue: 40 } });
            for (const k of ['art', 'layout', 'site']) { assert.ok(reply[k].type.includes('null')); assert.ok(request[k].type.includes('null')); }
            const guide = await t.get('/docs/api.md');
            assert.match(guide.text, /"art": \{ "hue": 40 \}/);
        });
    } finally { await t.close(); }
    done();
})().catch(e => { console.error(e); process.exit(1); });
