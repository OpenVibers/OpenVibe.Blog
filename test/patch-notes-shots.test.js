'use strict';
/**
 * The screenshot pass, from the Blog's side (server/patch-notes/shots.js, plan L9, devblog §3.3):
 * the newest shot before a release and the first one after it are compared; more than 0.5 % of the
 * pixels changed and both are attached, otherwise only the one after is; no shot at all and the
 * draft keeps its "No screenshot" line.
 */
const assert = require('assert');
const zlib = require('zlib');
const { diffRatio, pickPair, decide, captionFor, altFor, DIFF_THRESHOLD, groupKey } = require('../server/patch-notes/shots');

/** A PNG (8-bit RGB, no filter): one colour per pixel. */
function png(width, height, pixels) {
    const stride = width * 3;
    const raw = Buffer.alloc(height * (1 + stride));
    for (let y = 0; y < height; y++) {
        const row = y * (1 + stride);
        raw[row] = 0;
        for (let x = 0; x < width; x++) {
            const p = pixels[y * width + x];
            raw[row + 1 + x * 3] = p[0];
            raw[row + 2 + x * 3] = p[1];
            raw[row + 3 + x * 3] = p[2];
        }
    }
    const chunk = (type, data) => {
        const len = Buffer.alloc(4);
        len.writeUInt32BE(data.length);
        const t = Buffer.from(type, 'ascii');
        const crc = Buffer.alloc(4);
        crc.writeUInt32BE(zlib.crc32(Buffer.concat([t, data])));
        return Buffer.concat([len, t, data, crc]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8;    // 8 bits
    ihdr[9] = 2;    // truecolour
    return Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        chunk('IHDR', ihdr),
        chunk('IDAT', zlib.deflateSync(raw)),
        chunk('IEND', Buffer.alloc(0)),
    ]);
}

const flat = (w, h, colour) => png(w, h, Array.from({ length: w * h }, () => colour));

const shot = (id, { service = 'live', path = '/', viewport = 'phone', at = '2026-11-01T00:00:00Z', release = 'abc123' } = {}) => ({
    id,
    metadata: { service, path, viewport, release, captured_at: at },
});

const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const run = async () => {
    for (const t of tests) {
        await t.fn();
        process.stdout.write(`✓ ${t.name}\n`);
    }
};

(async () => {
    test('two identical shots differ in no pixel', async () => {
        assert.strictEqual(diffRatio(flat(10, 10, [10, 20, 30]), flat(10, 10, [10, 20, 30])), 0);
    });

    test('one changed pixel in a hundred is more than the 0.5 % threshold', async () => {
        const before = flat(10, 10, [0, 0, 0]);
        const pixels = Array.from({ length: 100 }, () => [0, 0, 0]);
        pixels[0] = [255, 255, 255];            // one pixel of the hundred changed
        const after = png(10, 10, pixels);
        const ratio = diffRatio(before, after);
        assert.ok(ratio > DIFF_THRESHOLD, `${ratio} is more than ${DIFF_THRESHOLD}`);
        assert.strictEqual(decide({ id: 'a' }, { id: 'b' }, ratio), 'both');
    });

    test('shots of a different size count as different', async () => {
        assert.strictEqual(diffRatio(flat(10, 10, [0, 0, 0]), flat(20, 10, [0, 0, 0])), 1);
    });

    test('the pair around a release is the newest shot before it and the first one after it', async () => {
        const list = [
            shot('a', { at: '2026-10-30T00:00:00Z' }),
            shot('b', { at: '2026-10-31T00:00:00Z' }),
            shot('c', { at: '2026-11-02T00:00:00Z' }),
            shot('d', { at: '2026-11-03T00:00:00Z' }),
        ];
        const pair = pickPair(list, '2026-11-01T12:00:00Z');
        assert.deepStrictEqual([pair.before.id, pair.after.id], ['b', 'c']);
    });

    test('the shots of one page and viewport share a key', async () => {
        assert.strictEqual(groupKey(shot('a', { service: 'blog', path: '/pricing' })), 'blog|/pricing|phone');
    });

    test('without a pair of shots nothing is attached', async () => {
        assert.strictEqual(decide(null, null, 0), 'none');
        assert.strictEqual(decide(null, { id: 'a' }, 0), 'after');
    });

    test('the caption and the alt text follow the formula of §3.3', async () => {
        const caption = captionFor({ viewport: 'phone', date: '2026-11-06', whatWasWrong: 'the page ran wider than the phone', whatChanged: 'it fits now' });
        assert.strictEqual(caption, 'Before: the page ran wider than the phone. After: it fits now. On a phone, 6 Nov 2026.');
        // 11-29: nothing known about what was wrong: what changed, where and when, in plain words.
        assert.strictEqual(captionFor({ after: { metadata: { service: 'directory', path: '/' } }, viewport: 'desktop', date: '2026-11-21', whatChanged: 'One sign-in, two sites' }),
            "One sign-in, two sites: Directory's home after the release, on a desktop, 21 Nov 2026.");
        assert.strictEqual(captionFor({ before: {}, after: { metadata: { service: 'media-hub', path: '/watch/42' } }, viewport: 'phone', date: '2026-11-21', whatChanged: 'Rows on a phone' }),
            "Rows on a phone: Media Hub's watch page before and after the release, on a phone, 21 Nov 2026.");
        assert.strictEqual(altFor({ mode: 'after', whatChanged: 'One sign-in', viewport: 'desktop' }), 'A desktop screen: One sign-in.', 'a desktop shot is not "a phone screen"');
        assert.strictEqual(altFor({ mode: 'both', whatWasWrong: 'it was too wide', whatChanged: 'it fits now' }), 'Two phone screens. Left: it was too wide. Right: it fits now.');
        assert.ok(altFor({ mode: 'after', whatChanged: 'it fits now' }).length > 0, 'the single shot has alt text too');
    });

    await run();
    // 11-29: a story's pictures: the most-changed page leads; another page only when it really changed; one per page.
    {
        const { pickStoryShots } = require('../server/patch-notes/shots');
        const c = (key, ratio, mode) => ({ key, ratio, mode, after: { id: key }, before: mode === 'both' ? { id: `b:${key}` } : null });
        const picks = pickStoryShots([
            c('live|/|phone', 0.002, 'after'), c('live|/|desktop', 0.001, 'after'),
            c('live|/content|phone', 0.31, 'both'), c('live|/content|desktop', 0.12, 'both'),
            c('live|/moments|phone', 0.04, 'both'), c('bot|/|phone', 0, 'none'),
        ], 2);
        assert.deepStrictEqual(picks.map((p) => p.key), ['live|/content|phone', 'live|/moments|phone'], 'two changed pages, the more changed viewport of each');
        assert.deepStrictEqual(pickStoryShots([c('live|/|phone', 0.002, 'after'), c('live|/x|phone', 0.003, 'after')], 2).map((p) => p.key), ['live|/x|phone'], 'unchanged pages: one picture, as before');
        assert.deepStrictEqual(pickStoryShots([c('live|/|phone', 1, 'after'), c('live|/x|phone', 0.2, 'both')], 2).map((p) => p.key), ['live|/|phone', 'live|/x|phone'], 'a page with no before leads; a changed page joins');
        assert.deepStrictEqual(pickStoryShots([], 2), [], 'nothing to show');
    }
    // 11-29: captions written before plain words read in plain words when a page draws them.
    const { plainCaption } = require('../server/patch-notes/shots');
    assert.strictEqual(plainCaption('Before: the page looked different before this release. After: One sign-in, three sites. 1440px, 2026-11-28.'), 'One sign-in, three sites. On a desktop, 28 Nov 2026.');
    assert.strictEqual(plainCaption('Before: the home ran wider than the phone. After: it fits. 390px, 2026-11-06.'), 'Before: the home ran wider than the phone. After: it fits. On a phone, 6 Nov 2026.');
    assert.strictEqual(plainCaption('A caption a person wrote.'), 'A caption a person wrote.');
    assert.strictEqual(plainCaption(null), null);
    console.log('patch notes shots: the pair, the 0.5 % threshold, the caption and the alt text');
    process.exit(0);
})().catch((err) => { console.error(err); process.exit(1); });
