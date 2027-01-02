'use strict';

/**
 * Page shell. Every page is server-rendered through openvibe-publishing/layout (openvibe-shared/shell
 * page()) and is complete without JavaScript:
 *   - <head>: title, description, canonical and robots from the indexability gate's decision
 *     (there is no default that makes a page indexable), Open Graph/Twitter, JSON-LD, article
 *     times, prev/next, feed links, the shared app icon and critical canvas, the site stylesheet
 *     and the boost marker
 *   - the OpenVibe Frame: theme-loader, web runtime, navbar and footer from the Network
 *     (progressive), a <noscript> navigation bar and the server-rendered shared footer
 *   - a blog's theme preset applied to its content surface only (openvibe-shared tokens)
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const layout = require('openvibe-publishing/layout');
const { escapeHtml: esc } = require('openvibe-publishing/ssr');
const sharedSeo = require('openvibe-shared/seo');
const views = require('./views');

const NETWORK_URL = 'https://openvibe.network';
const SITE_NAME = 'OpenVibe.Blog';
// One site summary, shared by /llms.txt, /llms-full.txt and the home page's ai-summary.
const SITE_SUMMARY = 'The OpenVibe Blog: official announcements and release notes, plus a blog for every member — posts with feeds each blog switches on, sitemaps and JSON twins.';
const PUBLIC_DIR = path.join(__dirname, '..', '..', 'public');
const PUBLISHING_FILES = {
    'css/publishing-blocks.css': require.resolve('openvibe-publishing/blocks.css'),
    'js/publishing-audio.js': require.resolve('openvibe-publishing/blocks-audio.js'),
    'js/publishing-code.js': require.resolve('openvibe-publishing/blocks-code.js'),
};

const hashes = new Map();
function assetVersion(rel) {
    if (hashes.has(rel)) return hashes.get(rel);
    let v = 'dev';
    try { v = crypto.createHash('sha256').update(fs.readFileSync(PUBLISHING_FILES[rel] || path.join(PUBLIC_DIR, rel))).digest('hex').slice(0, 10); } catch { /* missing asset */ }
    hashes.set(rel, v);
    return v;
}
const asset = (rel) => `/${rel}?v=${assetVersion(rel)}`;
/** The audio block's player, for a page whose text has a recording; without it the browser's own player shows. */
const audioPlayer = (html) => (String(html || '').includes('data-ov-audio') ? `<script src="${asset('js/publishing-audio.js')}" defer></script>` : '')
    // A terminal that plays itself (openvibe-publishing/blocks-code.js), only where a post has one.
    + (String(html || '').includes('data-ov-code-block') ? `<script src="${asset('js/publishing-code.js')}" defer></script>` : '');

// The deployed release (app.js sets it from openvibe-shared/release): openvibe-shared/boost swaps a page in place only
// between pages of the same release, and does a normal load across a deploy.
let RELEASE = 'dev';
function setRelease(id) { if (id) RELEASE = String(id); }

/** Inline CSS custom properties for a theme preset (values come from openvibe-shared, escaped anyway). */
function themeStyle(vars) {
    return Object.entries(vars || {})
        .filter(([k, v]) => /^--[a-z0-9-]+$/.test(k) && /^[#(),.%\w\s-]+$/.test(String(v)))
        .map(([k, v]) => `${k}:${v}`).join(';');
}

/**
 * o: title, description, decision (required), canonical, type ('website'|'article'), image,
 *    jsonLd [], feeds [{ type, href, title }], body (HTML), viewer, config, csrf,
 *    theme { slug, vars }, published, modified, author, prev, next, bodyClass, styles [openvibe-shared stylesheet names],
 *    train (given and not true: a person on this page said no to AI training, so robots gets noai, noimageai),
 *    viewOpen { post, author } (a reader's page of one post: <main data-ov-view-open>, render/views.js; only a
 *    published public post gets it)
 */
function renderPage(o) {
    if (!o.decision) throw new TypeError('renderPage needs the gate decision');
    const viewer = o.viewer || { kind: 'anonymous' };
    const signedIn = viewer.kind === 'user';
    // The path only: o.path can be the whole requested URL, and a sign-in link that echoed its query would put
    // a page's words into every page of the site, including the 401 a signed-out visitor sees (SEO-7 review).
    const loginNext = encodeURIComponent(String(o.path || '/').split('?')[0] || '/');
    const nav = {
        service: 'blog',
        apiBase: NETWORK_URL,
        links: [
            { label: 'Blog', href: '/' },
            { label: 'AI desks', href: '/desks' },
            { label: signedIn ? 'Write' : 'Sign in to write', href: signedIn ? '/write' : `/auth/login?next=${encodeURIComponent('/write')}`, icon: 'pencil' },
        ],
        // The phone's bottom bar (12-09, UI note #382: Blog was one of four sites without it, so a phone reached its
        // places only through the menu).
        appBar: [
            { label: 'Blog', href: '/', icon: 'book' },
            { label: 'AI desks', href: '/desks', icon: 'robot' },
            { label: signedIn ? 'Write' : 'Sign in to write', href: signedIn ? '/write' : `/auth/login?next=${encodeURIComponent('/write')}`, icon: 'pencil' },
        ],
        history: { type: 'page', title: o.title || SITE_NAME },
        silentLogin: `${o.config.baseUrl}/auth/login?silent=1&next={url}`,
        sessionUrl: '/auth/me',
        loginUrl: '/auth/login?next={path}',           // filled from the current page (boost moves between pages)
        logoutUrl: '/auth/logout?next={path}',   // Sign out in the shared navbar ends this site's session too
        notificationsRealtime: true,             // the bell hears new notifications over OpenVibe.Events (Shared 1.22.0)
    };
    const footer = {
        service: 'blog', variant: 'auto', path: o.path, mount: '#ov-footer', brandName: SITE_NAME, updates: '/updates',
        links: [{ heading: 'OpenVibe.Blog', items: [
            { name: 'Blog API (OpenAPI)', url: '/openapi.json' },
            { name: 'Developer guide & llms.txt', url: '/llms.txt' },
            { name: 'Full text for machines', url: '/llms-full.txt' },
        ] }],
    };   // full on the front page only (Shared 4.19)
    const vars = o.theme ? themeStyle(o.theme.vars) : '';
    const theme = o.theme ? `${vars ? ` style="${esc(vars)}"` : ''} data-blog-theme="${esc(o.theme.slug)}"` : '';
    // A page that shows one public post says so on its <main> (the owner's rule, 12-25; openvibe-shared 4.532.0): Shared
    // opens it once, also when Boost swaps the next post in without a load (it copies <main>'s attributes), and stops it
    // when the page is left. Blog has no script of its own that calls OpenVibeViews.open.
    const open = o.viewOpen ? views.openAttrs(o.viewOpen.post, o.viewOpen.author) : '';
    const style = theme + open;
    const account = signedIn
        ? `<a href="/write">Write</a> · <a href="/auth/logout?next=${loginNext}">Sign out</a>`
        : `<a href="/auth/login?next=${loginNext}">Sign in with OpenVibe</a>`;
    const html = layout.renderDocument({
        site: 'blog',
        siteName: SITE_NAME,
        lang: o.lang,
        // fullTitle: a page whose title already names the site (the home); everything else is "<page> · OpenVibe.Blog".
        title: o.fullTitle || (o.title ? `${o.title} · ${SITE_NAME}` : 'OpenVibe Blog: Announcements, Release Notes & Member Blogs'),
        description: o.description || SITE_SUMMARY,
        canonical: o.canonical,
        // openvibe-publishing/layout writes the decision's robots; shell.page's `train` is the same words (seo.noAi).
        decision: sharedSeo.mayTrain(o) ? o.decision : { ...o.decision, robots: sharedSeo.noAi(o.decision.robots) },
        summary: o.summary,
        facts: o.facts,
        updated: o.updated,
        url: o.url,
        type: o.type || 'website',
        image: o.image,
        imageAlt: o.imageAlt,
        author: o.author,
        jsonLd: o.jsonLd,
        feeds: o.feeds,
        published: o.published,
        modified: o.modified,
        prev: o.prev,
        next: o.next,
        navbar: nav,
        footer,
        navLinks: [{ label: 'Blog', href: '/' }, { label: 'AI desks', href: '/desks' }, { label: signedIn ? 'Write' : 'Sign in to write', href: signedIn ? '/write' : `/auth/login?next=${encodeURIComponent('/write')}` }],
        home: '/',
        css: asset('css/blog.css'),
        // The devblog look (openvibe-shared/devblog.css) on every page: the home's banner and cards, a post's parts.
        styles: ['devblog.css', ...(o.styles || []).filter((s) => s !== 'devblog.css')],
        release: RELEASE,
        account,
        body: o.body,
        mainClass: 'page blog-surface',
        bodyClass: o.bodyClass,
        // The discovery tags of the page's Markdown twin (public.js's send adds them; renderDocument has no
        // agentLayer switch).
        // The rules that show the picked item of a pick list are written for the page, because there is one per item.
        head: [o.head, ...(o.imageWidth && o.imageHeight ? [`<meta property="og:image:width" content="${esc(o.imageWidth)}">`, `<meta property="og:image:height" content="${esc(o.imageHeight)}">`] : []), ...(o.inlineStyles || []).map((css) => `<style>${css}</style>`)].filter(Boolean).join('\n'),
    });
    // A blog's theme preset applies to its content surface only: the custom properties and the preset's
    // slug stay on <main>, with the post's open (the layout writes that tag before any page body, so the first match is it).
    return style ? html.replace('<main id="main" class="page blog-surface">', () => `<main id="main" class="page blog-surface"${style}>`) : html;
}

module.exports = { renderPage, asset, assetVersion, audioPlayer, PUBLISHING_FILES, themeStyle, setRelease, SITE_NAME, SITE_SUMMARY, NETWORK_URL };
