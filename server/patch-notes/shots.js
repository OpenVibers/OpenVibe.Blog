'use strict';
/**
 * The screenshot pass, from the Blog's side (plan L9, devblog §3.3).
 *
 * OpenVibe.Host captures the public pages (ovhost shots, every six hours) and stores each PNG in
 * OpenVibe.Media, in Host's own tenant, with the service, the path, the viewport, the release and the
 * time it was taken. When the patch notes are drafted for a release, Blog reads that index: for the
 * page a story names, the newest shot taken before the release and the first one taken after it.
 *
 *   both    the two shots differ by more than 0.5 % of the pixels: both are attached (before, after)
 *   after   they do not: only the shot after the release is attached
 *   none    there is no shot: the draft keeps its "No screenshot" line
 *
 * A person still reviews the draft; nothing here publishes anything.
 */
const zlib = require('zlib');

/** More than this share of the pixels changed and the two shots are worth showing side by side. */
const DIFF_THRESHOLD = 0.005;
const PNG_MAGIC = 0x89504e47;
const CHANNELS = { 0: 1, 2: 3, 4: 2, 6: 4 };

/** A PNG, decoded: { width, height, channels, data }. 8-bit, not interlaced (what Chrome writes). */
function decodePng(buf) {
    const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
    if (b.length < 8 || b.readUInt32BE(0) !== PNG_MAGIC) throw new Error('not a PNG');
    let pos = 8;
    let ihdr = null;
    const idat = [];
    while (pos + 8 <= b.length) {
        const len = b.readUInt32BE(pos);
        const type = b.toString('ascii', pos + 4, pos + 8);
        const data = b.subarray(pos + 8, pos + 8 + len);
        if (type === 'IHDR') ihdr = { width: data.readUInt32BE(0), height: data.readUInt32BE(4), bitDepth: data[8], colorType: data[9], interlace: data[12] };
        else if (type === 'IDAT') idat.push(Buffer.from(data));
        else if (type === 'IEND') break;
        pos += 12 + len;
    }
    if (!ihdr) throw new Error('the PNG has no header');
    if (ihdr.bitDepth !== 8) throw new Error('only 8-bit PNGs are compared');
    if (ihdr.interlace) throw new Error('an interlaced PNG cannot be compared');
    const channels = CHANNELS[ihdr.colorType];
    if (!channels) throw new Error(`unsupported PNG colour type ${ihdr.colorType}`);
    const raw = zlib.inflateSync(Buffer.concat(idat));
    const stride = ihdr.width * channels;
    const out = Buffer.alloc(ihdr.height * stride);
    let rp = 0;
    for (let y = 0; y < ihdr.height; y++) {
        const filter = raw[rp++];
        const line = raw.subarray(rp, rp + stride);
        rp += stride;
        const cur = out.subarray(y * stride, (y + 1) * stride);
        const prev = y > 0 ? out.subarray((y - 1) * stride, y * stride) : Buffer.alloc(stride);
        for (let x = 0; x < stride; x++) {
            const a = x >= channels ? cur[x - channels] : 0;
            const b = prev[x];
            const c = x >= channels ? prev[x - channels] : 0;
            let v = line[x];
            if (filter === 1) v += a;
            else if (filter === 2) v += b;
            else if (filter === 3) v += Math.floor((a + b) / 2);
            else if (filter === 4) {
                const p = a + b - c;
                const pa = Math.abs(p - a); const pb = Math.abs(p - b); const pc = Math.abs(p - c);
                v += pa <= pb && pa <= pc ? a : (pb <= pc ? b : c);
            }
            cur[x] = v & 0xff;
        }
    }
    return { width: ihdr.width, height: ihdr.height, channels, data: out };
}

/** The share of the pixels that differ between two PNGs (1 when the sizes differ). */
function diffRatio(a, b) {
    const x = decodePng(a);
    const y = decodePng(b);
    if (x.width !== y.width || x.height !== y.height) return 1;
    const total = x.width * x.height;
    if (!total) return 0;
    const n = Math.min(x.channels, y.channels, 3);
    let different = 0;
    for (let p = 0; p < total; p++) {
        const o = p * x.channels;
        const q = p * y.channels;
        if (x.data[o] !== y.data[q] || x.data[o + 1] !== y.data[q + 1] || x.data[o + 2] !== y.data[q + 2]) different++;
    }
    return different / total;
}

/** The shots of one page and viewport, oldest first. */
function groupKey(shot) {
    const m = (shot && shot.metadata) || {};
    return `${m.service || ''}|${m.path || ''}|${m.viewport || ''}`;
}

/**
 * The pair around a release: the newest shot taken before it and the first one taken after it.
 * answers { before, after } (either may be null).
 */
function pickPair(shots, at) {
    const list = [...(shots || [])].sort((a, b) => Date.parse((a.metadata || {}).captured_at || 0) - Date.parse((b.metadata || {}).captured_at || 0));
    const t = Date.parse(at || 0);
    let before = null;
    let after = null;
    for (const s of list) {
        const at2 = Date.parse((s.metadata || {}).captured_at || 0);
        if (Number.isFinite(t) && at2 <= t) before = s;
        else if (!after) after = s;
    }
    if (!after && before) { after = before; before = null; }
    return { before, after };
}

/** What to do with a pair: both shots, only the one after, or nothing. */
function decide(before, after, ratio) {
    if (!after) return 'none';
    if (!before) return 'after';
    return ratio > DIFF_THRESHOLD ? 'both' : 'after';
}

/** The caption of §3.3: "Before: …. After: …. 390px, <date>." */
// 2026-11-29: captions in plain words. What changed, on which site and page, on a phone or a desktop, and when:
// "One sign-in, two sites: Directory's home after the release, on a desktop, 21 Nov 2026." With what was wrong known:
// "Before: the home ran wider than the phone. After: it fits. On a phone, 6 Nov 2026." No filler when it is not known.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function dayOf(date) {
    const d = new Date(`${String(date || '').slice(0, 10)}T12:00:00Z`);
    return Number.isFinite(+d) ? `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}` : '';
}
// A site's own name where plain capitals get it wrong (12-13, the owner's phone: "Ai's home").
const NAMES = { ai: 'AI', vip: 'VIP', 'media-hub': 'Video', openre: 'OpenRe.Stream' };
const SITE = (service) => NAMES[service] || String(service || '').replace(/(^|[-_])([a-z])/g, (m, sep, c) => (sep ? ' ' : '') + c.toUpperCase());
function placeOf(shot) {
    const m = (shot && shot.metadata) || {};
    const site = m.service ? SITE(m.service) : '';
    const p = String(m.path || '/');
    const page = p === '/' ? 'home' : `${p.replace(/^\/+|\/+$/g, '').split('/')[0].replace(/[-_]+/g, ' ')} page`;
    return site ? `${site}'s ${page}` : '';
}
function captionFor({ before, after, viewport = 'phone', date = '', whatWasWrong = null, whatChanged = null }) {
    const changed = whatChanged || 'What changed';
    const on = viewport === 'desktop' ? 'on a desktop' : 'on a phone';
    const when = dayOf(date || new Date().toISOString());
    const place = placeOf(after);
    if (whatWasWrong) return `Before: ${whatWasWrong}. After: ${changed}. ${on.charAt(0).toUpperCase()}${on.slice(1)}${when ? `, ${when}` : ''}.`;
    return `${changed}${place ? `: ${place}${before ? ' before and after the release' : ' after the release'}` : ''}, ${on}${when ? `, ${when}` : ''}.`;
}

/** A caption written before 11-29 in plain words, as a page draws it: "Before: the page looked different before this
 *  release. After: One sign-in, three sites. 1440px, 2026-11-28." -> "One sign-in, three sites. On a desktop,
 *  28 Nov 2026." A known "before" keeps its words; only the width and the date become words. Anything else as it is. */
function plainCaption(caption) {
    const c = String(caption == null ? '' : caption);
    const m = /^(?:Before: (.+?)\. )?After: (.+?)\. (\d{3,4})px, (\d{4}-\d{2}-\d{2})\.$/.exec(c);
    if (!m) return caption;
    const on = Number(m[3]) >= 700 ? 'On a desktop' : 'On a phone';
    const when = dayOf(m[4]);
    const tail = `${on}${when ? `, ${when}` : ''}.`;
    const filler = !m[1] || /^the page looked different before this release$/i.test(m[1]);
    return filler ? `${m[2]}. ${tail}` : `Before: ${m[1]}. After: ${m[2]}. ${tail}`;
}

/** The alt text of §3.3: "Two phone screens. Left: …. Right: …." */
function altFor({ mode, whatWasWrong = null, whatChanged = null, viewport = 'phone' }) {
    const wrong = whatWasWrong || 'the page before this release';
    const changed = whatChanged || 'the page after this release';
    const what = viewport === 'desktop' ? 'desktop' : 'phone';
    if (mode === 'both') return `Two ${what} screens. Left: ${wrong}. Right: ${changed}.`;
    return `A ${what} screen: ${changed}.`;
}

/**
 * A story's pictures (11-29): Host now shoots a few pages of each site, not only its home. The most-changed page leads
 * (as one picture did before); another page joins only when it really changed (its before and after differ), at most
 * `max`, one per page (a page's phone and desktop shots are one page: the more changed of the two).
 * Candidates: { key: "service|path|viewport", ratio, mode, before, after }.
 */
/**
 * Is a captured page about this story? (12-13, the owner, of a published post: "I don't think this is showing the right
 * screenshot for the right page or area the blog is detailing": a story about the badge in Live's stream chat, which also
 * named openvibe.ai, showed openvibe.ai's home, Exchange's front page, because any page of any site a story names could be
 * picked and the most-changed one won.) A page goes with a story only when that site's own entries in the story are about
 * it: the home when one of them says home (or front page, landing, hero), another page when one of them names it (its
 * path's words, "/rundown" -> "rundown"). Nothing relevant: no picture, never a wrong one. key: "service|path|viewport".
 */
const HOME_WORDS = /\b(home ?page|home|front page|landing|hero)\b/i;
function relevantPage(story, key) {
    const [svc, p] = String(key || '').split('|');
    const own = ((story && story.entries) || []).filter((e) => e && e.service === svc);
    if (!own.length) return false;
    const words = own.map((e) => String(e.subject || '')).join(' \n ').toLowerCase();
    const path = String(p || '/').split(/[?#]/)[0];
    if (path === '/' || path === '') return HOME_WORDS.test(words);
    const parts = path.split('/').filter((x) => x && x.length >= 3 && !x.startsWith('@') && !/^\d+$/.test(x))
        .map((x) => decodeURIComponent(x).replace(/[-_]+/g, ' ').toLowerCase());
    return parts.length > 0 && parts.some((x) => words.includes(x) || (x.endsWith('s') && words.includes(x.slice(0, -1))));
}

function pickStoryShots(cands, max = 2) {
    const byPage = new Map();
    for (const c of cands || []) {
        if (!c || !c.after || c.mode === 'none') continue;
        const [svc, p] = String(c.key || '').split('|');
        const page = `${svc}|${p}`;
        const was = byPage.get(page);
        if (!was || c.ratio > was.ratio) byPage.set(page, c);
    }
    const ranked = [...byPage.values()].sort((a, b) => b.ratio - a.ratio);
    return ranked.filter((c, i) => i === 0 || c.mode === 'both').slice(0, Math.max(1, max));
}

module.exports = { DIFF_THRESHOLD, decodePng, diffRatio, groupKey, pickPair, decide, captionFor, plainCaption, altFor, pickStoryShots, relevantPage };
