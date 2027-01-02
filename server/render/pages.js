'use strict';

/**
 * Public pages (HTML bodies; layout.js wraps them). Everything a reader needs is in the HTML:
 * post text, media figures (or an explicit "media unavailable" placeholder), sources, tags,
 * series navigation, author links, feeds and the Community comment thread with a plain form.
 * Values are escaped by ssr.html unless wrapped in raw(); Markdown goes through the package's
 * safe renderer.
 */
const ssr = require('openvibe-publishing/ssr');
const { figureHtml } = require('openvibe-publishing/media');
const { plainCaption } = require('../patch-notes/shots');
const blockRender = require('./blocks');
const { wordsOf } = blockRender;
const { asset, audioPlayer } = require('./layout');
const kit = require('openvibe-shared/kit');
const ovServe = require('openvibe-shared/serve');

/** Save (plan 10.1): a post that is not private goes to the person's Saved on every OpenVibe site (ov-save.js). */
function saveButton(shareUrl, post, rev) {
    if (post.visibility === 'private') return '';
    let site = '';
    try { site = new URL(shareUrl).hostname.replace(/^www\./, ''); } catch { return ''; }
    return String(h` <button data-ov-save data-site="${site}" data-kind="post" data-id="${String(post.id)}" data-title="${rev.fields.title}" data-url="${shareUrl}" hidden></button><script src="${ovServe.url('ov-save.js')}" defer></script>`);
}
/**
 * Ask your agent (openvibe-shared kit.askAgent, plan 122): one chip beside Share that opens the reader's Vibe in the Dock
 * with a question about this post waiting in its box, its title and address included; it never sends for them. Not on a
 * private post, the same as Save.
 */
function askButton(shareUrl, post, rev) {
    if (post.visibility === 'private') return '';
    return ' ' + kit.askAgent({ text: `About the post “${rev.fields.title}” (${shareUrl}): `, small: false });
}
// The devblog look (openvibe-shared/devblog, 4.348.0): a post as its title art and its parts over their pictures.
const devblog = require('openvibe-shared/devblog');
const looks = require('../domain/looks');
const covers = require('../domain/covers');

const { html: h, raw, escapeHtml: esc } = ssr;
const { markAttr } = require('./name-mark');
const views = require('./views');
const MEDIA_LINE = /^[ \t]*\[\[media:(med_[0-9A-HJKMNP-TV-Z]{26})\]\][ \t]*$/m;
// The prose of a post without rich blocks: the same renderer as the blocks' prose, so folds, tables and list leads come
// out alike in both layouts.
const renderMarkdownWithDetails = (source, given) => blockRender.renderProse(source, given);

const dateLabel = (v) => (v ? new Date(v).toISOString().slice(0, 10) : null);

// ── The reading layout (owner ask 3, the blog outcomes: research-2026-10-30/market/outcomes/blog.md) ──
// A stated read time, and a contents list built from the post's own sections. Markdown's "##" renders as <h3> (the
// page's h1 is the title), so a post's sections are its top-level <h3>s; those inside a fold (<details>) get an id but
// stay out of the list, since a link into a closed fold lands on nothing.
const WORDS_PER_MINUTE = 265;
/** "≈ N min read" from the Markdown: rounded, never 0; code blocks, media lines and link targets are not read. */
function readMinutes(content) {
    const text = String(content || '')
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/\[\[media:[^\]]*\]\]/g, ' ')
        .replace(/\]\([^)]*\)/g, ' ')
        .replace(/<[^>]+>/g, ' ');
    const words = (text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) || []).length;
    return Math.max(1, Math.round(words / WORDS_PER_MINUTE));
}
const RESERVED_IDS = new Set(['main', 'comments', 'contents', 'sources', 'series', 'top']);
const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&#x27;': "'" };
const decode = (t) => t.replace(/&(?:amp|lt|gt|quot|#39|#x27);/g, (m) => ENTITIES[m]);
const slug = (t) => t.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64);
/** The body with an id on every section heading, and the top-level sections for the contents list. */
function sectionsOf(bodyHtml) {
    const used = new Set(RESERVED_IDS);
    const sections = [];
    let depth = 0;
    const html = String(bodyHtml).replace(/<details\b[^>]*>|<\/details>|<h3>([\s\S]*?)<\/h3>/g, (m, inner) => {
        if (m.startsWith('<details')) { depth++; return m; }
        if (m === '</details>') { depth = Math.max(0, depth - 1); return m; }
        const text = decode(inner.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
        const base = slug(text) || 'section';
        let id = base;
        for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
        used.add(id);
        if (depth === 0 && text) sections.push({ id, text });
        return `<h3 id="${id}">${inner}</h3>`;
    });
    return { html, sections };
}
/** The contents list: a fold under the title on phones, a rail beside the text on wide screens (CSS picks one). */
function contentsHtml(sections) {
    const list = h`<ol>${sections.map((x) => h`<li><a href="#${x.id}">${x.text || x.name}</a></li>`)}</ol>`;
    return String(h`<nav class="toc-rail" aria-labelledby="toc-rail-h"><h2 id="toc-rail-h">On this page</h2>${list}</nav>`);
}
function contentsFold(sections) {
    const list = h`<ol>${sections.map((x) => h`<li><a href="#${x.id}">${x.text || x.name}</a></li>`)}</ol>`;
    return String(h`<details class="toc-fold"><summary>On this page <span>${sections.length} sections</span></summary>${list}</details>`);
}
/** The series: one line under the title; the previous and next parts, and the parts around this one, after the text. */
function seriesLine(series) {
    const where = series.position && series.total ? `Part ${series.position} of ${series.total} in the series` : (series.position ? `Part ${series.position} of the series` : 'Part of the series');
    return String(h`<p class="series-line">${where} <a href="${series.url}">${series.title}</a></p>`);
}
function seriesFoot(series) {
    const step = (it, rel, label) => (it ? h`<a rel="${rel}" href="${it.url}"><small>${label}</small><span>${it.title}</span></a>` : '');
    const nav = series.prev || series.next ? h`<nav class="series-nav" aria-label="${`More in ${series.title}`}">${step(series.prev, 'prev', 'Previous')}${step(series.next, 'next', 'Next')}</nav>` : '';
    const items = series.items || [];
    const more = items.length > 1 ? h`<details class="series-more"><summary>More in ${series.title}${series.total ? h` <span>${series.total} parts</span>` : ''}</summary><ol start="${series.start || 1}">${items.map((x) => (x.current ? h`<li aria-current="page">${x.title}</li>` : h`<li><a href="${x.url}">${x.title}</a></li>`))}</ol><p><a href="${series.url}">${series.total ? `All ${series.total} parts` : 'The whole series'}</a></p></details>` : '';
    return String(h`${nav}${more}`);
}
// data-ov-time: openvibe-shared's theme-loader.js writes it in the reader's own time zone and clock.
const time = (v) => raw(ssr.timeTag(v == null ? null : new Date(v).toISOString(), { label: dateLabel(v) || undefined }).replace('<time ', '<time data-ov-time="date" '));
// A post's time, readable (12-18, the owner: "add nice timestamp"): a calendar glyph, the day and the time it first went out.
// The server writes them in UTC and says so; public/js/post-time.js writes them in the reader's own time zone (2027-01-02: the day stood
// in UTC, so a post of January 1, 7:05 PM said January 2) and adds "2 h ago" within a week. `quiet` is the day alone, without that chip.
const LONG_DATE = new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
const LONG_TIME = new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeStyle: 'short', timeZone: 'UTC' });
const FULL_TIME = new Intl.DateTimeFormat('en-US', { dateStyle: 'full', timeStyle: 'short', timeZone: 'UTC' });
const CAL = '<svg class="ov-ts-ic" viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15" rx="3"/><path d="M8 3v4M16 3v4M3.5 10h17"/></svg>';
const stamp = (v, { quiet = false, first = null } = {}) => {
    if (v == null || !Number.isFinite(Number(new Date(v)))) return '';
    const d = new Date(v);
    return raw(`<time class="ov-ts${quiet ? ' ov-ts-quiet' : ''}" datetime="${d.toISOString()}"${first ? ` data-first="${new Date(first).toISOString()}"` : ''} title="${esc(FULL_TIME.format(d))} UTC">${quiet ? '' : CAL}<span class="ov-ts-w">${esc(quiet ? LONG_DATE.format(d) : LONG_TIME.format(d) + ' UTC')}</span></time>`);
};
// Compare the publication dates readers see (UTC). Draft saves never change this date. Publishing
// the same already-public revision is a no-op; restoring an unpublished post publishes it again.
function publicUpdate(post) {
    const day = (v) => v == null || !Number.isFinite(+new Date(v)) ? '' : new Date(v).toISOString().slice(0, 10);
    const first = day(post.first_published_at || post.published_at);
    const last = day(post.published_at);
    // data-first: where both are the same day for the reader, post-time.js takes the "Updated" away.
    return first && last > first ? stamp(post.published_at, { quiet: true, first: post.first_published_at || post.published_at }) : '';
}

// Boost does a full load when the script set changes, and a post-to-post swap reuses this script.
const postTimeAssets = () => h`<link rel="stylesheet" href="${asset('css/post-time.css')}"><script src="${asset('js/post-time.js')}" defer></script>`;
// A counted post's page: its count place and the shared views client; the open itself is data-ov-view-open on <main>
// (http/public.js passes views.openAttrs to the layout). Only when the route says so (countViews: true, a reader's page
// of an active blog): a preview, a suspended blog's page that only staff can open, or a caller that does not say,
// counts nothing.
const postViewAssets = (post, o) => (o.countViews === true ? views.pageScripts(post, { sharedUrl: ovServe.url('ov-views.js') }) : '');
const postCount = (post, o) => (o.countViews === true ? views.pageCount(post) : '');

/**
 * Markdown body with media: a line `[[media:med_…]]` places that attachment's <figure> there.
 * Inline attachments that the body does not place follow the text; covers and galleries are
 * rendered by the caller. A referenced id that is not attached renders an explicit notice.
 */
function renderBody(content, attachments, options = {}) {
    return blockRender.renderBody(content, attachments, options);
}

function postListItem(item) {
    const { post, rev, url, author, tags, badge } = item;
    return h`<li class="post-item"${raw(views.cardAttrs(post, author))}>
<h2 class="post-item-title"><a href="${url}">${archiveLabel(rev.fields.title)}</a>${badge ? h` <span class="badge">${badge}</span>` : ''}</h2>
<p class="meta">${time(post.published_at)}${author ? h` · <a href="${author.url}"${markAttr(author)}>${author.name}</a>` : ''}${raw(views.cardCount(post))}</p>
<p class="summary">${rev.fields.summary || wordsOf(rev.content, 220)}</p>
${tags && tags.length ? h`<p class="tags">${tags.map((t) => h`<a href="${t.url}">#${t.name}</a> `)}</p>` : ''}
</li>`;
}

const archiveLabel = (text) => String(text || '').replace(/\bOpenRestream\b/g, 'OpenRe.Stream');

function postList(items, empty = 'Nothing published here yet.') {
    if (!items.length) return h`<p class="empty">${empty}</p>`;
    return h`<ol class="post-list">${items.map(postListItem)}</ol>`;
}

function feedLinksHtml(feeds) {
    if (!feeds.length) return '';
    return h`<p class="feeds">Follow: ${feeds.map((f, i) => h`${i ? ' · ' : ''}<a href="${f.href}" type="${f.mime}">${f.label}</a>`)}</p>`;
}

/** A blog's front page (the network's home, the official blog's first page, is render/home.js). */
function blogIndex({ blog, blogUrl, items, pager, feeds, series, categories, canWrite }) {
    return String(h`<header class="blog-header">
<h1>${blog.title}</h1>
${blog.description ? h`<p class="lede">${blog.description}</p>` : ''}
${raw(feedLinksHtml(feeds))}
${canWrite ? h`<p><a class="button" href="/write/@${blog.handle}">Write on this blog</a></p>` : ''}
</header>
<section aria-label="Posts">${postList(items)}</section>
${raw(ssr.paginationHtml(pager))}
${series.length ? h`<section class="side"><h2>Series</h2><ul>${series.map((s) => h`<li><a href="${blogUrl}/series/${s.slug}">${s.title}</a></li>`)}</ul></section>` : ''}
${categories.length ? h`<section class="side"><h2>Categories</h2>${raw(categoryTree(categories, blogUrl))}</section>` : ''}`);
}

function categoryTree(nodes, blogUrl) {
    if (!nodes.length) return '';
    return `<ul>${nodes.map((n) => `<li><a href="${esc(`${blogUrl}/categories/${n.slug}`)}">${esc(n.name)}</a>${categoryTree(n.children || [], blogUrl)}</li>`).join('')}</ul>`;
}

/** Tag, category, series and author collections. */
function collection({ heading, intro, breadcrumbs, items, pager, feeds = [], empty, headingPerson = null }) {
    return String(h`${raw(ssr.breadcrumbsHtml(breadcrumbs || []))}
<header class="blog-header"><h1${markAttr(headingPerson)}>${heading}</h1>${intro ? h`<p class="lede">${intro}</p>` : ''}${raw(feedLinksHtml(feeds))}</header>
<section aria-label="Posts">${postList(items, empty)}</section>
${raw(ssr.paginationHtml(pager))}`);
}

function commentsSection(c, { postPath, csrf, signedIn, loginUrl, viewerSubject = null }) {
    // The viewer's own comment gets Edit and Delete (12-08 walk: a commenter could not fix or take one back).
    const mine = (m) => !m.deleted && viewerSubject && m.author && m.author.subject === viewerSubject;
    const own = (m) => mine(m) ? h`<details class="comment-own"><summary>Edit or delete</summary>
<form method="post" action="${postPath}/comments/${m.id}/edit" class="comment-form">
<input type="hidden" name="_csrf" value="${csrf}">
<label for="comment-edit-${m.id}">Your comment</label>
<textarea id="comment-edit-${m.id}" name="message" rows="3" maxlength="5000" required>${m.message}</textarea>
<button type="submit">Save</button>
</form>
<form method="post" action="${postPath}/comments/${m.id}/delete"><input type="hidden" name="_csrf" value="${csrf}"><button type="submit" class="danger">Delete</button></form>
</details>` : '';
    const head = '<h2>Comments</h2>';
    if (c.state === 'disabled') return `<section id="comments" class="comments">${head}<p class="empty">Comments are off for this post.</p></section>`;
    if (c.state === 'restricted') return `<section id="comments" class="comments">${head}<p class="empty">Comments are available on public posts only.</p></section>`;
    if (c.state === 'off') return `<section id="comments" class="comments">${head}<p class="empty">Comments are not connected on this server.</p></section>`;
    if (c.state === 'unavailable') return `<section id="comments" class="comments">${head}<p class="notice" role="status">Comments could not be loaded from OpenVibe.Community right now. Reload later.</p></section>`;
    const one = (m) => h`<li class="comment" id="comment-${m.id}">
<p class="meta"><strong${m.deleted ? '' : markAttr({ subject: m.author && m.author.subject, username: m.author && m.author.username, is_ai: m.origin === 'ai', is_anon: !m.author })}>${m.deleted ? '[deleted]' : (m.display_name || 'Anonymous')}</strong>${m.origin === 'ai' ? h` <span class="badge">AI</span>` : ''} · ${raw(ssr.timeTag(m.created_at, { label: dateLabel(m.created_at) }))}</p>
${m.deleted ? h`<p class="empty">This comment was deleted.</p>` : raw(`<p>${esc(m.message).replace(/\n/g, '<br>')}</p>`)}
${own(m)}
${m.replies && m.replies.length ? h`<ol class="replies">${m.replies.map(one)}</ol>` : ''}
</li>`;
    const list = c.comments.length ? h`<ol class="comment-list">${c.comments.map(one)}</ol>` : h`<p class="empty">No comments yet.</p>`;
    const more = c.nextCursor ? h`<p><a href="${postPath}?comments_after=${c.nextCursor}#comments">More comments</a></p>` : '';
    const form = c.thread && c.thread.visibility === 'locked'
        ? h`<p class="empty">This thread is locked.</p>`
        : signedIn
            ? h`<form method="post" action="${postPath}/comments" class="comment-form">
<input type="hidden" name="_csrf" value="${csrf}">
<label for="comment-message">Add a comment</label>
<textarea id="comment-message" name="message" rows="4" maxlength="5000" required></textarea>
<button type="submit">Post comment</button>
</form>`
            : h`<p><a href="${loginUrl}">Sign in with OpenVibe</a> to comment.</p>`;
    return String(h`<section id="comments" class="comments">${raw(head)}
<p class="meta">${c.threadUrl ? h`Comments are hosted by OpenVibe.Community: <a href="${c.threadUrl}">this discussion there</a>.` : h`Comments are hosted by <a href="${c.communityUrl}">OpenVibe.Community</a>.`}</p>
${list}${more}${form}</section>`);
}

/** The sections of a body: the blocks that carry an id first, then the Markdown headings that are sections too. */
function mergeSections(blockSections, markdownSections) {
    const seen = new Set();
    const out = [];
    for (const x of [...(blockSections || []), ...(markdownSections || [])]) {
        if (!x || !x.id || seen.has(x.id)) continue;
        seen.add(x.id);
        out.push(x);
    }
    return out;
}

// ── Looks (domain/looks.js): only a post that has one; a post without a look renders as it did before looks ──
/** The files a post's shelf draws: attachments with the role 'file' (openvibe-shared/ov-files draws them later). */
const shelfFiles = (attachments) => attachments.filter((a) => a && a.role === 'file' && a.mediaId && !a.broken);
function shelfHtml(files, urlFor, where) {
    if (!files.length) return '';
    return String(h`<section class="look-shelf" data-look-shelf="${where}" data-files="${files.map((a) => a.mediaId).join(' ')}" aria-label="Files"><h2>Files <span>${files.length}</span></h2>
<ul>${files.map((a) => (a.opening
        // Not open to this post's readers yet (domain/file-visibility.js): its name and why, no link to nothing.
        ? h`<li data-media-id="${a.mediaId}" data-file-state="${a.opening}"><span class="look-shelf-wait">${a.caption || a.alt || a.mediaId} <small role="status">${a.opening === 'closed' ? 'Not available' : 'On its way'}</small></span></li>`
        : h`<li data-media-id="${a.mediaId}"><a href="${urlFor(a.mediaId) || '#'}">${a.caption || a.alt || a.mediaId}</a></li>`))}</ul></section>`);
}
/** The report's facts: what a reader wants to know before the text. */
function lookFacts({ post, rev, minutes, sections, files }) {
    const when = post.first_published_at || post.published_at;
    const rows = [['Published', when ? stamp(when, { quiet: true }) : 'Not yet'], ['Reading', `${minutes} min`],
        ...(sections ? [['Sections', String(sections)]] : []), ...(files ? [['Files', String(files)]] : []), ['Revision', String(rev.number)]];
    return String(h`<dl class="look-facts">${rows.map(([k, v]) => h`<div><dt>${k}</dt><dd>${v}</dd></div>`)}</dl>`);
}
/** The look's side column (facts, contents, files) for wide screens, and the same as one fold above the text on a phone. */
function lookSide(look, { toc, facts, shelf, files }) {
    const list = toc ? String(h`<ol>${toc.map((x) => h`<li><a href="#${x.id}">${x.text || x.name}</a></li>`)}</ol>`) : '';
    const inner = `${facts}${list ? `<nav class="look-toc" aria-label="On this page"><h2>On this page</h2>${list}</nav>` : ''}${shelf}`;
    const said = [toc ? `${toc.length} section${toc.length === 1 ? '' : 's'}` : '', shelf ? `${files} file${files === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ');
    return {
        rail: `<aside class="toc-rail look-side" aria-label="About this ${look.preset === 'report' ? 'report' : 'post'}">${inner}</aside>`,
        fold: String(h`<details class="toc-fold look-fold"><summary>About this ${look.preset === 'report' ? 'report' : 'post'}${said ? h` <span>${said}</span>` : ''}</summary><div class="look-fold-in">${raw(inner)}</div></details>`),
    };
}
/** The wrapper's class and knobs, read by public/css/looks.css. */
function lookAttrs(look) {
    const knobs = ['width', 'font', 'density', 'opening', 'backdrop'].map((k) => ` data-look-${k}="${esc(look[k])}"`).join('');
    return ` look look-${look.preset}"${knobs}${look.numbers ? ' data-look-numbers' : ''}${look.accent != null ? ` data-look-accent style="--look-h:${Number(look.accent)}"` : ''} data-look="${look.preset}`;
}

/** One post. */
function postPage(o) {
    // Captions the pipeline wrote before 11-29 ("… 1440px, 2026-11-28.") read in plain words.
    if (Array.isArray(o.attachments)) o = { ...o, attachments: o.attachments.map((a) => (a && a.caption ? { ...a, caption: plainCaption(a.caption) } : a)) };
    const { blog, blogUrl, post, rev, author, tags, categories, series, attachments, citations, disclosure, decisionNote, comments, canEdit, urlFor, shareUrl } = o;
    const rel = blog.kind === 'official' ? 'noopener' : 'nofollow ugc noopener';
    // The newest unbroken cover at the first position, as the index and the feed Network reads (12-12, Codex's note 604: a
    // post with four covers showed the oldest on its page and the newest in the feed).
    const newer = (a, b) => (Number(a.position) || 0) - (Number(b.position) || 0) || (Number(b.id) - Number(a.id)) || String(b.id).localeCompare(String(a.id));
    const cover = attachments.filter((a) => a.role === 'cover' && !a.broken).sort(newer);
    const gallery = attachments.filter((a) => a.role === 'gallery');
    const rendered = renderBody(rev.content, attachments, { ...(o.bodyOptions || { urlFor, rel }), separateHero: true, code: true });
    // Term links, only when the public page asks (o.terms): Devblog's banner is plain text, so it links the body alone.
    if (o.terms) linkHeroBody(o.terms, rendered, !isDevblogPost(o));
    const heroId = rendered.hero && rendered.hero.attrs && typeof rendered.hero.attrs.art === 'string' ? rendered.hero.attrs.art : null;
    const heroArt = attachments.some(a => a.mediaId === heroId && !a.broken) ? heroId : null;
    const shareArt = cover[0]?.mediaId || heroArt;
    const shareImage = shareArt ? urlFor(shareArt) : null;
    const share = shareUrl ? h`<p class="post-share">${raw(kit.share({ title: rev.fields.title, url: shareUrl, text: rev.fields.summary || '', image: shareImage || null, kind: 'post', id: post.id }))}${raw(askButton(shareUrl, post, rev))}${raw(saveButton(shareUrl, post, rev))}</p>` : '';
    const badge = { members: 'Members only', private: 'Private', unlisted: 'Unlisted' }[post.visibility];
    const updated = publicUpdate(post);
    // The contents: the sections of the body. A block's section keeps its own id and heading; a Markdown
    // heading gets one, as it always did. The ids on the Markdown headings are added to the rendered
    // HTML, so a link into a section lands on it.
    const marked = sectionsOf(rendered.html);
    const body = { html: marked.html, sections: mergeSections(rendered.sections, marked.sections) };
    const look = looks.resolve(rev.fields);
    const toc = body.sections.length >= (look && look.contents ? 1 : 3) && !(look && look.contents === false) ? body.sections : null;
    const minutes = readMinutes(rev.content);
    const teaser = rev.fields.summary || '';
    // The hero is the page's banner: its "# Name" is the h1, its prose is the teaser, and the author's
    // summary only shows when the hero has no prose of its own.
    const heroHtml = rendered.heroHtml || null;
    const heroTitle = rendered.heroHeading || null;
    if (isDevblogPost(o)) {
        return devblogPostPage(o, { body, heroArt, cover, gallery, share, badge, updated, look, teaser: teaser || (rendered.heroProse ? wordsOf(rev.content, 240) : '') });
    }
    const files = look ? shelfFiles(attachments) : [];
    const shelf = look && look.shelf !== 'none' ? shelfHtml(files, urlFor, look.shelf) : '';
    const side = look && (look.preset === 'report' || (look.shelf === 'side' && shelf))
        ? lookSide(look, { toc, files: files.length, shelf: look.shelf === 'side' ? shelf : '', facts: look.preset === 'report' ? lookFacts({ post, rev, minutes, sections: body.sections.length, files: files.length }) : '' }) : null;
    const opening = !look || look.opening !== 'plain';
    return String(h`<link rel="stylesheet" href="${asset('css/publishing-blocks.css')}">
<link rel="stylesheet" href="${asset('css/blocks.css')}">${look ? h`<link rel="stylesheet" href="${asset('css/looks.css')}">` : ''}${raw(audioPlayer(body.html))}
${raw(ssr.breadcrumbsHtml(o.breadcrumbs))}
<div class="post-wrap${toc || side ? ' has-toc' : ''}${raw(look ? lookAttrs(look) : '')}">
${raw(side ? side.rail : toc ? contentsHtml(toc) : '')}
<div class="post-main">
<article class="post" data-post-id="${post.id}" data-revision="${rev.number}">
<header class="post-header">
${raw(heroHtml || '')}
${heroHtml && heroTitle ? '' : h`<h1 class="post-title">${rev.fields.title}</h1>`}
${teaser && !(heroHtml && rendered.heroProse) ? h`<p class="post-teaser">${teaser}</p>` : ''}
<p class="byline">${author ? h`By <a href="${author.url}" rel="author"${markAttr(author)}>${author.name}</a> · ` : ''}${post.published_at ? h`${stamp(post.first_published_at || post.published_at)} · ` : ''}${updated ? h`<span class="ov-ts-upd">Updated ${updated} · </span>` : ''}<span class="read-time" title="At ${WORDS_PER_MINUTE} words a minute: a guide, not a promise">≈ ${minutes} min read</span>${raw(postCount(post, o))}${badge ? h` <span class="badge">${badge}</span>` : ''}${post.state !== 'published' ? h` <span class="badge">${post.state}</span>` : ''}</p>
${postTimeAssets()}${raw(postViewAssets(post, o))}
${categories.length || tags.length ? h`<p class="chips">${categories.map((c) => h`<a class="chip chip-cat" href="${c.url}">${c.name}</a>`)}${tags.map((t) => h`<a class="chip chip-tag" href="${t.url}" rel="tag">#${t.name}</a>`)}</p>` : ''}
${series ? raw(seriesLine(series)) : ''}
${share ? raw(String(share)) : ''}
${disclosure ? h`<p class="disclosure" role="note">${disclosure.long}</p>` : ''}
${raw(side ? side.fold : toc ? contentsFold(toc) : '')}
${raw(heroHtml || !opening ? '' : (heroArt ? `<figure class="post-hero-art" data-media-id="${esc(heroArt)}"${covers.figureAttrs(rev.fields.cover)}><img src="${esc(urlFor(heroArt))}" alt="" loading="eager" decoding="async"></figure>` : cover.map((a) => figureHtml(a, { urlFor }).replace(/^<figure/, () => '<figure' + covers.figureAttrs(rev.fields.cover))).join('')))}
</header>
<div class="post-body">${raw(body.html)}</div>
${raw(shelf && !side ? shelf : '')}${raw(gallery.length ? `<div class="gallery">${gallery.map((a) => figureHtml(a, { urlFor })).join('')}</div>` : '')}
${citations.length ? h`<section class="sources"><h2>Sources</h2><ol>${citations.map((c) => h`<li>${c.url ? h`<a href="${c.url}" rel="noopener">${c.title || c.url}</a>` : (c.title || c.sourceItemId)}${c.quote && c.quote.text ? h` — “${c.quote.text}”` : ''}${c.retrievedAt ? h` (retrieved ${dateLabel(c.retrievedAt)})` : ''}</li>`)}</ol></section>` : ''}
${series ? raw(seriesFoot(series)) : ''}
<footer class="post-footer">
${tags.length ? h`<p class="tags">${tags.map((t) => h`<a href="${t.url}" rel="tag">#${t.name}</a> `)}</p>` : ''}
${categories.length ? h`<p class="categories">Filed under ${categories.map((c) => h`<a href="${c.url}">${c.name}</a> `)}</p>` : ''}
<p class="meta">Revision ${rev.number}${decisionNote ? h` · ${decisionNote}` : ''} · <a href="${o.jsonUrl}">JSON</a> · <a href="${blogUrl}">More from ${blog.title}</a>${canEdit ? h` · <a href="/write/posts/${post.id}">Edit</a>` : ''}</p>
</footer>
</article>
${raw(comments ? commentsSection(comments, o) : '')}
${raw(relatedPlace(post, rev))}
</div>
</div>`);
}

/**
 * Elsewhere on OpenVibe (plan 10r(c), 12-12): Shared ov-related.js (4.419.0, loaded by the navbar for [data-ov-related]) asks
 * the Search Fabric for the post's title on the other OpenVibe sites. Only on a public post: an unlisted, members-only or
 * private post's title never goes to a search.
 */
function relatedPlace(post, rev) {
    const title = String((rev && rev.title) || (post && post.title) || '').trim();
    if (!title || !post || (post.visibility || 'public') !== 'public') return '';
    return `<section class="bl-related" data-ov-related data-q="${esc(title)}" data-site="openvibe.blog" data-limit="6"></section>`;
}

/**
 * The devblog layout (2026-11-28, the owner: "beautiful and extravagant", like a game studio's devblog): the official
 * blog's posts and any post whose fields say layout: 'devblog' (a bot's or a member's, chosen in the editor or over the
 * API). The title as poster art over the post's picture, then one part per h2 — its heading a tag, its author, its first
 * picture blurred behind a dark panel — and the post's furniture (tags, sharing, sources, comments) below.
 */
function isDevblogPost(o) {
    const look = looks.resolve(o.rev && o.rev.fields);
    if (look) return look.preset === 'devblog';
    const layout = o.rev && o.rev.fields && o.rev.fields.layout;
    if (layout === 'article') return false;
    return layout === 'devblog' || (o.blog && o.blog.kind === 'official');
}
function devblogCategory(o) {
    const c = (o.categories || [])[0];
    if (c) return { name: c.name, url: c.url };
    if (o.series) return { name: 'Devblog', url: o.series.url || null };
    return { name: o.blog && o.blog.kind === 'official' ? 'News' : 'Community' };
}
/**
 * Screenshots to the part they show (2026-11-29). The Patch notes writer attaches each story's shots inline without
 * placing them in the text, and the renderer draws only what the text places, so no reader ever saw them. Each one's
 * alt text names its story, and each part's heading is a story's title: a shot goes to the end of the part it names
 * (and is that part's picture behind); one that names none goes to the first part without a picture.
 */
const plainOf = (s) => String(s || '').toLowerCase().replace(/&amp;/g, '&').replace(/&#39;|&quot;/g, '').replace(/[^a-z0-9&]+/g, ' ').trim();
function placeShots(sections, attachments, urlFor) {
    const placed = new Set();
    for (const s of sections) for (const m of String(s.html).matchAll(/data-media-id="(med_[^"]+)"/g)) placed.add(m[1]);
    const loose = (attachments || []).filter((a) => a && a.role === 'inline' && a.mediaId && !placed.has(a.mediaId) && !(a.broken || a.state === 'broken'));
    const headed = sections.filter((s) => s.heading);
    for (const a of loose) {
        const said = plainOf(`${a.alt || ''} ${a.caption || ''}`);
        const home = headed.find((s) => plainOf(s.heading).length >= 4 && said.includes(plainOf(s.heading))) || headed.find((s) => !s.image && !/full list/i.test(s.heading));
        if (!home) continue;
        home.html = `${home.html}\n${figureHtml(a, { urlFor })}`;
        if (!home.image) home.image = urlFor(a.mediaId);
        placed.add(a.mediaId);
    }
    return sections;
}
// The hero and the body go through the linker in one pass, so a term links once on the page, not once in each.
const TERMS_SPLIT = `<div data-ov-terms-split="${require('crypto').randomUUID()}"></div>`;
function linkHeroBody(terms, rendered, withHero) {
    const hero = withHero && rendered.heroHtml ? rendered.heroHtml : '';
    const out = terms.link(hero ? `${hero}${TERMS_SPLIT}${rendered.html}` : rendered.html);
    const at = hero ? out.html.indexOf(TERMS_SPLIT) : 0;
    if (at < 0) return; // the split was lost: keep the page plain rather than misplace its hero
    if (hero) rendered.heroHtml = out.html.slice(0, at);
    rendered.html = hero ? out.html.slice(at + TERMS_SPLIT.length) : out.html;
    terms.mentions.push(...out.mentions);
}
function devblogPostPage(o, parts) {
    const { blog, blogUrl, post, rev, author, tags, categories, series, citations, disclosure, decisionNote, comments, canEdit, urlFor } = o;
    const { body, heroArt, cover, gallery, share, badge, updated, teaser, look } = parts;
    const sections = placeShots(devblog.splitSections(body.html), o.attachments, urlFor);
    const intro = sections.length && !sections[0].heading ? sections.shift() : null;
    // Use the feed's cover when present, then the hero art or the first body image.
    const firstPicture = (sections.find((s) => s.image) || {}).image || (intro && intro.image) || null;
    const inline = (o.attachments || []).find((a) => a.role === 'inline' && a.mediaId && !a.broken);
    const leadCover = cover.find((a) => a.mediaId);
    const image = leadCover ? urlFor(leadCover.mediaId) : (heroArt ? urlFor(heroArt) : (firstPicture || (inline ? urlFor(inline.mediaId) : null)));
    const fields = rev.fields || {};
    const writer = author ? { name: author.name, url: author.url, avatar: author.avatar || null } : null;
    // The devblog preset takes the look's accent as its hue, and its shelf.
    const art = look && look.accent != null ? { ...(fields.art || {}), hue: look.accent } : fields.art || null;
    const shelf = look && look.shelf !== 'none' ? shelfHtml(shelfFiles(o.attachments || []), urlFor, 'end') : '';
    const card = { title: fields.title, summary: teaser, date: post.first_published_at || post.published_at, category: devblogCategory(o), author: writer, image, ...covers.forCard(fields.cover), site: fields.site || null, art };
    // Keep the date in the devblog hero's metadata row, but use only our timestamp there.
    const meta = '<p class="ovdb-hero-meta">';
    const header = devblog.postHead({ ...card, date: null, image: leadCover ? null : card.image });
    const firstStamp = post.published_at ? stamp(card.date) : '';
    const headerHasDate = Boolean(firstStamp) && header.includes(meta);
    const sectionAuthor = (s) => (Array.isArray(fields.sections) ? (fields.sections.find((x) => x && x.heading === s.heading) || {}).author : null) || writer;
    return String(h`<link rel="stylesheet" href="${asset('css/publishing-blocks.css')}">
<link rel="stylesheet" href="${asset('css/blocks.css')}">${look ? h`<link rel="stylesheet" href="${asset('css/looks.css')}">` : ''}${raw(audioPlayer([intro && intro.html, ...sections.map((s) => s.html)].join('')))}
<article class="post post-devblog${look ? ' look look-devblog' : ''}" data-post-id="${post.id}" data-revision="${rev.number}">
${raw(headerHasDate ? header.replace(meta, () => meta + String(firstStamp) + postCount(post, o)) : header)}
${leadCover ? h`<figure class="devblog-cover" data-media-id="${leadCover.mediaId}"${raw(covers.figureAttrs(fields.cover))}><img src="${image}" alt="${leadCover.alt || ''}" width="1600" height="900" decoding="async"></figure>` : ''}
${intro && intro.html ? raw(`<section class="ovdb ovdb-sec ovdb-intro" style="--ovdb-h:${card.art && card.art.hue != null ? Number(card.art.hue) : devblog.hueFor(card.site || card.title)}"><div class="ovdb-sec-in"><div class="ovdb-sec-panel">${intro.html}</div></div></section>`) : ''}
${raw(sections.map((s) => devblog.section({ heading: s.heading, id: s.id, html: s.html, image: s.image || image, author: sectionAuthor(s) }, card)).join(''))}
<div class="post-devblog-foot">
${badge ? h`<p class="chips"><span class="badge">${badge}</span></p>` : ''}
${raw(ssr.breadcrumbsHtml(o.breadcrumbs))}
<p class="byline">${author ? h`By <a href="${author.url}" rel="author"${markAttr(author)}>${author.name}</a>` : ''}${firstStamp && !headerHasDate ? h`${author ? ' · ' : ''}${firstStamp}` : ''}${updated ? h`<span class="ov-ts-upd">${author || (firstStamp && !headerHasDate) ? ' · ' : ''}Updated ${updated}</span>` : ''}${headerHasDate ? '' : raw(postCount(post, o))}</p>
${postTimeAssets()}${raw(postViewAssets(post, o))}
${categories.length || tags.length ? h`<p class="chips">${categories.map((c) => h`<a class="chip chip-cat" href="${c.url}">${c.name}</a>`)}${tags.map((t) => h`<a class="chip chip-tag" href="${t.url}" rel="tag">#${t.name}</a>`)}</p>` : ''}
${series ? raw(seriesLine(series)) : ''}
${share ? raw(String(share)) : ''}
${disclosure ? h`<p class="disclosure" role="note">${disclosure.long}</p>` : ''}
${raw(gallery.length ? `<div class="gallery">${gallery.map((a) => figureHtml(a, { urlFor })).join('')}</div>` : '')}${raw(shelf)}
${citations.length ? h`<section class="sources"><h2>Sources</h2><ol>${citations.map((c) => h`<li>${c.url ? h`<a href="${c.url}" rel="noopener">${c.title || c.url}</a>` : (c.title || c.sourceItemId)}</li>`)}</ol></section>` : ''}
${series ? raw(seriesFoot(series)) : ''}
<footer class="post-footer">
<p class="meta">Revision ${rev.number}${decisionNote ? h` · ${decisionNote}` : ''} · <a href="${o.jsonUrl}">JSON</a> · <a href="${blogUrl}">More from ${blog.title}</a>${canEdit ? h` · <a href="/write/posts/${post.id}">Edit</a>` : ''}</p>
</footer>
${raw(comments ? commentsSection(comments, o) : '')}
${raw(relatedPlace(post, rev))}
</div>
</article>`);
}

/** A members-only post for a reader without access: title, the author's summary, a join link — never the text. */
function membersTeaser({ teaser, signedIn, loginUrl, unavailable }) {
    const owner = teaser.owner && (teaser.owner.name || teaser.owner.username);
    return String(h`<article class="post teaser" data-post-id="${teaser.id}" data-members-only="1">
<header><h1>${teaser.title || 'Members-only post'}</h1><p class="byline"><span class="badge">Members only</span> · <a href="${teaser.blog.url}">${teaser.blog.title}</a></p></header>
${teaser.summary ? h`<p class="summary">${teaser.summary}</p>` : ''}
<section class="message">
<p>${owner ? h`This post is for members of <span${markAttr(teaser.owner)}>${owner}</span> on OpenVibe.VIP.` : 'This post is for members of this blog.'}${unavailable ? ' Memberships could not be checked just now; try again in a moment.' : ''}</p>
${teaser.join_url ? h`<p><a class="button" href="${teaser.join_url}" rel="noopener">Join on OpenVibe.VIP</a></p>` : ''}
${signedIn ? '' : h`<p>Already a member? <a href="${loginUrl}">Sign in</a>.</p>`}
</section>
</article>`);
}

/**
 * The page a person who is not on the list sees (design 2026-11-06): it never shows the title, the
 * text, the comments or the pictures. OVShare.gate offers "Ask for access" to a signed-in person and
 * "Sign in" to everybody else; the plain fallback is removed by the script.
 */
function sharedGate({ id, signedInAs = null, signInUrl = '/auth/login' }) {
    return String(h`<section class="message">
<h1>A post on OpenVibe.Blog</h1>
<p>This is shared with specific people.</p>
<div id="share-gate" data-ov-share-gate data-kind="post" data-id="${String(id)}" data-signed-in-as="${signedInAs || ''}" data-sign-in-url="${signInUrl}">
<p>This post is shared with specific people on OpenVibe.Blog.</p>
<p><a class="button" href="${signInUrl}">Sign in</a></p>
</div>
<link rel="stylesheet" href="${ovServe.url('ov-share.css')}">
<script src="${ovServe.url('ov-share.js')}" defer></script>
</section>`);
}

/**
 * A page with one thing to say (not found, staff only, a form that expired) is openvibe-shared's kit.gone (12-13, the
 * owner, of a not-found page on a phone: "the button styles are lame, need icons, and the overall layout and design for
 * these kinda pages needs overhaul"): its icon by what happened, the way on given first and the blog's home with their
 * icons, and a report link. The page links kit.css (send's styles).
 */
function message({ heading, text, action, status = null, icon = null }) {
    const code = Number(status) || null;
    const ic = icon || (code === 401 || code === 403 ? 'lock' : code && code >= 500 ? 'alert' : 'link-off');
    const actions = [];
    if (action && action.href) actions.push({ href: action.href, label: action.label, icon: action.icon });
    if (!actions.some((a) => a.href === '/')) actions.push({ href: '/', label: 'The OpenVibe blog', icon: 'home' });
    return kit.gone({ status: code, title: heading, text, icon: ic, actions,
        report: code === 404 ? { href: 'https://openvibe.help/tickets/new?site=openvibe.blog', label: 'Report a broken link' } : null });
}

module.exports = { relatedPlace,
    readMinutes, sectionsOf, renderBody, renderMarkdownWithDetails, blogIndex, collection, postPage, membersTeaser, message, sharedGate, postList, categoryTree, time, dateLabel };
