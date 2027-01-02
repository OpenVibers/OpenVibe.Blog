'use strict';
/**
 * Looks for a whole post (files plan 0102, C1): a preset for the occasion and single knobs over it, kept in the
 * revision's fields as `look` beside layout and art. Only what the writer chose is stored; a knob left out takes the
 * preset's own. A post without a look renders exactly as before looks existed (layout 'article' is the preset story,
 * 'devblog' the preset devblog).
 *
 * { preset, accent 0-359, width text|wide|full, font sans|serif|mono, density calm|dense, contents, numbers,
 *   opening art|cover|plain, shelf end|side|none, backdrop plain|glow|grid|paper }
 */
const { ApiError } = require('../http/errors');

const CHOICES = {
    width: ['text', 'wide', 'full'], font: ['sans', 'serif', 'mono'], density: ['calm', 'dense'],
    opening: ['art', 'cover', 'plain'], shelf: ['end', 'side', 'none'], backdrop: ['plain', 'glow', 'grid', 'paper'],
};
const SWITCHES = ['contents', 'numbers'];
const KNOBS = ['accent', ...Object.keys(CHOICES), ...SWITCHES];

// contents: null is today's rule (a list from three sections on); true lists from one, false never.
const PRESETS = {
    story: { short: 'An article', name: 'Story', about: 'The plain article: a title, its picture, the text.', width: 'text', font: 'sans', density: 'calm', contents: null, numbers: false, opening: 'art', shelf: 'end', backdrop: 'plain' },
    devblog: { short: 'An update', name: 'Devblog', about: 'The update look: title art, one part per heading over its picture.', width: 'full', font: 'sans', density: 'calm', contents: null, numbers: false, opening: 'art', shelf: 'end', backdrop: 'plain' },
    report: { short: 'An audit or incident', name: 'Report', about: 'Audits and incidents: facts, contents and files at the side, numbered sections.', width: 'wide', font: 'sans', density: 'dense', contents: true, numbers: true, opening: 'plain', shelf: 'side', backdrop: 'plain' },
    evidence: { short: 'What happened, with proof', name: 'Evidence', about: 'A timeline down the side; quotes and sources stand out.', width: 'text', font: 'serif', density: 'calm', contents: false, numbers: false, opening: 'plain', shelf: 'end', backdrop: 'paper' },
    guide: { short: 'How to, step by step', name: 'Guide', about: 'Steps in order, large code, "On this page".', width: 'text', font: 'sans', density: 'calm', contents: true, numbers: true, opening: 'plain', shelf: 'end', backdrop: 'plain' },
    data: { short: 'Tables and charts', name: 'Data', about: 'Wide: tables and charts first, the words around them.', width: 'wide', font: 'sans', density: 'dense', contents: false, numbers: false, opening: 'plain', shelf: 'end', backdrop: 'grid' },
    note: { short: 'A few words', name: 'Note', about: 'Short: no opening picture, the words at once.', width: 'text', font: 'sans', density: 'calm', contents: false, numbers: false, opening: 'plain', shelf: 'end', backdrop: 'plain' },
};
// The knobs a preset's page can draw, where that is not all of them: the devblog page is the shared update layout (title
// art over full-width parts), so it takes the colour as its hue and the files, nothing else. The editor and the API guide
// say this from here.
const TAKES = { devblog: ['accent', 'shelf'] };
const takes = (preset) => TAKES[preset] || KNOBS;
const bad = (detail) => new ApiError(422, 'post.look', detail);

/**
 * The look to store, from what was sent and the revision it edits (as art is): null clears it, an object changes only
 * what it names (a knob sent as null goes back to the preset's), a new preset keeps the knobs already chosen.
 */
function clean(sent, head) {
    if (sent === undefined) sent = head;
    if (sent == null || sent === '') return null;
    if (typeof sent !== 'object' || Array.isArray(sent)) throw bad(`look is { preset, ${KNOBS.join(', ')} }`);
    const before = head && typeof head === 'object' && !Array.isArray(head) && sent !== head ? head : {};
    const all = { ...before, ...sent };
    const out = {};
    if (!Object.hasOwn(PRESETS, all.preset)) throw bad(`look.preset is one of ${Object.keys(PRESETS).join(', ')}`);
    out.preset = all.preset;
    if (all.accent != null && all.accent !== '') {
        const n = Number(all.accent);
        if (!Number.isFinite(n)) throw bad('look.accent is a colour in degrees (0-359)');
        out.accent = ((Math.round(n) % 360) + 360) % 360;
    }
    for (const [k, list] of Object.entries(CHOICES)) {
        if (all[k] == null || all[k] === '') continue;
        if (!list.includes(all[k])) throw bad(`look.${k} is one of ${list.join(', ')}`);
        out[k] = all[k];
    }
    for (const k of SWITCHES) {
        if (all[k] == null || all[k] === '') continue;
        if (typeof all[k] !== 'boolean') throw bad(`look.${k} is true or false`);
        out[k] = all[k];
    }
    return out;
}

/** The look a page draws: the preset's knobs with the chosen ones over them, or null for a post without a look. */
function resolve(fields) {
    const look = fields && fields.look;
    if (!look || !Object.hasOwn(PRESETS, look.preset)) return null;
    const { name, about, short, ...knobs } = PRESETS[look.preset];
    const out = { preset: look.preset, ...knobs, accent: null };
    for (const k of KNOBS) if (look[k] != null) out[k] = look[k];
    return out;
}

/**
 * The editor's form fields (look_preset, look_width, …) as a look; '' as the preset is "no look". A knob left empty
 * (Colour cleared, "The preset's") is sent as null, so it goes back to the preset's instead of keeping the stored one;
 * a knob the form does not carry is left out and stays as it was.
 */
function fromForm(b) {
    if (b.look_preset === undefined) return undefined;
    if (!b.look_preset) return null;
    const look = { preset: String(b.look_preset) };
    for (const k of KNOBS) {
        const v = b[`look_${k}`];
        if (v === undefined) continue;
        if (v === '') { look[k] = null; continue; }
        look[k] = SWITCHES.includes(k) ? (v === 'yes' ? true : v === 'no' ? false : v) : v;
    }
    return look;
}

/** One example a preset: what the API guide shows and its test sends. */
const EXAMPLES = {
    story: { preset: 'story', font: 'serif' },
    devblog: { preset: 'devblog', accent: 280 },
    report: { preset: 'report', accent: 210 },
    evidence: { preset: 'evidence', accent: 20 },
    guide: { preset: 'guide', width: 'wide' },
    data: { preset: 'data', width: 'full', backdrop: 'glow' },
    note: { preset: 'note', font: 'mono' },
};

module.exports = { PRESETS, CHOICES, SWITCHES, KNOBS, TAKES, EXAMPLES, takes, clean, resolve, fromForm };
