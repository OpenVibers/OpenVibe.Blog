'use strict';
// Local app, scratch database, two synthetic title scenes. No real Media, AI, or outside image requests.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');
const { boot, check, done } = require('./helpers/boot');
const { titlePictureSvg, createTitlePictures } = require('../server/render/title-picture');

const homework = { title: 'A second thought', art: { scene: 'homework', hue: 18, words: { text: 'First draft|Second thought', wrong: 'draft', right: 'try again', grade: 'A' } } };
const plain = { title: 'Small things make the difference', art: { hue: 208, style: 'slab', kicker: 'A little better' } };
const BODY = 'Small changes add up. ' + 'A visitor can read these ordinary fixture words. '.repeat(20);
const MEDIA = 'med_01J8Z3K4M5N6P7Q8R9S0T1V2W3';
const meta = (html, property) => new RegExp(`<meta (?:property|name)="${property.replace(':', '\\:')}" content="([^"]*)"`).exec(html)?.[1];

(async () => {
    const t = await boot({ env: { BLOG_COVERS: '0' } });
    try {
        const alice = t.network.addUser('alice');
        await t.get('/api/v1/blogs', { as: alice, json: {} });
        const create = async (fields, publish = true) => {
            const r = await t.get('/api/v1/blogs/alice/posts', { as: alice, json: { body: BODY, layout: 'devblog', ...fields } });
            assert.equal(r.status, 201, r.text);
            const p = r.json().post;
            if (publish) assert.equal((await t.get(`/api/v1/posts/${p.id}/publish`, { as: alice, json: {} })).status, 200);
            return p;
        };
        const image = async (url) => {
            const u = new URL(url); assert.equal(u.origin, 'https://openvibe.blog');
            const r = await fetch(t.base + u.pathname);
            return { status: r.status, headers: r.headers, bytes: Buffer.from(await r.arrayBuffer()) };
        };
        const picturePath = (p, n = 1) => `/@alice/${p.slug}/title-picture/${n}.png`;
        const created = [];
        await check('homework and lettering share their real title picture, revision and dimensions', async () => {
            const pictures = t.ctx.publicRoutes.titlePictures;
            for (const [fields, name, sceneMarker] of [[homework, 'title-homework.png', /ovth-homework/], [plain, 'title-lettering.png', /ovdb-art-svg/]]) {
                const p = await create(fields); created.push(p);
                const page = await t.get(`/@alice/${p.slug}`);
                assert.equal(page.status, 200, page.text);
                assert.match(page.text, sceneMarker);
                const url = meta(page.text, 'og:image');
                assert.equal(url, 'https://openvibe.blog' + picturePath(p));
                assert.equal(meta(page.text, 'og:image:width'), '1200');
                assert.equal(meta(page.text, 'og:image:height'), '630');
                assert.equal(meta(page.text, 'og:image:alt'), fields.title);
                assert.equal(meta(page.text, 'twitter:card'), 'summary_large_image');
                assert.equal(meta(page.text, 'twitter:image'), url);
                assert.match(titlePictureSvg(fields), sceneMarker);
                const before = pictures.draws;
                const [a, b] = await Promise.all([image(url), image(url)]);
                assert.equal(a.status, 200); assert.equal(b.status, 200);
                assert.equal(a.headers.get('content-type'), 'image/png');
                assert.match(a.headers.get('cache-control'), /max-age=31536000/);
                assert.deepEqual(a.bytes, b.bytes);
                assert.equal(pictures.draws, before + 1, 'concurrent requests share one drawing');
                const c = await image(url);
                assert.deepEqual(c.bytes, a.bytes);
                assert.equal(pictures.draws, before + 1, 'second request does not draw again');
                const metaData = await sharp(a.bytes).metadata();
                assert.equal(metaData.width, 1200); assert.equal(metaData.height, 630);
                const stats = await sharp(a.bytes).stats();
                assert.ok(stats.channels.slice(0, 3).some(ch => ch.stdev > 12), 'the picture is not a blank field');
                if (process.env.BLOG_TITLE_PICTURE_FIXTURES) fs.writeFileSync(path.join(process.env.BLOG_TITLE_PICTURE_FIXTURES, name), a.bytes);
            }
        });
        await check('a revision changes the picture address and an unrelated revision is not found', async () => {
            const p = created[1];
            assert.equal((await t.get(picturePath(p, 99999))).status, 404);
            const edit = await t.get(`/api/v1/posts/${p.id}`, { as: alice, method: 'PATCH', json: { expected_revision: 1, title: 'Small changes matter' } });
            assert.equal(edit.status, 200, edit.text);
            assert.equal((await t.get(`/api/v1/posts/${p.id}/publish`, { as: alice, json: {} })).status, 200);
            const current = await t.get(`/@alice/${p.slug}`);
            assert.equal(meta(current.text, 'og:image'), 'https://openvibe.blog' + picturePath(p, 2));
            assert.equal((await t.get(picturePath(p))).status, 404);
            assert.equal((await image(meta(current.text, 'og:image'))).status, 200);
        });
        await check('an existing cover keeps its share URL', async () => {
            const p = await create({ title: 'A covered post' });
            const r = await t.get(`/api/v1/posts/${p.id}/attachments`, { as: alice, json: { media_id: MEDIA, role: 'cover', alt: 'A cover' } });
            assert.equal(r.status, 201, r.text);
            const page = await t.get(`/@alice/${p.slug}`);
            assert.equal(meta(page.text, 'og:image'), `https://openvibe.media/o/${MEDIA}`);
            assert.equal(meta(page.text, 'og:image:width'), undefined);
            assert.equal((await t.get(picturePath(p))).status, 404);
        });
        await check('draft, private and unlisted image routes use the same access gate as their page', async () => {
            for (const [title, visibility, publish] of [['A private note', 'private', true], ['A draft note', 'public', false], ['An unlisted note', 'unlisted', true]]) {
                const p = await create({ title, visibility }, publish);
                const page = await t.get(`/@alice/${p.slug}`);
                const anon = await t.get(picturePath(p));
                assert.equal(anon.status, page.status);
                assert.match(anon.headers.get('cache-control'), /no-store/);
                assert.equal(anon.status, visibility === 'unlisted' ? 200 : 404);
                const ownerPage = await t.get(`/@alice/${p.slug}`, { as: alice });
                const ownerImage = await t.get(picturePath(p), { as: alice });
                assert.equal(ownerImage.status, ownerPage.status);
                assert.equal(ownerImage.status, 200);
                assert.match(ownerImage.headers.get('cache-control'), /no-store/);
            }
        });
        await check('drawing cache is bounded and never draws two revisions of one post concurrently', async () => {
            let busy = 0, peak = 0, unblock;
            const pictures = createTitlePictures({ max: 1, draw: async () => {
                peak = Math.max(peak, ++busy);
                if (!unblock) await new Promise(resolve => { unblock = resolve; });
                busy--; return Buffer.from('fixture');
            } });
            const one = pictures.get('p', { number: 1, fields: {} });
            await new Promise(setImmediate);
            const two = pictures.get('p', { number: 2, fields: {} });
            unblock(); await Promise.all([one, two]);
            assert.equal(peak, 1);
            assert.equal(pictures.draws, 2);
            await pictures.get('p', { number: 1, fields: {} });
            assert.equal(pictures.draws, 3, 'old complete picture was evicted by the bound');
        });
    } finally { await t.close(); }
    done();
})();
