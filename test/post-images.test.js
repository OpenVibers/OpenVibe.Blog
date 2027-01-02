'use strict';
/**
 * Pictures and rich blocks with nothing but a blog key (2027-01-02, the owner: "how can we help the subagent know about
 * blog better like how to add images and rich elements to their blog post"): POST /api/v1/posts/:id/images takes the
 * picture's bytes, keeps it in Media without what a camera wrote into it, attaches it and answers with the line for the
 * body. The guide's blocks are all real: each is saved and drawn here as the guide writes it.
 */
const assert = require('assert');
const sharp = require('sharp');
const blocks = require('openvibe-publishing/blocks');
const { boot, check, done } = require('./helpers/boot');

const MED = (n) => `med_01MB${String(n).padStart(22, '0')}`;

(async () => {
    const kept = [];
    let media = null;
    const t = await boot({
        env: { BLOG_WORKER: 'off' },
        imageUpload: async (buf, opts) => { const id = MED(kept.length + 1); kept.push({ id, buf, opts }); media.objects.set(id, 'ready'); return { id }; },
    });
    media = t.media;
    const maticus = t.network.addUser('maticus');
    const sam = t.network.addUser('sam');
    const keyOf = async (who) => (await t.get('/write/keys', { as: who, method: 'POST', form: { _csrf: t.csrf(who), label: 'Release bot', ai: '0' } })).text.match(/ovbk_[A-Za-z0-9_-]{43}/)[0];
    const key = await keyOf(maticus);
    const other = await keyOf(sam);
    await t.get('/api/v1/blogs', { as: key, json: { handle: 'maticus', title: 'Updates' } });
    const made = (await t.get('/api/v1/blogs/maticus/posts', { as: key, json: { title: 'The arm waves', summary: 'It waves.', body: 'First words.' } })).json();
    const id = made.post.id;
    const send = (q, body, type = 'image/jpeg', as = key) => t.get(`/api/v1/posts/${id}/images${q}`, { as, method: 'POST', body, headers: { 'content-type': type } });
    // A phone's photo: turned by its orientation, with a place written into it.
    const photo = await sharp({ create: { width: 3000, height: 1500, channels: 3, background: '#2468ac' } })
        .withExif({ IFD0: { Make: 'PhoneMaker' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '51/1 30/1 0/1' } }).withMetadata({ orientation: 6 }).jpeg().toBuffer();
    let block = null;

    await check('a key sends a photo: kept as WebP at most 2400 wide, the right way up, without place or device, and attached', async () => {
        assert.ok((await sharp(photo).metadata()).exif, 'the photo carries what a phone writes');
        const r = await send(`?alt=${encodeURIComponent('The arm "mid-wave" {v2}')}&caption=Third%20try`, photo);
        assert.strictEqual(r.status, 201, r.text.slice(0, 300));
        const out = r.json();
        assert.deepStrictEqual([out.image.media_id, out.image.width, out.image.height], [MED(1), 1500, 3000], 'turned');
        const m = await sharp(kept[0].buf).metadata();
        assert.deepStrictEqual([m.format, m.exif, m.orientation], ['webp', undefined, undefined]);
        assert.ok(!kept[0].buf.includes('PhoneMaker'));
        assert.deepStrictEqual([kept[0].opts.visibility, kept[0].opts.mimeType], ['public', 'image/webp']);
        assert.strictEqual(out.attachment.alt, 'The arm \'mid-wave\' (v2)');
        block = out.block;
        assert.strictEqual(block, `:::figure{src="${MED(1)}" alt="The arm 'mid-wave' (v2)" caption="Third try" width="1500" height="3000"}:::`);
        assert.ok(blocks.validate(blocks.parse(block)).ok);
        const wide = await send('?alt=Wide', await sharp({ create: { width: 4000, height: 1000, channels: 3, background: '#fff' } }).png().toBuffer(), 'image/png');
        assert.deepStrictEqual([wide.json().image.width, wide.json().image.height], [2400, 600]);
    });

    await check('the line goes into the body and the picture stands on the page', async () => {
        const saved = await t.get(`/api/v1/posts/${id}`, { as: key, method: 'PATCH', json: { expectedRevision: 1, body: `First words.\n\n${block}\n\nLast words.` } });
        assert.strictEqual(saved.status, 200, saved.text.slice(0, 300));
        const live = await t.get(`/api/v1/posts/${id}/publish`, { as: key, method: 'POST', json: {} });
        assert.strictEqual(live.status, 200, live.text.slice(0, 300));
        const page = (await t.get(new URL(live.json().post.url).pathname)).text;
        assert.match(page, new RegExp(`<img src="https://openvibe\\.media/o/${MED(1)}" alt="The arm &#39;mid-wave&#39; \\(v2\\)" width="1500" height="3000"`));
        assert.match(page, /<figcaption>Third try/);
    });

    await check('refused in words: no alt, no picture, too large, somebody else\'s post, no key', async () => {
        const n = kept.length;
        const is = async (r, status, code) => { const x = await r; assert.strictEqual(x.status, status, x.text.slice(0, 200)); if (code) assert.strictEqual(x.json().code, code); };
        await is(send('', photo), 422, 'image.alt_required');
        await is(send('?alt=x', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="5" height="5"/>'), 'image/svg+xml'), 422, 'image.not_a_picture');
        await is(send('?alt=x', Buffer.from('hello'), 'image/png'), 422, 'image.not_a_picture');
        await is(send('?alt=x', JSON.stringify({ a: 1 }), 'application/json'), 422, 'image.empty');
        await is(send('?alt=x', Buffer.alloc(15 * 1024 * 1024 + 1), 'image/png'), 413, 'image.too_large');
        await is(send('?alt=x', photo, 'image/jpeg', other), 403);
        const anon = await t.get(`/api/v1/posts/${id}/images?alt=x`, { method: 'POST', body: photo, headers: { 'content-type': 'image/jpeg' } });
        assert.ok([401, 403].includes(anon.status), String(anon.status));
        assert.strictEqual(kept.length, n, 'nothing was kept');
    });

    await check('the guide names every block a writer can use, and each is taken as the guide writes it', async () => {
        const md = (await t.get('/docs/api.md')).text;
        const part = md.slice(md.indexOf('## 4. Pictures and rich blocks'), md.indexOf('## 5. Publish'));
        const named = [...part.matchAll(/^\| `([a-z]+)` \|/gm)].map((m) => m[1]);
        // Written by OpenVibe's own posts only, or a link and nothing more.
        const left = ['section', 'clip', 'pic', 'video', 'stat', 'patchnotes'];
        assert.deepStrictEqual([...named].sort(), blocks.TYPE_NAMES.filter((n) => !left.includes(n)).sort());
        const A = MED(1), B = MED(2);
        const body = [`:::hero{art="${A}" kicker="Devblog"}\n# The arm waves\nIt waves back.\n:::`,
            `:::figure{src="${A}" alt="a" caption="b" credit="c"}:::`, `:::compare{before="${A}" after="${B}" caption="c"}:::`,
            `:::gallery{items="${A} ${B}" caption="c"}:::`, `:::audio{src="${A}" title="t" by="b" seconds="42"}\n0:04 What is said\n:::`,
            ':::callout{tone="tip" title="t"}\nSome text\n:::', ':::stats{title="What changed"}\nBattery: 3 h → 4 h (+1 h)\nViewers: 120\n:::',
            ':::cards{title="t"}\ngood | New | It waves back | a short note\n:::', ':::steps{title="t"}\nPlug it in: the light turns green\n:::',
            ':::timeline{title="t"}\n10:45: it fell over\n2026-12-01: version 2\n:::', ':::infobox{title="t"}\nWeight: 3 kg\n:::',
            ':::quote{by="b" label="l" kind="pull"}\nIt waved.\n:::', ':::chat{title="t"}\nAnna (Kick) · 9:55 pm: it waved!\n!! 9:56 pm: the arm fell over\n:::',
            ':::embed{url="https://example.com/"}:::', '<details><summary>The long list</summary>\n\nMore words\n\n</details>'].join('\n\n');
        assert.deepStrictEqual([...new Set(blocks.parse(body).children.map((c) => c.type).filter((x) => x !== 'text'))].sort(), [...named].sort(), 'every named block is tried');
        const head = (await t.get(`/api/v1/posts/${id}`, { as: key })).json().post.revision;
        const saved = await t.get(`/api/v1/posts/${id}`, { as: key, method: 'PATCH', json: { expectedRevision: head, body } });
        assert.strictEqual(saved.status, 200, saved.text.slice(0, 400));
        assert.deepStrictEqual(saved.json().block_problems, [], 'nothing to mend');
        const wrong = await t.get(`/api/v1/posts/${id}`, { as: key, method: 'PATCH', json: { expectedRevision: head + 1,
            body: `:::stats\nno colon here\n:::\n\n:::callout{tone="loud"}\nx\n:::\n\n:::figure{src="${MED(99)}" alt="x"}:::\n\n[[media:${MED(98)}]]` } });
        assert.strictEqual(wrong.status, 200, 'the words are kept');
        const said = wrong.json().block_problems;
        assert.deepStrictEqual([said.slice(0, 2).map((p) => p.block), said.slice(2).map((p) => p.block).sort()], [['stats', 'callout'], ['figure', 'media']]);
        assert.match(said[0].message, /a stats row is/);
        assert.match(said[2].message, /has no picture med_/);
    });

    await check('a key sees its draft as a page before anybody else does; nobody else gets it, and it counts no view', async () => {
        const draft = (await t.get('/api/v1/blogs/maticus/posts', { as: key, json: { title: 'Not out yet', summary: 's', body: `Secret words.\n\n${block}` } })).json();
        assert.deepStrictEqual(draft.block_problems, [], 'a picture sent to one post may stand in another');
        const at = `/api/v1/posts/${draft.post.id}/preview`;
        const page = await t.get(at, { as: key });
        assert.strictEqual(page.status, 200, page.text.slice(0, 200));
        assert.match(page.headers.get('content-type'), /text\/html/);
        assert.match(page.headers.get('cache-control'), /no-store/);
        assert.match(page.headers.get('x-robots-tag') || '', /noindex/);
        assert.ok(page.text.includes('Secret words.') && page.text.includes('Not out yet') && page.text.includes('</html>'));
        assert.ok(!page.text.includes(key), 'the key is not on the page');
        for (const as of [other, undefined]) { const r = await t.get(at, { as }); assert.ok([401, 403, 404].includes(r.status) && !r.text.includes('Secret words.'), String(r.status)); }
    });

    await done(t);
})();
