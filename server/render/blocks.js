'use strict';

/**
 * Blog's rendering of a body that is Markdown plus blocks (openvibe-publishing/blocks).
 *
 * The Markdown stays the source of truth: a revision keeps it, revisions diff it, and the editor
 * writes it. This module parses it into a block tree, resolves the Media ids it names and renders
 * the tree server-side — every block has a plain-HTML form, so a reader without JavaScript sees
 * the same thing a reader with it does.
 *
 * A post's images are its attachments: the renderer never guesses a URL and a Media object that is
 * gone renders as an explicit placeholder.
 */
const blocks = require('openvibe-publishing/blocks');
const ssr = require('openvibe-publishing/ssr');
const marks = require('openvibe-publishing/marks');
const { escapeHtml: esc } = ssr;

// A post may fold a block away: <details><summary>…</summary>…</details>. The package's renderer
// escapes raw HTML on purpose, so Blog renders exactly this one shape itself — the summary as text,
// the inside as Markdown — and leaves every other tag to be escaped. Patch notes keep the full commit
// list there.
const DETAILS = /<details>\s*<summary>([\s\S]*?)<\/summary>([\s\S]*?)<\/details>/gi;
// A media line in the prose: [[media:med_…]] on its own line, the way a post names an attachment.
// A file its post's readers cannot open yet (attachment.opening, domain/file-visibility.js): its name and why, never a link.
const OPENING_WORDS = { coming: 'On its way: it opens here in a minute', closed: 'Not available' };
function openingFile(att, attrs = {}) {
    const name = esc(attrs.text || attrs.title || att.alt || 'File'), said = OPENING_WORDS[att.opening] || OPENING_WORDS.coming;
    const data = ' data-media-id="' + esc(att.mediaId) + '" data-file-state="' + esc(att.opening) + '"';
    if (attrs.size === 'chip') return '<span class="ov-file-chip ov-file-opening"' + data + '>' + name + ' <span class="ov-file-wait">(' + esc(said.split(':')[0].toLowerCase()) + ')</span></span>';
    return '<figure class="ov-file-plain ov-file-opening"' + data + '><span class="ov-file-link"><span class="ov-file-name">' + name + '</span>'
        + '<span class="ov-file-wait" role="status">' + esc(said) + '</span></span>' + (att.caption && attrs.size !== 'line' ? '<figcaption>' + esc(att.caption) + '</figcaption>' : '') + '</figure>';
}

const MEDIA_LINE = /^[ \t]*\[\[media:(med_[0-9A-HJKMNP-TV-Z]{26})\]\][ \t]*$/m;

// A list item that opens with a bold lead-in (`**Lead.** text`) gets this class, and css/blocks.css draws only those as
// cards with the lead on its own line. CSS alone cannot tell: `strong:first-child` skips the words before it, so
// "Run the **migrate** step" was drawn as a card broken in the middle of its sentence.
function markListLeads(html) {
    return html
        .replace(/<li>(?=<strong>)/g, '<li class="ov-list-lead">')
        .replace(/<li>(?=<p><strong>)/g, '<li class="ov-list-lead">');
}

/** The prose of a body, with the folds Blog renders itself. */
function renderProse(text, given) {
    // Long-form prose: a newline is a space (openvibe-publishing 1.8.0 softBreaks; 12-10).
    const opts = { softBreaks: true, ...given };
    const source = String(text || '');
    let out = '';
    let last = 0;
    DETAILS.lastIndex = 0;
    let m;
    while ((m = DETAILS.exec(source))) {
        out += markListLeads(ssr.renderMarkdown(source.slice(last, m.index), opts));
        out += '<details class="ov-details"><summary>' + esc(m[1].replace(/<[^>]*>/g, '').trim()) + '</summary>' + markListLeads(ssr.renderMarkdown(m[2], opts)) + '</details>';
        last = m.index + m[0].length;
    }
    out += markListLeads(ssr.renderMarkdown(source.slice(last), opts));
    return out;
}

/** The sections of a tree: the blocks that carry an id (a section), with their heading. */
function sectionsOf(tree) {
    const out = [];
    const walk = (node) => {
        if (node.type === 'section' && node.attrs && typeof node.attrs.id === 'string') {
            const heading = firstHeading(node);
            out.push({ id: node.attrs.id, name: (heading && marks.plain(heading).trim()) || node.attrs.id, by: node.attrs.by || null });
        }
        for (const child of node.children || []) walk(child);
    };
    walk(tree);
    return out;
}

/** The heading of a block: the first "# ", "## " or "### " line of its prose. */
function firstHeading(node) {
    for (const child of node.children || []) {
        if (child.type !== 'text') continue;
        const m = String(child.value || '').match(/^#{1,3}\s+(.+)$/m);
        if (m) return m[1].trim();
    }
    return null;
}

/** The first line of a block's prose that is not a heading: the hero's teaser. */
function firstProse(node) {
    for (const child of node.children || []) {
        if (child.type !== 'text') continue;
        const line = String(child.value || '').split('\n').map((s) => s.trim()).find((s) => s && !/^#{1,3}\s/.test(s));
        if (line) return line;
    }
    return null;
}

/** The patch-notes windows a body folds: every { from, to } a patchnotes block names. */
function patchNoteWindows(tree) {
    const out = [];
    blocks.walk(tree, (node) => {
        if (node.type === 'patchnotes') out.push({ from: node.attrs.from || null, to: node.attrs.to || null });
    });
    return out;
}

/** The hero of a tree: the first hero block, with its art. */
function heroOf(tree) {
    for (const child of tree.children || []) {
        if (child.type === 'hero') return child;
    }
    return null;
}

/**
 * Render a body.
 *
 *   renderBody(content, attachments, {
 *     urlFor,           (mediaId) → the delivery URL
 *     media,            (mediaId) → { width, height, alt, credit } | null   (what Media knows)
 *     rel,              the link rel of editorial text
 *     reactions,        { sectionId: { up, down } }   the counts
 *     reactionAction,   where the reaction form posts
 *     csrf, signedIn, loginUrl, path,
 *     person,           (subject) → { name, url }   (a section's byline)
 *     patchNotes,       (from, to) → [ { site, commits } ]   (the folded list)
 *     headingShift,     how far the Markdown headings move
 *     file,             (mediaId, attrs) → HTML for a file block, or null for its plain link (openvibe-publishing/blocks)
 *     code,             true on a page: code in colour with its title, notes and marks (openvibe-shared/ov-code); feeds and JSON
 *                       keep the plain pre > code
 *   })
 */
function renderBody(content, attachments = [], options = {}) {
    const tree = blocks.parse(content);
    const byId = new Map((attachments || []).map((a) => [a.mediaId, a]));
    const used = new Set();
    const urlFor = options.urlFor || (() => null);

    const media = (mediaId) => {
        const att = byId.get(mediaId);
        if (!att) return null;
        used.add(att.id);
        if (att.broken || att.state === 'broken') return { broken: true };
        return {
            width: att.width || null,
            height: att.height || null,
            alt: att.alt || '',
            caption: att.caption || null,
            credit: att.credit || null,
        };
    };

    // A media line in the prose is an attachment of the post: the same figure the Markdown path drew.
    const renderText = (value, given) => {
        const opts = { ...given, code: options.code === true };
        const parts = String(value).split(new RegExp(MEDIA_LINE.source, 'm'));
        if (parts.length === 1) return renderProse(value, opts);
        let out = '';
        parts.forEach((part, i) => {
            if (i % 2 === 0) { out += renderProse(part, opts); return; }
            const att = byId.get(part);
            if (att) { used.add(att.id); out += figureOf(att); return; }
            out += '<figure class="ov-media ov-media-broken" data-media-id="' + esc(part) + '" data-state="not_attached">'
                + '<div class="ov-media-missing" role="img" aria-label="Media not attached">This media is not attached to the post.</div></figure>';
        });
        return out;
    };

    const figureOf = (att) => {
        if (att.broken || att.state === 'broken') {
            return '<figure class="ov-media ov-media-broken" data-media-id="' + esc(att.mediaId) + '" data-state="broken">'
                + '<div class="ov-media-missing" role="img" aria-label="This media is no longer available.">This media is no longer available.</div></figure>';
        }
        const url = urlFor(att.mediaId, att);
        if (!url) {
            return '<figure class="ov-media ov-media-broken" data-media-id="' + esc(att.mediaId) + '" data-state="unresolved">'
                + '<div class="ov-media-missing" role="img" aria-label="This media is no longer available.">This media is no longer available.</div></figure>';
        }
        const caption = att.caption ? '<figcaption>' + esc(att.caption) + '</figcaption>' : '';
        return '<figure class="ov-media" data-media-id="' + esc(att.mediaId) + '" data-state="' + esc(att.state || 'available') + '">'
            + '<img src="' + esc(url) + '" alt="' + esc(att.alt || '') + '" loading="lazy" decoding="async">'
            + caption + '</figure>';
    };

    const file = (id, attrs) => {
        const att = byId.get(id);
        if (att && att.opening) { used.add(att.id); return openingFile(att, attrs); }
        return typeof options.file === 'function' ? options.file(id, attrs) : null;
    };

    const common = {
        file,
        rel: options.rel,
        renderText,
        urlFor,
        media,
        person: options.person,
        patchNotes: options.patchNotes,
        reactions: options.reactions,
        reactionAction: options.reactionAction,
        csrf: options.csrf,
        signedIn: options.signedIn,
        loginUrl: options.loginUrl,
        path: options.path,
    };
    // A post page owns the h1: the hero's "# Name" is that h1, so the page renders the hero itself
    // (headingShift 0) and the body without it. Elsewhere (feeds, JSON, previews) the hero stays in place.
    const hero = heroOf(tree);
    const separate = Boolean(options.separateHero) && hero;
    const body = separate ? { ...tree, children: (tree.children || []).filter((c) => c !== hero) } : tree;
    const html = blocks.render(body, { ...common, headingShift: options.headingShift });
    // The Markdown renderer never writes an h1 (a page owns it), so the hero's first heading is raised
    // to the page's title here: "# Printed & Polished" IS this page's h1.
    const heroHtml = separate
        ? blocks.render({ type: 'root', children: [hero] }, { ...common, headingShift: 0 }).replace(/<h2>([\s\S]*?)<\/h2>/, '<h1>$1</h1>')
        : null;

    return {
        tree, html, heroHtml,
        sections: sectionsOf(tree), hero,
        heroHeading: separate ? (firstHeading(hero) && marks.plain(firstHeading(hero)).trim()) || null : null,
        heroProse: separate ? firstProse(hero) : null,
    };
}

/**
 * What a writer should know about the blocks of a body they saved: [{ block, message }], empty when all is well. The body
 * is kept either way (a half-typed block must not lose somebody's text); a block its renderer cannot read is drawn
 * without its bad rows, and a picture that does not exist stands as "no longer available". exists(id) → false when Media
 * has no such object; when it cannot say (null, a throw) nothing is said about the picture.
 */
async function problemsOf(content, { exists = async () => null } = {}) {
    const tree = blocks.parse(content);
    const out = blocks.validate(tree).errors.map((e) => ({ block: e.path, message: e.message }));
    const named = new Map(); // id → the block that names it first
    const names = (block, ids) => { for (const id of ids) if (/^med_[0-9A-HJKMNP-TV-Z]{26}$/.test(String(id)) && !named.has(id)) named.set(id, block); };
    blocks.walk(tree, (node) => {
        const a = node.attrs || {};
        if (node.type === 'text') names('media', [...String(node.value).matchAll(new RegExp(MEDIA_LINE.source, 'gm'))].map((m) => m[1]));
        else if (node.type === 'figure' || node.type === 'audio') names(node.type, [a.src]);
        else if (node.type === 'pic') names('pic', [a.id]);
        else if (node.type === 'hero') names('hero', [a.art]);
        else if (node.type === 'compare') names('compare', [a.before, a.after]);
        else if (node.type === 'gallery') names('gallery', String(a.items || '').split(/[\s,]+/));
    });
    await Promise.all([...named].slice(0, 40).map(async ([id, block]) => {
        let there = null;
        try { there = await exists(id); } catch { there = null; }
        if (there === false) out.push({ block, message: `OpenVibe.Media has no picture ${id}` });
    }));
    return out.slice(0, 50);
}

/** The plain text of a body: what a feed, a search document and an AI reader get. */
function bodyText(content) {
    return blocks.toText(blocks.parse(content));
}

/**
 * A body in a line or two, for a description, a card or a list: its own words, not its blocks (a post that opens with one had
 * ":::stats{title=…}" in its search result). A body of blocks alone is said by what they say; a key in one is hidden there.
 */
function wordsOf(content, max) {
    const tree = blocks.parse(content);
    const words = ssr.markdownToText((tree.children || []).filter((c) => c.type === 'text').map((c) => c.value).join('\n\n'), max);
    return words || ssr.markdownToText(blocks.toText(tree), max);
}

/** The blocks of a body, as the tree the API hands out next to the Markdown. */
function bodyBlocks(content) {
    return blocks.parse(content);
}

module.exports = { problemsOf, renderBody, bodyText, wordsOf, bodyBlocks, sectionsOf, firstHeading, heroOf, patchNoteWindows, renderProse };
