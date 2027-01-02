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
        // Private in Media, whatever the post: Blog opens it (GET /files/:id) for whoever may read the post then.
        assert.deepStrictEqual([kept[0].opts.visibility, kept[0].opts.mimeType], ['private', 'image/webp']);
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
        const opened = async (as) => { const r = await t.get(`/files/${MED(1)}`, as ? { as } : {}); return [r.status, r.headers.get('location')]; };
        const signed = `https://openvibe.media/o/${MED(1)}?exp=${1900000000 + 120}&sig=signed-${MED(1)}`;
        // A draft's picture is nobody's to see but its writers'.
        assert.deepStrictEqual(await opened(), [404, null]);
        assert.deepStrictEqual(await opened(sam), [404, null]);
        assert.deepStrictEqual(await opened(maticus), [302, signed]);
        const live = await t.get(`/api/v1/posts/${id}/publish`, { as: key, method: 'POST', json: {} });
        assert.strictEqual(live.status, 200, live.text.slice(0, 300));
        const page = (await t.get(new URL(live.json().post.url).pathname)).text;
        assert.match(page, new RegExp(`<img src="https://openvibe\\.blog/files/${MED(1)}" alt="The arm &#39;mid-wave&#39; \\(v2\\)" width="1500" height="3000"`));
        assert.ok(!page.includes(`openvibe.media/o/${MED(1)}`), 'never Media\'s public door');
        assert.deepStrictEqual(await opened(), [302, signed]);
        // Members only: closed for a reader who is not one; public again: open.
        const members = await t.get(`/api/v1/posts/${id}`, { as: key, method: 'PATCH', json: { visibility: 'members', entitlement_key: 'vip:maticus' } });
        assert.strictEqual(members.status, 200, members.text.slice(0, 300));
        assert.deepStrictEqual(await opened(), [404, null]);
        assert.deepStrictEqual(await opened(sam), [404, null]);
        const back = await t.get(`/api/v1/posts/${id}`, { as: key, method: 'PATCH', json: { visibility: 'public' } });
        assert.strictEqual(back.status, 200, back.text.slice(0, 300));
        assert.deepStrictEqual(await opened(), [302, signed]);
        const json = (await t.get(`${new URL(live.json().post.url).pathname}.json`)).json();
        const listed = JSON.stringify(json);
        assert.ok(listed.includes(`https://openvibe.blog/files/${MED(1)}`) && !listed.includes(`openvibe.media/o/${MED(1)}`), listed.slice(0, 400));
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
        const left = ['section', 'clip', 'pic', 'video', 'stat', 'patchnotes', 'file', 'files', 'chart', 'part'];   // files: their own part of the guide, once posts take them
        assert.deepStrictEqual([...named].sort(), blocks.TYPE_NAMES.filter((n) => !left.includes(n)).sort());
        const A = MED(1), B = MED(2);
        const body = [`:::hero{art="${A}" kicker="Devblog"}\n# The arm waves\nIt waves back.\n:::`,
            `:::figure{src="${A}" alt="a" caption="b" credit="c"}:::`, `:::compare{before="${A}" after="${B}" caption="c"}:::`,
            `:::gallery{items="${A} ${B}" caption="c"}:::`, `:::audio{src="${A}" title="t" by="b" seconds="42"}\n0:04 What is said\n:::`,
            ':::callout{tone="tip" title="t"}\nSome text\n:::', ':::stats{title="What changed"}\nBattery: 3 h → 4 h (+1 h)\nViewers: 120\n:::',
            ':::cards{title="t"}\ngood | New | It waves back | a short note\n:::', ':::steps{title="t"}\nPlug it in: the light turns green\n:::',
            ':::timeline{title="t"}\n10:45: it fell over\n2026-12-01: version 2\n:::', ':::infobox{title="t"}\nWeight: 3 kg\n:::',
            ':::quote{by="b" label="l" kind="pull"}\nIt waved.\n:::', ':::chat{title="t"}\nAnna (Kick) · 9:55 pm: it waved!\n!! 9:56 pm: the arm fell over\n:::',
            ':::tabs\n:::part{title="Windows"}\nPress Start.\n:::\n:::part{title="Mac"}\nOpen the menu.\n:::\n:::', ':::columns{split="wide-left"}\n:::part\nLonger.\n:::\n:::part\nShort.\n:::\n:::',
            ':::fold{title="How we measured it"}\nWith a clock.\n:::', ':::button{href="https://openvibe.live/" label="Go live" look="main"}:::', ':::divider{look="dots"}:::',
            ':::marks{title="Where"}\ntwitch: as before\nkick | Kick | too | https://kick.com/you\n:::', ':::embed{url="https://example.com/"}:::', '<details><summary>The long list</summary>\n\nMore words\n\n</details>'].join('\n\n');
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

    await check('icons: looked up by what they are called, drawn in the words, and a heading keeps its plain name', async () => {
        const got = (await t.get('/api/v1/icons?q=viewers')).json();
        assert.deepStrictEqual([got.icons[0].name, got.icons[0].use], ['eye', '[[icon:eye]]']);
        assert.ok((await t.get('/api/v1/icons?q=twich')).json().icons.some((i) => i.name === 'twitch' && i.color === '#9146ff'));
        const all = (await t.get('/api/v1/icons')).json();
        assert.ok(all.sets.icon.length > 200 && all.sets.brand.includes('kick') && all.settings.size.includes('xl'));
        const made2 = (await t.get('/api/v1/blogs/maticus/posts', { as: key, json: { title: 'Icons', summary: 's', body: '## [[icon:live]] Going live\n\nTo [[icon:twitch]] Twitch.\n\n## Two\n\na\n\n## Three\n\nb\n\n[[icon:twich]]' } })).json();
        assert.match(made2.block_problems[0].message, /no icon called "twich"; near it: twitch/);
        const page = (await t.get(`/api/v1/posts/${made2.post.id}/preview`, { as: key })).text;
        assert.match(page, /class="ov-mk ov-mk-tile ov-mk-m" style="--ov-mk:#9146ff/);
        assert.ok(!page.replace(/<script[\s\S]*?<\/script>/g, '').includes('[[icon:'), 'no brackets on the page');
        assert.ok(page.includes('>Going live<') || /Going live<\/a>/.test(page), 'the contents name the heading by its words');
    });

    await check('every block as data: a bot writes each from its example, and it is taken', async () => {
        const all = (await t.get('/api/v1/blocks')).json();
        assert.ok(all.blocks.length >= 30 && all.blocks.every((b) => b.name && b.about && b.example), JSON.stringify(all.blocks.map((b) => b.name)));
        assert.deepStrictEqual(all.blocks.find((b) => b.name === 'columns').settings.split.choices, ['even', 'wide-left', 'wide-right']);
        assert.ok(all.inline, 'and what stands inside the words');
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
