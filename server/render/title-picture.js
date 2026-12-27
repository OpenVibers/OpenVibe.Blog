'use strict';
/** A revision's title art as the page draws it, on its dark hue field. No supplied SVG, files, or network reads. */
const sharp = require('sharp');
const hand = require('openvibe-shared/title-hand');
const devblog = require('openvibe-shared/devblog');

const WIDTH = 1200, HEIGHT = 630;
const MAX_PICTURES = 64, MAX_DRAWING = 4;

function hueOf(fields) {
    const art = fields.art || {};
    const h = art.hue == null || art.hue === '' ? NaN : Number(art.hue);
    return Number.isFinite(h) ? ((Math.round(h) % 360) + 360) % 360 : devblog.hueFor(fields.site || fields.title || 'openvibe');
}

/** librsvg uses the older comma-separated HSL syntax, unlike the browser's CSS Color 4. */
function svgColors(svg) {
    return svg.replace(/hsl\((\d+(?:\.\d+)?)\s+([\d.]+)%\s+([\d.]+)%(?:\s*\/\s*([\d.]+))?\)/g,
        (_, h, s, l, a) => a == null ? `hsl(${h},${s}%,${l}%)` : `hsla(${h},${s}%,${l}%,${a})`);
}

function titlePictureSvg(fields = {}) {
    const art = fields.art || {}, title = String(fields.title || ''), hue = hueOf(fields);
    let scene = '';
    if (art.scene) {
        // A scene that needs a photo has no safe local photo in a title-only picture: use its ordinary lettering fallback.
        try { scene = hand.art({ scene: art.scene, words: art.words, title, decorative: true }) || ''; } catch { /* plain art */ }
    }
    if (!scene) scene = devblog.titleArt({ title, style: devblog.styleFor(fields), hue, kicker: art.kicker || '', decorative: true });
    // The generators escape the post's text; they only need internal SVG references. Never let any image resource be loaded.
    if (/<image\b|\b(?:href|xlink:href)\s*=\s*['"](?!#)/i.test(scene)) throw new Error('title picture must be local vector art');
    const placed = svgColors(scene.replace(/^<svg\b/, '<svg x="80" y="54" width="1040" height="522" overflow="visible"'));
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}"><defs>
      <radialGradient id="bg-one" cx="50%" cy="30%" r="65%"><stop stop-color="hsl(${hue},70%,28%)" stop-opacity=".55"/><stop offset="1" stop-color="hsl(${hue},70%,28%)" stop-opacity="0"/></radialGradient>
      <radialGradient id="bg-two" cx="15%" cy="80%" r="50%"><stop stop-color="hsl(${(hue + 40) % 360},70%,25%)" stop-opacity=".45"/><stop offset="1" stop-color="hsl(${(hue + 40) % 360},70%,25%)" stop-opacity="0"/></radialGradient>
      <pattern id="bg-lines" width="14" height="14" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="2" height="14" fill="#ffffff" fill-opacity=".025"/></pattern>
    </defs><rect width="1200" height="630" fill="#0d0f13"/><rect width="1200" height="630" fill="url(#bg-one)"/><rect width="1200" height="630" fill="url(#bg-two)"/><rect width="1200" height="630" fill="url(#bg-lines)"/>${placed}</svg>`;
}

async function drawTitlePicture(fields) {
    return sharp(Buffer.from(titlePictureSvg(fields))).png().toBuffer();
}

/** In-memory LRU of complete images and a small, separately bounded set of draws. Access is checked by the caller. */
function createTitlePictures({ draw = drawTitlePicture, max = MAX_PICTURES, maxDrawing = MAX_DRAWING } = {}) {
    const kept = new Map(), pending = new Map();
    let draws = 0;
    async function get(postId, rev) {
        const key = `${postId}:${rev.number}`;
        const hit = kept.get(key);
        if (hit) { kept.delete(key); kept.set(key, hit); return hit; }
        const inProgress = pending.get(postId);
        if (inProgress) {
            if (inProgress.key === key) return inProgress.promise;
            await inProgress.promise.catch(() => {});
            return get(postId, rev);
        }
        // Do not turn arbitrary concurrent image misses into an unbounded raster queue.
        if (pending.size >= maxDrawing) return null;
        const item = { key, promise: null };
        item.promise = Promise.resolve().then(() => { draws++; return draw(rev.fields); }).then(bytes => {
            if (kept.size >= max) kept.delete(kept.keys().next().value);
            kept.set(key, bytes);
            return bytes;
        }).finally(() => { if (pending.get(postId) === item) pending.delete(postId); });
        pending.set(postId, item);
        return item.promise;
    }
    return { get, get draws() { return draws; } };
}
module.exports = { WIDTH, HEIGHT, titlePictureSvg, drawTitlePicture, createTitlePictures };
