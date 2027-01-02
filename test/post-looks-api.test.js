'use strict';
// A post's look (files plan 0102, C1) through the API, the JSON twin, the preview, /openapi.json, the editor's form and
// the API guide: every preset the guide offers is sent as the guide writes it, and its page wears it.
const assert = require('node:assert/strict');
const { boot, check, done } = require('./helpers/boot');
const looks = require('../server/domain/looks');
const read = (r, status) => { assert.equal(r.status, status, r.text); return r.json(); };
(async () => {
    let tick = 0;
    const t = await boot({ entitlementCheck: async () => false, limitsNow: () => Date.now() + tick++ * 61000 });
    try {
        const writer = t.network.addUser('lookmaker'), other = t.network.addUser('lookseer');
        read(await t.get('/api/v1/blogs', { as: writer, json: {} }), 201);
        const body = 'Opening words.\n\n## What happened\n\nIt broke.\n\n## What we changed\n\nWe mended it.\n\n## What is next\n\nWatch it.';
        const create = async (title, fields = {}) => read(await t.get('/api/v1/blogs/lookmaker/posts', { as: writer, json: { title, body, ...fields } }), 201).post;
        const patch = (p, n, fields) => t.get('/api/v1/posts/' + p.id, { as: writer, method: 'PATCH', json: { expected_revision: n, ...fields } });
        const publish = (p) => t.get('/api/v1/posts/' + p.id + '/publish', { as: writer, json: {} });
        const preview = async (p) => { const r = await t.get('/api/v1/posts/' + p.id + '/preview', { as: writer }); assert.equal(r.status, 200, r.text); return r.text; };

        await check('POST keeps the look; PATCH changes parts, a null part goes back to the preset, null clears it', async () => {
            const p = await create('An incident report', { look: { preset: 'report', accent: 210, width: 'full' } });
            assert.deepEqual(p.look, { preset: 'report', accent: 210, width: 'full' });
            let out = read(await patch(p, 1, { look: { font: 'serif', width: null } }), 200).post;
            assert.deepEqual(out.look, { preset: 'report', accent: 210, font: 'serif' });
            out = read(await patch(p, 2, { title: 'An incident report, mended' }), 200).post;
            assert.deepEqual(out.look, { preset: 'report', accent: 210, font: 'serif' }, 'an edit that does not name the look keeps it');
            out = read(await patch(p, 3, { layout: 'article' }), 200).post;
            assert.deepEqual(out.look, { preset: 'story', accent: 210, font: 'serif' }, 'a layout sent alone names its preset: article is story');
            assert.equal((await patch(p, 4, { look: { preset: 'poster' } })).status, 422);
            assert.equal((await patch(p, 4, { look: { preset: 'note', density: 'packed' } })).status, 422);
            out = read(await patch(p, 4, { look: { preset: 'report' } }), 200).post;
            const html = await preview(out);
            assert.ok(html.includes('look look-report') && html.includes('/css/looks.css?v=') && html.includes('About this report'), 'the preview wears it');
            read(await publish(out), 200);
            const twin = read(await t.get('/@lookmaker/' + out.slug + '.json'), 200);
            assert.deepEqual(twin.look, { preset: 'report', accent: 210, font: 'serif' }, 'the JSON twin says the look');
            assert.deepEqual(read(await t.get('/api/v1/posts/' + p.id, { as: other }), 200).post.look, twin.look);
            out = read(await patch(p, 5, { look: null }), 200).post;
            assert.equal(out.look, null);
            assert.ok(!(await preview(out)).includes('looks.css'), 'cleared: the page is a plain post again');
            const plain = await create('No look at all');
            assert.equal(plain.look, null);
        });

        await check('a private post\'s look stays with its writer', async () => {
            const p = await create('Private report', { visibility: 'private', look: { preset: 'report' }, body: 'private-look-words ' + body });
            read(await publish(p), 200);
            assert.ok((await preview(p)).includes('look-report'), 'its writer sees it');
            for (const as of [null, other]) {
                for (const r of [await t.get('/api/v1/posts/' + p.id, as ? { as } : {}), await t.get('/@lookmaker/' + p.slug + '.json', as ? { as } : {}), await t.get('/@lookmaker/' + p.slug, as ? { as } : {}), await t.get('/api/v1/posts/' + p.id + '/preview', as ? { as } : {})]) {
                    assert.ok(r.status >= 400, `${r.status} for ${as ? 'another member' : 'an anon'}`);
                    assert.ok(!r.text.includes('private-look-words') && !r.text.includes('look-report'), 'nothing of it shows');
                }
            }
        });

        await check('the editor\'s Look card saves a look, and Usual clears it, without script', async () => {
            const csrf = t.csrf(writer);
            const p = await create('Made in the editor');
            const form = await t.get('/write/posts/' + p.id, { as: writer });
            assert.match(form.text, /<section class="ed-card ed-look"[\s\S]*name="look_preset" value="guide"/);
            const save = (fields) => t.get('/write/posts/' + p.id, { as: writer, form: { _csrf: csrf, title: 'Made in the editor', body, ...fields } });
            assert.equal((await save({ expectedRevision: '1', look_preset: 'guide', look_accent: '40', look_numbers: 'no', look_width: '' })).status, 303);
            assert.deepEqual(read(await t.get('/api/v1/posts/' + p.id, { as: writer }), 200).post.look, { preset: 'guide', accent: 40, numbers: false });
            assert.equal((await save({ expectedRevision: '2', look_preset: '' })).status, 303);
            assert.equal(read(await t.get('/api/v1/posts/' + p.id, { as: writer }), 200).post.look, null);
        });

        await check('the editor puts a knob back to the preset\'s: Colour cleared, "The preset\'s" chosen', async () => {
            const csrf = t.csrf(writer);
            const p = await create('A report to reset', { look: { preset: 'report', accent: 210, width: 'full' } });
            const save = (fields) => t.get('/write/posts/' + p.id, { as: writer, form: { _csrf: csrf, title: 'A report to reset', body, ...fields } });
            // The whole card, as the form sends it: every knob, the empty ones as ''.
            const card = (over) => Object.fromEntries([['look_preset', 'report'], ...looks.KNOBS.map((k) => [`look_${k}`, '']), ...Object.entries(over)]);
            assert.equal((await save({ expectedRevision: '1', ...card({ look_width: 'full' }) })).status, 303);
            let out = read(await t.get('/api/v1/posts/' + p.id, { as: writer }), 200).post;
            assert.deepEqual(out.look, { preset: 'report', width: 'full' }, 'Colour cleared: the theme\'s colour again');
            assert.ok(!(await preview(out)).includes('--look-h:210'), 'the page no longer wears 210');
            assert.equal((await save({ expectedRevision: '2', ...card({}) })).status, 303);
            out = read(await t.get('/api/v1/posts/' + p.id, { as: writer }), 200).post;
            assert.deepEqual(out.look, { preset: 'report' }, '"The preset\'s" width: the report\'s own');
            assert.ok((await preview(out)).includes('data-look-width="wide"'), 'the page is the report\'s width again');
        });

        await check('every preset the guide offers, sent as the guide writes it, wears its look', async () => {
            const guide = (await t.get('/docs/api.md')).text;
            const tries = [...guide.matchAll(/^\| `([a-z]+)` \| [^|]+ \| `(\{"look":[^`]+\})` \|$/gm)].map((m) => [m[1], JSON.parse(m[2])]);
            assert.deepEqual(tries.map(([k]) => k), Object.keys(looks.PRESETS), 'the guide shows each preset once');
            for (const [preset, json] of tries) {
                const p = await create(`A ${preset}`, json);
                assert.deepEqual(p.look, json.look, preset);
                const html = await preview(p);
                assert.ok(html.includes(`look look-${preset}`), `${preset}: the page wears it`);
            }
            for (const k of [...looks.KNOBS, 'post.look']) assert.ok(guide.includes('`' + k + '`'), `the guide names ${k}`);
            assert.ok(guide.includes('`devblog` takes `accent` and `shelf` only.'), 'the guide says what devblog takes, from looks.TAKES');
        });

        await check('/openapi.json takes and returns the look', async () => {
            const doc = read(await t.get('/openapi.json'), 200);
            const reply = doc.components.schemas.Post.properties.look;
            const request = doc.paths['/api/v1/posts/{id}'].patch.requestBody.content['application/json'].schema.properties.look;
            const made = doc.paths['/api/v1/blogs/{handle}/posts'].post.requestBody.content['application/json'].schema.properties.look;
            for (const s of [reply, request, made]) {
                assert.ok(s.type.includes('null'));
                assert.deepEqual(s.properties.preset.enum, Object.keys(looks.PRESETS));
                assert.deepEqual(Object.keys(s.properties).sort(), ['preset', ...looks.KNOBS].sort());
            }
        });
    } finally { await t.close(); }
    done();
})().catch(e => { console.error(e); process.exit(1); });
