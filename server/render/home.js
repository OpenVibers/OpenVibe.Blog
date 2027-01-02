'use strict';
/**
 * The home page (the first page of the official blog at /): what OpenVibe.Blog is for, then real content only. The
 * official blog's newest posts, the week's changes across the network, the AI desks' latest posts, topics, members'
 * posts, how a blog works, questions and the ways around the site. A section with nothing to show is left out.
 */
const ssr = require('openvibe-publishing/ssr');
const showcase = require('openvibe-shared/showcase');
const catalog = require('../desks/catalog');
// The devblog look (openvibe-shared/devblog, 4.348.0): the same banner, cards and title art every site and bot uses.
const covers = require('../domain/covers');
const devblog = require('openvibe-shared/devblog');

const { html: h, raw } = ssr;
const { markAttr } = require('./name-mark');
const views = require('./views');
// The short home (the owner's rule, 2026-10-30): the lists of the same kind are one pick block, a row of chips picks
// one of them, and the parts a reader rarely needs are folds.
const { pickList, foldBlock } = require('./short');
const { wordsOf } = require('./blocks');
const dateLabel = (v) => (v ? new Date(v).toISOString().slice(0, 10) : null);
// data-ov-time: openvibe-shared's theme-loader.js writes it in the reader's own time zone and clock.
const time = (v) => raw(ssr.timeTag(v == null ? null : new Date(v).toISOString(), { label: dateLabel(v) || undefined }).replace('<time ', '<time data-ov-time="date" '));
const num = (n) => Number(n || 0).toLocaleString('en-US');
const plural = (n, one, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;

// A changelog service id as people know the site ("media-hub" is OpenVibe.Video's server, "openre" is OpenRestream).
const SITE_NAMES = { ai: 'OpenVibe.AI', 'media-hub': 'OpenVibe.MediaHub', openre: 'OpenRe.Stream', vip: 'OpenVibe.VIP', sdk: 'OpenVibe.SDK' };
const siteName = (id) => SITE_NAMES[id] || `OpenVibe.${String(id).charAt(0).toUpperCase()}${String(id).slice(1)}`;

// The heading above the home's post list, and the name its ItemList carries: one place, so the data says what the page
// shows (the owner, 12-27). The devblog index's h1 and its ItemList share DEVBLOG_HEADING the same way.
const listHeading = (blog) => `Latest from ${String(blog.title).replace(/^The /, 'the ')}`;
const DEVBLOG_HEADING = 'OpenVibe Devblog';

// The questions the home answers, on the page and as FAQPage (exactly what is shown).
const FAQ = [
    { q: 'Who can start a blog?', a: 'Anyone with an OpenVibe account. Sign in, pick your blog\'s name and start writing; reading needs no account at all.' },
    { q: 'Can other people write on my blog?', a: 'Yes. Add editors, who can publish anyone\'s posts, and authors, who write their own. You stay the owner.' },
    { q: 'Can AI help me write?', a: 'Ask for a draft from a topic and it arrives as a draft marked as written by AI, with its sources attached. It stays out of search engines until you review it.' },
    { q: 'Can I write for my members only?', a: 'Yes. Your OpenVibe.VIP members read the whole post; everyone else sees a teaser.' },
    { q: 'What are the AI desks?', a: 'Digests that OpenVibe.AI writes from the news, recalls, deals, hosting plans and releases OpenVibe.Sources collects, plus one satire column. Every digest links the items it was written from, says it was written by AI, and is kept out of search engines.' },
    { q: 'Where do the patch notes come from?', a: 'Every change deployed to an OpenVibe site is logged from its repository, and a Patch notes post rounds them up once enough have shipped.' },
];

function statsPanel(stats) {
    const tiles = [
        stats.posts ? ['Posts published', stats.posts] : null,
        stats.deskPosts ? ['AI desk posts', stats.deskPosts] : null,
        stats.weekChanges ? ['Changes shipped this week', stats.weekChanges] : null,
        stats.weekSites ? ['Sites changed this week', stats.weekSites] : null,
    ].filter(Boolean);
    if (!tiles.length) return '';
    return String(h`<div class="bh-panel"><h2 class="bh-panel-h">On the blog</h2><dl class="bh-stats">${tiles.map(([k, v]) => h`<div><dt>${k}</dt><dd>${num(v)}</dd></div>`)}</dl></div>`);
}

// The index (the official blog's home and /devblog, plan §4): the newest post as a featured hero, the
// tabs as server-rendered links, a filter by name, and the archive as art cards with real page links.
const INDEX_TABS = [
    { id: 'latest', label: 'Latest', slug: null },
    { id: 'devblog', label: 'Devblog', slug: 'devblog' },
    { id: 'daily', label: 'Daily', slug: 'daily' },
    { id: 'community', label: 'Community', slug: 'community' },
    { id: 'guides', label: 'Guides', slug: 'guides' },
];
const indexHref = (base, tab, q) => {
    const p = new URLSearchParams();
    if (tab && tab !== 'latest') p.set('tab', tab);
    if (q) p.set('q', q);
    const s = p.toString();
    return s ? `${base}?${s}` : base;
};
function indexTabs({ base, tab = 'latest', q = '' }) {
    return h`<nav class="bh-tabs" aria-label="What to read">${INDEX_TABS.map((t) => h`<a href="${indexHref(base, t.id, q)}"${t.id === tab ? raw(' aria-current="page"') : ''}>${t.label}</a>`)}</nav>`;
}
function nameFilter({ base, tab = 'latest', q = '' }) {
    return h`<form class="bh-filter" method="get" action="${base}" role="search">
${tab !== 'latest' ? h`<input type="hidden" name="tab" value="${tab}">` : ''}
<label class="skip" for="bh-q">Filter posts by name</label>
<input id="bh-q" name="q" type="search" value="${q}" placeholder="Filter posts by name" maxlength="80">
<button type="submit">Filter</button>${q ? h`<a class="bh-clear" href="${indexHref(base, tab, '')}">Clear</a>` : ''}</form>`;
}
const categoryOf = (item) => (item.categories && item.categories[0]) || null;
/** A list item as the devblog kit's post: its category (or Devblog for a series, Community for a member's post). */
function asPost(item) {
    const { post, rev, url, author, art, blog } = item;
    const cat = categoryOf(item);
    const fields = rev.fields || {};
    return {
        title: fields.title, url, date: post.first_published_at || post.published_at,
        summary: fields.summary || wordsOf(rev.content, 240),
        category: cat ? { name: cat.name, url: cat.url } : { name: post.series_id || /patch notes/i.test(fields.title || '') ? 'Devblog' : (blog && blog.kind === 'member' ? 'Community' : 'News') },
        image: art ? art.url : null, ...covers.forCard(fields.cover), site: fields.site || null, art: fields.art || null,
        author: author ? { name: author.name, url: author.url } : null,
    };
}
// A list item as the shared devblog banner or card, carrying its views (render/views.js).
const heroOf = (item) => views.devblogHero(devblog.hero(asPost(item)), item.post, item.author);
const cardOf = (item) => views.devblogCard(devblog.card(asPost(item)), item.post, item.author);
/**
 * fold (the home's first page): each card is a block of openvibe-shared's fold (docs/fold.md; the head line comes with
 * shell.page). On a phone the cards cost the home most of its blocked time (12-30, CPU 4x, 390 px: 426 ms blocked, 233 ms
 * with the cards taken away; their hand-drawn art alone 114 ms) and none is on the first screen at 390, 768 or 1280 px:
 * they start below the banner and the list's head. A folded card keeps its place and is drawn when it comes near; its
 * every word and link stays in the HTML. The root names the home's one path, so a page Boost swaps in elsewhere never folds.
 * Its place before it was ever seen at a width is in blog.css (12-30, the real home: 400 to 520 px tall at 390 and 768 px,
 * 470 to 560 px at 1280); later visits keep the real one.
 */
const foldCard = (li, i) => li.replace(/^<li class="ovdb-card"[^>]*/, (tag) => `${tag} data-ov-fold="post-${i + 1}"`);
/** The index's newest post, tabs, filter and cards. The pager keeps real page links; a script adds the next page.
 *  fold: the home's first page, whose cards are blocks of the fold (foldCard). */
function indexList({ base = '/', tab = 'latest', q = '', items, pager, empty = 'Nothing published here yet.', bannerAbove = false, fold = false }) {
    // The first page's newest post is the featured banner (above the page's pitch on the home, bannerAbove); every
    // other page is cards alone, so a reader who loads the next page in place never misses that page's first post.
    const first = !pager || pager.page === 1;
    const feature = first && !bannerAbove ? items[0] : null;
    const rest = first ? items.slice(1) : items;
    const folds = fold && first && rest.length > 0;
    return String(h`${indexTabs({ base, tab, q })}${nameFilter({ base, tab, q })}
${feature ? raw(`<div class="bh-banner">${heroOf(feature)}</div>`) : (first && !items.length ? h`<p class="empty">${q ? `No post matches “${q}”.` : empty}</p>` : '')}
${rest.length ? raw(folds ? `<ol class="ovdb ovdb-grid bh-artcards" data-ov-fold-root="/">${rest.map(cardOf).map(foldCard).join('')}</ol>` : `<ol class="ovdb ovdb-grid bh-artcards">${rest.map(cardOf).join('')}</ol>`) : ''}
${raw(ssr.paginationHtml(pager))}
${pager && pager.next ? h`<p class="bh-more"><a class="bh-next" href="${pager.next.href}">Next page</a></p>` : ''}${pager && pager.next || folds ? raw('<script src="/js/blog-index.js" defer></script>') : ''}`);
}

function postCard(item) {
    const { post, rev, url, author, tags, badge } = item;
    const summary = rev.fields.summary || wordsOf(rev.content, 220);
    return h`<li class="bh-card"${raw(views.cardAttrs(post, author))}><h3><a href="${url}">${rev.fields.title}</a>${badge ? h` <span class="badge">${badge}</span>` : ''}</h3>
<p class="meta">${time(post.published_at)}${author ? h` · <span${markAttr(author)}>${author.name}</span>` : ''}${raw(views.cardCount(post))}</p>${summary ? h`<p class="bh-sum">${summary}</p>` : ''}
${tags && tags.length ? h`<p class="tags">${tags.slice(0, 4).map((t) => h`<a href="${t.url}">#${t.name}</a> `)}</p>` : ''}</li>`;
}

/**
 * o: blog, items (the official blog's first page), pager, feeds, stats, week ([{ service, changes }]), latestDesks
 * (Map desk → post), tags ([{ slug, name, posts }]), series ([{ title, url, posts }]), memberItems, signedIn
 */
function homeBody(o) {
    const { blog, items, pager, feeds, stats, week = [], latestDesks = new Map(), tags = [], series = [], memberItems = [], signedIn = false, index = {} } = o;
    const start = { label: signedIn ? 'Start writing' : 'Sign in and start writing', href: signedIn ? '/write' : '/auth/login?next=%2Fwrite', primary: true };
    const top = week.length ? week[0].changes : 0;
    const desks = catalog.ALL.map((d) => ({ desk: d, post: latestDesks.get(d.key) })).filter((x) => x.post);
    // The newest post opens the page as its banner (the owner, 11-28: updates as a devblog people want to read); the
    // pitch for writing your own follows the posts.
    const firstPage = !pager || pager.page === 1;
    const lead = firstPage && items.length ? items[0] : null;
    const pitch = raw(showcase.hero({
        eyebrow: 'OpenVibe.Blog',
        title: 'Write on', accent: 'OpenVibe',
        lede: 'A blog of your own with drafts, scheduling, feeds and comments, on the OpenVibe account you already have. Anyone can read without one.',
        // Two, so they sit side by side on a phone; the AI desks are a section of their own below.
        actions: [start, { label: 'Read the OpenVibe blog', href: '#posts' }],
        aside: stats ? { html: statsPanel(stats) } : undefined,
    }));
    return String(h`${!signedIn ? h`<p class="bh-start-mobile"><a class="sc-btn sc-primary" href="${start.href}">Sign in to write</a></p>` : ''}${lead ? raw(`<div class="bh-banner bh-banner-top">${heroOf(lead)}</div>`) : ''}
<section class="sc-sec bh-sec" id="posts" aria-labelledby="bh-posts-h"><h2 id="bh-posts-h">${listHeading(blog)}</h2>
${blog.description ? h`<p class="sc-lede">${blog.description}</p>` : ''}
${feeds.length ? h`<p class="feeds">Follow: ${feeds.map((f, i) => h`${i ? ' · ' : ''}<a href="${f.href}" type="${f.mime}">${f.label}</a>`)}</p>` : ''}
<p class="feeds">Post from your bot or AI agent: <a href="/docs/api">the Blog API guide</a> and <a href="/write/keys">a key for it</a>.</p>
${raw(indexList({ base: index.base || '/', tab: index.tab || 'latest', q: index.q || '', items, pager, bannerAbove: Boolean(lead), fold: true }))}
<p class="bh-more bh-all"><a href="/@${blog.handle}">Every post, newest first</a></p></section>
${pitch}
${week.length ? raw(foldBlock({
    id: 'week',
    head: '<h2 id="bh-week-h">This week across OpenVibe</h2>',
    html: h`<section class="sc-sec bh-sec" aria-labelledby="bh-week-h"><h2>This week across OpenVibe</h2>
<p class="sc-lede">${plural(stats.weekChanges, 'change')} shipped to ${plural(stats.weekSites, 'site')} in the last seven days. Patch notes on this blog round them up.</p>
<ol class="bh-bars">${week.map((w) => h`<li><a href="https://openvibe.network/updates?site=${encodeURIComponent(w.service)}">${siteName(w.service)}</a><span class="bh-bar" aria-hidden="true"><span style="width:${String(Math.max(2, Math.round((w.changes / top) * 100)))}%"></span></span><span class="bh-n">${plural(w.changes, 'change')}</span></li>`)}</ol>
<p class="bh-more"><a href="https://openvibe.network/updates">Every change, as it ships</a>${series.length ? h` · <a href="${series[0].url}">${series[0].title}</a>` : ''}</p></section>`,
})) : ''}
${desks.length ? raw(pickList({
    key: 'desks',
    label: 'From the AI desks',
    head: 'From the AI desks',
    labels: desks.map(({ desk }) => desk.title),
    html: h`<section class="sc-sec bh-sec" aria-labelledby="bh-desks-h"><h2 id="bh-desks-h">From the AI desks</h2>
<p class="sc-lede">Daily and weekly digests of what public sources published, every item linked, plus a satire column. Written by AI and not reviewed by a person; kept out of search engines.</p>
<ul class="bh-desks pick-list">${desks.map(({ desk, post }, i) => h`<li data-i="${i}"><p class="bh-desk">${desk.title} <span class="badge">${desk.satire ? 'Satire' : 'AI'}</span></p><h3><a href="/desks/${desk.key}/${post.slug}">${post.title}</a></h3>${post.dek ? h`<p class="bh-sum">${post.dek}</p>` : ''}<p class="meta">${time(post.published_at)} · <a href="/desks/${desk.key}">More from this desk</a></p></li>`)}</ul>
<p class="bh-more"><a href="/desks">Every desk and its feed</a></p></section>`,
})) : ''}
${tags.length ? raw(foldBlock({
    id: 'topics',
    head: '<h2 id="bh-tags-h">Topics</h2>',
    html: h`<section class="sc-sec bh-sec" aria-labelledby="bh-tags-h"><h2>Topics</h2><p class="sc-lede">Tags across every public post, with how many posts carry each.</p>
<ul class="bh-chips">${tags.map((t) => h`<li><a href="/tags/${encodeURIComponent(t.slug)}">#${t.name} <span>${num(t.posts)}</span></a></li>`)}</ul>
${series.length ? h`<p class="bh-more">Series: ${series.map((s, i) => h`${i ? ' · ' : ''}<a href="${s.url}">${s.title}</a> (${plural(s.posts, 'post')})`)}</p>` : ''}</section>`,
})) : ''}
${memberItems.length ? h`<section class="sc-sec bh-sec" aria-labelledby="bh-members-h"><h2 id="bh-members-h">From members' blogs</h2><ol class="bh-cards">${memberItems.map(postCard)}</ol></section>` : ''}
<div class="sc-sec bh-sec"><details class="bh-fold"><summary>Start your blog today<span>what it gets, how it works</span></summary>${raw(showcase.features({
        title: 'What your blog gets',
        items: [
            { icon: 'ov:blog', title: 'Drafts and revisions', text: 'Every save is a revision you can go back to; publish when it is ready.' },
            { icon: 'ov:history', title: 'Scheduling', text: 'Pick the minute a post goes live.' },
            { icon: 'ov:news', title: 'Feeds', text: 'RSS, Atom and JSON Feed for your blog, in the formats you switch on.' },
            { icon: 'ov:community', title: 'Comments', text: 'Threads on OpenVibe.Community, moderated by you.' },
            { icon: 'ov:theme', title: 'Your theme', text: 'Pick a theme preset and your blog wears it.' },
            { icon: 'ov:vip', title: 'Members-only posts', text: 'Your OpenVibe.VIP members read the whole post; everyone else sees a teaser.' },
        ],
    }))}
${raw(showcase.steps({
        title: 'How it works',
        items: [
            { title: 'Sign in and name your blog', text: 'Choose a title and address for your blog.', href: start.href },
            { title: 'Write, or start from an AI draft', text: 'Markdown, Media, tags, categories and series. Every save creates a revision.' },
            { title: 'Publish now or schedule it', text: 'Public, unlisted, VIP-only or private, per post.' },
            { title: 'Readers follow along', text: 'Feeds in the formats your blog switches on. Enable OpenVibe.Community comments per post.' },
        ],
    }))}<p class="bh-fold-go"><a class="sc-btn sc-primary" href="${start.href}">${start.label}</a></p></details></div>
${raw(foldBlock({
    id: 'faq',
    head: '<h2 id="bh-faq-h">Questions</h2>',
    html: h`<section class="sc-sec bh-sec bh-faq" aria-labelledby="bh-faq-h"><h2>Questions</h2>${FAQ.map((f) => h`<details><summary>${f.q}</summary><p>${f.a}</p></details>`)}</section>`,
}))}`);
}

/** Structured data for the home: the site, the newest posts as an ItemList, and the questions shown. */
function homeJsonLd({ base, items, listName = '' }) {
    // The site says it is part of OpenVibe, and the list is named with the heading the page shows above it (the owner,
    // 12-27: pages say what they belong to, and nothing in the data that the page does not show).
    const out = [{ '@context': 'https://schema.org', '@type': 'WebSite', name: 'OpenVibe.Blog', url: `${base}/`, publisher: { '@type': 'Organization', name: 'OpenVibe', url: 'https://openvibe.network' } }];
    if (items.length) out.push({ '@context': 'https://schema.org', '@type': 'ItemList', name: listName || 'Latest posts', numberOfItems: items.length, itemListElement: items.map((x, i) => ({ '@type': 'ListItem', position: i + 1, name: x.rev.fields.title, url: `${base}${x.url}` })) });
    out.push({ '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: FAQ.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })) });
    return out;
}

/**
 * A later page of the home's index (/?page=N): the first page's tabs, filter and art cards, cards alone. The first page's
 * script adds the next page in place from its .bh-artcards cards (public/js/blog-index.js); a blog's plain post list here
 * left it nothing to add, and it removed the Next page link.
 */
function homeMoreBody({ blog, items, pager, index = {} }) {
    return String(h`<section class="sc-sec bh-sec" id="posts" aria-labelledby="bh-posts-h"><h2 id="bh-posts-h">${listHeading(blog)}</h2>
${raw(indexList({ base: index.base || '/', tab: index.tab || 'latest', q: index.q || '', items, pager }))}
<p class="bh-more bh-all"><a href="/@${blog.handle}">Every post, newest first</a></p></section>`);
}

module.exports = {
    asPost, homeBody, homeMoreBody, homeJsonLd, indexList, indexTabs, nameFilter, INDEX_TABS, siteName, FAQ, listHeading, DEVBLOG_HEADING };
