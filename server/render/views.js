'use strict';
/**
 * Views on every post (12-25, the owner: "add the views feature to everything else, like pastes and posts … so we can
 * [see] how many engagement"). One system, OpenVibe.Media's view store through openvibe-shared/ov-views.js (4.532.0):
 *
 *   a card        data-ov-view="blog:post:<id>" (an impression once it is a second on screen) and, in its meta line,
 *                 <span data-ov-view-count></span>, which ov-views.js fills with the eye and the public number;
 *   a post page   <span data-ov-view-count="blog:post:<id>"> beside the date (a count of its own, no impression) and
 *                 data-ov-view-open on the page's <main> (render/layout.js). Shared opens it once, also after a Boost
 *                 swap without a load, and stops it when the page is left: no script of Blog's own calls open
 *                 (the owner's rule, 12-25).
 *
 * The ref is the one Network's feed and Community already name a post by (service blog, type post, the post id), so
 * one post has one number on every site. Only a published public post is counted: an unlisted, members-only or private
 * post, a draft or a preview carries no ref and no count place, so it is neither counted nor says a number.
 */
const { subjectOf } = require('./name-mark');

const ID_RE = /^[A-Za-z0-9_-]{1,120}$/;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** `blog:post:<id>` for a published public post, else '' (never counted, never shown). */
function viewKey(post) {
    if (!post || post.state !== 'published' || post.visibility !== 'public') return '';
    const id = post.id == null ? '' : String(post.id);
    return ID_RE.test(id) ? `blog:post:${id}` : '';
}

/** The author's Network subject, so their own sign-in reads the real numbers; nothing for AI or unknown writers. */
function creatorAttr(author) {
    const s = author ? subjectOf(author) : null;
    return s ? ` data-ov-view-creator="${esc(s)}"` : '';
}

/** ` data-ov-view="blog:post:<id>"[ data-ov-view-creator="usr_…"]` for a card, or ''. */
function cardAttrs(post, author) {
    const key = viewKey(post);
    return key ? ` data-ov-view="${esc(key)}"${creatorAttr(author)}` : '';
}

/** The count place inside a card (it reads the card's ref), or ''. */
function cardCount(post) {
    return viewKey(post) ? '<span class="bl-views" data-ov-view-count></span>' : '';
}

/** The count in a shared devblog meta line: in the date's own chip look (devblog.css .ovdb-date), shown once it has a number. */
function chipCount(post) {
    const inner = cardCount(post);
    return inner ? `<span class="ovdb-date bl-views-chip">${inner}</span>` : '';
}

/** The count place on a post's own page (it names the post itself, so it is not an impression), or ''. */
function pageCount(post) {
    const key = viewKey(post);
    return key ? `<span class="bl-views" data-ov-view-count="${esc(key)}"></span>` : '';
}

/** ` data-ov-view-open="blog:post:<id>"[ data-ov-view-creator]` for the post page's <main>, or ''. */
function openAttrs(post, author) {
    const key = viewKey(post);
    return key ? ` data-ov-view-open="${esc(key)}"${creatorAttr(author)}` : '';
}

/**
 * A shared devblog card or banner (openvibe-shared/devblog renders them, and has no place for views): the ref on its
 * opening tag, the count in the given line right after `after` (at the line's start without it). A card's count follows
 * its date. The banner's follows its Read more button: its long date ("Wednesday, 30 September 2026") and its tag fill
 * a 390 px line already, so beside the date the count would add a line. Unchanged when the post is not counted, or
 * when the markup is not the one expected.
 */
function decorate(markup, post, author, { open, meta, after }) {
    const s = String(markup);
    const attrs = cardAttrs(post, author);
    const gt = s.indexOf('>');
    if (!attrs || !s.startsWith(open) || gt < 0 || !s.includes(meta)) return s;
    const tagged = s.slice(0, gt) + attrs + s.slice(gt);   // the attributes go at the end of the opening tag
    const at = tagged.indexOf(meta) + meta.length;
    const end = tagged.indexOf('</p>', at);
    const mark = tagged.indexOf(after, at);
    const put = mark >= 0 && mark < end ? mark + after.length : at;
    return tagged.slice(0, put) + chipCount(post) + tagged.slice(put);
}
const devblogCard = (markup, post, author) => decorate(markup, post, author, { open: '<li class="ovdb-card"', meta: '<p class="ovdb-card-meta">', after: '</time>' });
const devblogHero = (markup, post, author) => decorate(markup, post, author, { open: '<section class="ovdb ovdb-hero', meta: '<p class="ovdb-hero-go">', after: '</a>' });

/** The shared views client on a counted post page (the navbar loads it too; it runs once), or ''. */
function pageScripts(post, { sharedUrl }) {
    return viewKey(post) ? `<script src="${esc(sharedUrl)}" defer></script>` : '';
}

module.exports = { viewKey, cardAttrs, cardCount, pageCount, openAttrs, devblogCard, devblogHero, pageScripts };
