'use strict';
// A post's cover, drawn for it (12-11; the owner: "use the screenshots and the AI image gen and use openvibe.exchange to
// generate like a cover thing image … for the blogs"): OpenVibe.AI's art for the post's subject, the first screenshot
// framed over it, stored in Media and attached as the cover. Off when AI or Media is not configured.
const assert = require('assert');
const { createCovers, promptFor, artHasText, COVER_MAX_USD, STYLES, styleFor } = require('../server/covers');

let sharp = null;
try { sharp = require('sharp'); } catch { sharp = null; }

(async () => {
    const p = promptFor({ title: 'The search field shows its edge', dek: 'A focus ring you can see.', site: 'help' });
    assert.ok(p.includes('"The search field shows its edge"') && p.includes('"site":"help"') && /No UI chrome/.test(p) && /No text, no letters/.test(p) && /no human faces/.test(p), p);

    const off = createCovers({ config: { aiUrl: '' }, posts: {}, upload: async () => ({}) });
    assert.strictEqual(off.enabled, false);
    assert.deepStrictEqual(await off.make({}, { id: 'pst_1' }, { title: 't' }), { skipped: 'covers are not configured' });

    const solid = async (w, h, rgb) => (sharp ? sharp({ create: { width: w, height: h, channels: 3, background: rgb } }).png().toBuffer() : Buffer.from('89504e470d0a1a0a', 'hex'));
    const art = await solid(1536, 1024, { r: 10, g: 20, b: 60 });
    const shot = await solid(1280, 800, { r: 240, g: 240, b: 240 });
    const asked = [];
    const SCENE = 'A cheerful robot in a tiny arcade hands a giant golden game cartridge to a crowd of cartoon foxes, confetti everywhere';
    const fetchImpl = async (url, opts) => {
        asked.push({ url: String(url), body: JSON.parse(opts.body), auth: opts.headers.Authorization });
        // Covers v2 (12-13): the art director (a text model) first, then the picture.
        if (String(url).endsWith('/chat/completions')) return Response.json({ choices: [{ message: { content: `"${SCENE}."` } }] });
        return new Response(JSON.stringify({ data: [{ b64_json: art.toString('base64') }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const uploads = [];
    const attached = [];
    const covers = createCovers({
        config: { aiUrl: 'http://ai.test/' }, fetchImpl, log: null, sharp,
        aiToken: { authHeaders: async () => ({ Authorization: 'Bearer svc' }) },
        checkArt: async (candidate) => { assert.ok(candidate.equals(art)); return false; },
        media: { download: async (id) => { assert.strictEqual(id, 'med_shot'); return shot; } },
        upload: async (buf, opts) => { uploads.push({ buf, opts }); return { id: 'med_cover' }; },
        posts: { attach: async (viewer, post, a, opts) => {
            assert.deepStrictEqual(opts, { coverMode: 'replace' });
            attached.push({ post: post.id, ...a }); return a; } },
    });
    assert.strictEqual(covers.enabled, true);
    const r = await covers.make({ kind: 'service' }, { id: 'pst_9' }, { title: 'Stage holds more', dek: 'Bigger games.', site: 'bot', shot: { mediaId: 'med_shot' } });
    // The owner, 12-13: "all the thumbnails are bland, boring". A scene for this post, in its own style, then the picture.
    const style = styleFor('pst_9');
    assert.ok(STYLES.length >= 8 && new Set(['pst_1', 'pst_2', 'pst_3', 'pst_4', 'pst_5', 'pst_6'].map((id) => styleFor(id).id)).size >= 3, 'posts get different looks');
    assert.strictEqual(asked[0].url, 'http://ai.test/v1/chat/completions');
    assert.strictEqual(asked[0].body.model, 'openvibe/auto');
    assert.ok(asked[0].body.messages[1].content.includes(style.look) && asked[0].body.messages[1].content.includes('Stage holds more'), 'the post and its style');
    assert.ok(/never a screen, a user interface, a logo, writing/i.test(asked[0].body.messages[0].content));
    assert.strictEqual(asked[1].url, 'http://ai.test/v1/images/generations');
    assert.ok(asked[1].body.prompt.startsWith(SCENE) && asked[1].body.prompt.includes(style.look) && /Absolutely no text/.test(asked[1].body.prompt), asked[1].body.prompt);
    assert.deepStrictEqual([asked[1].body.n, asked[1].body.response_format, asked[1].body.max_cost_usd], [1, 'b64_json', COVER_MAX_USD], 'one picture, capped');
    assert.ok(asked.every((a) => a.auth === 'Bearer svc'), "Blog's own service token");
    assert.deepStrictEqual(attached, [{ post: 'pst_9', mediaId: 'med_cover', role: 'cover', alt: 'Cover art for “Stage holds more”', position: 0 }]);
    assert.strictEqual(uploads[0].opts.visibility, 'public');
    if (sharp) {
        assert.deepStrictEqual(r, { mediaId: 'med_cover', composed: true, art: 'ai', style: style.id, scene: SCENE + '.' }, 'the screenshot rides on the art');
        const meta = await sharp(uploads[0].buf).metadata();
        assert.deepStrictEqual([meta.format, meta.width, meta.height], ['webp', 1600, 900], 'a 16:9 picture');
        // The art is the cover: the middle and the top left are the dark art, the light screenshot a card in the lower right.
        const { data, info } = await sharp(uploads[0].buf).raw().toBuffer({ resolveWithObject: true });
        const px = (x, y) => data[(y * info.width + x) * info.channels];
        assert.ok(px(500, 300) < 60 && px(20, 20) < 60 && px(1260, 640) > 200, `art first: centre-left ${px(500, 300)}, corner ${px(20, 20)}, card ${px(1260, 640)}`);
    }
    // No image model switched on (route.unavailable): OpenVibe's own background, the screenshot framed on it.
    if (sharp) {
        const up2 = [];
        const own = createCovers({ config: { aiUrl: 'http://ai.test' }, sharp, log: null,
            fetchImpl: async () => new Response('{"code":"route.unavailable"}', { status: 503 }), aiToken: { authHeaders: async () => ({}) },
            media: { download: async () => shot }, upload: async (buf, opts) => { up2.push(buf); return { id: 'med_drawn' }; }, posts: { attach: async () => ({}) } });
        const r2 = await own.make({}, { id: 'pst_3' }, { title: 'Drawn', shot: { mediaId: 'med_shot' } });
        assert.deepStrictEqual(r2, { mediaId: 'med_drawn', composed: true, art: 'drawn' });
        const m2 = await sharp(up2[0]).metadata();
        assert.deepStrictEqual([m2.width, m2.height], [1600, 900]);
        const { drawnArt } = require('../server/covers');
        assert.ok(drawnArt('pst_3').equals(drawnArt('pst_3')) && !drawnArt('pst_3').equals(drawnArt('pst_4')), 'the same post, the same background; another post, another');
    }
    if (sharp) {
        const text = await sharp(Buffer.from('<svg width="800" height="180"><rect width="800" height="180" fill="white"/><text x="40" y="105" font-family="sans-serif" font-size="65" fill="black">FAUX HEADLINE</text></svg>')).png().toBuffer();
        // The production host has Tesseract. CI can still test the gate using an injected verdict when it is absent.
        if (require('node:child_process').spawnSync('tesseract', ['--version']).status === 0) {
            assert.strictEqual(await artHasText(text), true);
            assert.strictEqual(await artHasText(art), false);
            // 12-13: busy art with no words is not "writing" (the old any-letter rule refused every illustration).
            const shapes = Array.from({ length: 220 }, (_, i) => `<circle cx="${(i * 97) % 1600}" cy="${(i * 53) % 900}" r="${6 + (i % 40)}" fill="none" stroke="${['#2dd4bf', '#8b5cf6', '#f472b6', '#e2e8f0'][i % 4]}" stroke-width="${1 + (i % 4)}"/><rect x="${(i * 131) % 1600}" y="${(i * 71) % 900}" width="${8 + (i % 30)}" height="${3 + (i % 9)}" fill="#fbbf24"/>`).join('');
            const busy = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900"><rect width="1600" height="900" fill="#0b1220"/>${shapes}</svg>`)).png().toBuffer();
            assert.strictEqual(await artHasText(busy), false, 'busy art without words passes');
        }
        // The rule on tesseract's TSV, without tesseract: one sure word, or two likely ones; stray marks are not writing.
        const { hasWriting } = require('../server/covers');
        const row = (conf, text) => `5\t1\t1\t1\t1\t1\t10\t10\t50\t20\t${conf}\t${text}`;
        const tsv = (...rows) => ['level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext', ...rows].join('\n');
        assert.strictEqual(hasWriting(tsv(row(97, 'FEATURES'))), true);
        assert.strictEqual(hasWriting(tsv(row(72, 'abc'), row(75, 'def'))), true);
        assert.strictEqual(hasWriting(tsv(row(95, 'a'), row(60, 'abcdef'), row(90, '|~'), row(-1, ''))), false);
        const inspect = [async () => true, async () => { throw new Error('OCR unavailable'); }];
        for (const checkArt of inspect) {
            const guarded = createCovers({ config: { aiUrl: 'http://ai.test' }, sharp, log: null, checkArt,
                fetchImpl: async () => Response.json({ data: [{ b64_json: text.toString('base64') }] }),
                aiToken: { authHeaders: async () => ({}) },
                upload: async (buf) => {
                    assert.ok(!buf.equals(text));
                    return { id: 'med_text_free' };
                },
                posts: { attach: async () => ({}) },
            });
            assert.strictEqual((await guarded.make({}, { id: 'pst_5' })).art, 'drawn');
        }
        const local = createCovers({ sharp, log: null, fetchImpl: async () => { throw new Error('should not call AI'); },
            upload: async () => ({ id: 'med_drawn' }), posts: { attach: async (_viewer, _post, _attachment, opts) => {
                assert.strictEqual(opts.coverMode, 'if-missing');
                return null;
            } },
        });
        assert.deepStrictEqual(await local.make({}, { id: 'pst_6' }, { drawnOnly: true, ifMissing: true }), { skipped: 'the post already has a cover' });
    }
    // The art not drawn and nothing to paint with (no sharp): an error the writer catches; nothing attached.
    const failing = createCovers({ config: { aiUrl: 'http://ai.test' }, sharp: null, fetchImpl: async () => new Response('{"code":"ai.allowance_spent"}', { status: 402 }),
        aiToken: { authHeaders: async () => ({}) }, upload: async () => ({ id: 'x' }), posts: { attach: async () => { throw new Error('must not attach'); } }, log: null });
    await assert.rejects(failing.make({}, { id: 'pst_2' }, { title: 't' }), /the art was not drawn \(402 ai\.allowance_spent\)/);
    console.log(`covers: art for the post, its screenshot framed on it, kept and attached${sharp ? '' : ' (sharp missing: not composed)'}`);
})().catch((e) => { console.error(e); process.exit(1); });
