'use strict';
/**
 * How a post's cover stands (2027-01-02), kept in the revision's fields as `cover` beside layout, art and look:
 *   { focus, fit, ratio }
 * focus: the part that stays in view wherever the cover is cropped (cards, the banner, a wide opening): 'left bottom', '30% 80%'.
 * fit:   'crop' (as ever) or 'whole', which shows all of it with bars at its sides.
 * ratio: the shape of the cover on the post's own page ('16:9', '21:9', '4:3'); without one it is as tall as it is.
 * The words are the ones a picture in the text takes (openvibe-publishing/blocks): one rule for both.
 */
const blocks = require('openvibe-publishing/blocks');
const { ApiError } = require('../http/errors');

const KEYS = ['focus', 'fit', 'ratio'];
const FITS = ['crop', 'whole'];
const bad = (detail) => new ApiError(422, 'post.cover', detail);
const A_PICTURE = 'med_00000000000000000000000000';

/** What openvibe-publishing says of a picture's setting, or null. */
function problemOf(key, value) {
    const found = blocks.validate({ type: 'root', children: [{ type: 'figure', attrs: { src: A_PICTURE, alt: 'x', [key]: value }, children: [] }] });
    const list = Array.isArray(found) ? found : found.problems || found.errors || [];
    return list.length ? String(list[0].message || list[0]) : null;
}

/** The cover to store: null clears it, an object changes only what it names, a setting sent as null goes back. */
function clean(sent, head) {
    if (sent === undefined) sent = head;
    if (sent == null || sent === '') return null;
    if (typeof sent !== 'object' || Array.isArray(sent)) throw bad('cover is { focus, fit, ratio }');
    const before = head && typeof head === 'object' && !Array.isArray(head) && sent !== head ? head : {};
    const all = { ...before, ...sent };
    const out = {};
    for (const key of KEYS) {
        const v = all[key];
        if (v == null || v === '') continue;
        if (key === 'fit') { if (!FITS.includes(v)) throw bad(`cover.fit is one of ${FITS.join(', ')}`); if (v !== 'crop') out.fit = v; continue; }
        const problem = typeof v === 'string' ? problemOf(key, v) : `${key} is written in words`;
        if (problem) throw bad(`cover.${problem.replace(/^figure /, '')}`);
        out[key] = v;
    }
    return Object.keys(out).length ? out : null;
}

/** The same for the shared card, banner and head (openvibe-shared/devblog: image_at, image_fit). */
const forCard = (cover) => ({ ...(cover && cover.focus ? { image_at: cover.focus } : {}), ...(cover && cover.fit ? { image_fit: cover.fit } : {}) });

/** The post page's own cover figure: its class and style, empty when nothing was chosen. */
function figureAttrs(cover) {
    if (!cover) return '';
    const style = [cover.ratio && `--cover-ratio:${cover.ratio.replace(':', ' / ')}`, cover.focus && `--cover-at:${cover.focus}`, cover.fit === 'whole' && '--cover-fit:contain'].filter(Boolean).join(';');
    return style ? ` style="${style}"${cover.ratio ? ' data-cover-ratio' : ''}` : '';
}

module.exports = { KEYS, FITS, clean, forCard, figureAttrs };
