'use strict';
// The devblog layout (2026-11-28, the owner: updates "beautiful and extravagant", shared across sites and bots): the
// official blog's posts, and any post whose fields say layout: 'devblog', render as openvibe-shared/devblog draws them:
// the title as poster art in the h1, the intro in a panel, one part per h2 (its heading a tag, its id kept for links,
// its first picture behind), then the post's furniture. layout: 'article' keeps the article layout on the official
// blog; a member's post is an article unless it asks. The home opens with the newest post's banner and art cards.
const assert = require('assert');
const pages = require('../server/render/pages');
const home = require('../server/render/home');

const base = {
    blog: { kind: 'official', title: 'The OpenVibe blog', handle: 'openvibe' }, blogUrl: '/@openvibe', author: { name: 'Eve', url: '/@openvibe/authors/eve' },
    tags: [{ name: 'devblog', url: '/tags/devblog' }], categories: [], attachments: [{ mediaId: 'med_01M8J8KRZZEZFYHP1Q4C0JKFFH', role: 'inline', alt: 'The home', caption: 'The home, after', position: 0 }], citations: [], disclosure: { short: 'Written with AI', long: 'Checked by OpenVibe\'s AI editor.' },
    decisionNote: null, comments: null, canEdit: false, urlFor: (id) => `/media/${id}`, breadcrumbs: [], jsonUrl: '/x.json',
    post: { id: 'pst_1', visibility: 'public', state: 'published', published_at: 1764288000000, first_published_at: 1764288000000 },
};
const SHOT = 'med_01M8J8KRZZEZFYHP1Q4C0JKFFH';
const content = `Signing in used to mean signing in again.\n\n## One sign-in, three sites\n\nActor, AI and Network share a sign-in.\n\n[[media:${SHOT}]]\n\n## Home on a desktop\n\nThe feed takes the whole row.\n`;
const rev = (fields) => ({ number: 1, fields: { title: 'One sign-in now opens Actor, AI and Network', summary: 'Sign in once.', ...fields }, content, createdAt: new Date(1764288000000).toISOString() });

{
    const html = pages.postPage({ ...base, rev: rev({}), series: { title: 'Patch notes', url: '/@openvibe/series/patch-notes', position: 3, total: 9, start: 1 } });
    // openvibe-shared 4.383.0: the poster art is decorative (aria-hidden) and the h1 says the title once, in words.
    assert.match(html, /<h1 class="ovdb-head-art"><svg class="ovdb-art-svg"[^>]*aria-hidden="true"[\s\S]*?<span class="ovdb-sr">One sign-in now opens Actor, AI and Network<\/span><\/h1>/, 'the title as poster art in the h1');
    assert.ok(html.includes('<span class="ovdb-sr">One sign-in now opens Actor, AI and Network</span>'), 'and as text for readers and search');
    assert.ok(/class="ovdb ovdb-sec ovdb-intro"[\s\S]*Signing in used to mean signing in again/.test(html), 'the intro in a panel');
    const parts = [...html.matchAll(/<section class="ovdb ovdb-sec( has-bg)?" id="([^"]*)"[\s\S]*?<h2 class="ovdb-sec-tag">([^<]+)<\/h2>/g)].map((m) => [m[2], m[3], Boolean(m[1])]);
    assert.deepStrictEqual(parts, [['one-sign-in-three-sites', 'One sign-in, three sites', true], ['home-on-a-desktop', 'Home on a desktop', true]], 'one part per heading, its id kept, a picture behind each');
    assert.ok(html.includes(`--ovdb-bg:url('/media/${SHOT}')`), 'the screenshot behind the banner and the parts');
    assert.ok(html.includes(">Devblog</a>") || html.includes('>Devblog</span>'), 'a series post reads as Devblog');
    assert.ok(html.includes('Checked by OpenVibe') && html.includes('href="/tags/devblog"') && html.includes('More from The OpenVibe blog'), 'the disclosure, tags and footer stay');
    assert.ok(!html.includes('class="post-wrap'), 'not the article layout');
}
{
    const article = pages.postPage({ ...base, rev: rev({ layout: 'article' }), series: null });
    assert.ok(article.includes('class="post-wrap') && !article.includes('ovdb-head'), 'layout: article keeps the article on the official blog');
    const member = pages.postPage({ ...base, blog: { kind: 'member', title: 'Quinn', handle: 'quinn' }, rev: rev({}), series: null });
    assert.ok(member.includes('class="post-wrap'), 'a member\'s post is an article unless it asks');
    const bot = pages.postPage({ ...base, blog: { kind: 'member', title: 'Quinn', handle: 'quinn' }, rev: rev({ layout: 'devblog', site: 'quinn', art: { style: 'neon', hue: 280 } }), series: null });
    assert.ok(bot.includes('ovdb-head') && bot.includes('data-style="neon"') && bot.includes('--ovdb-h:280'), 'a bot\'s post asks for the devblog layout, its art and its hue');
}
{
    const item = (n, extra = {}) => ({ post: { id: `pst_${n}`, published_at: 1764288000000 - n * 86400000 }, rev: { content: 'x', fields: { title: `Post number ${n}`, summary: `Summary ${n}` } },
        url: `/@openvibe/post-${n}`, author: null, categories: [], art: null, ...extra });
    const body = home.homeBody({ blog: { title: 'The OpenVibe blog', handle: 'openvibe', description: '' }, items: [item(1, { art: { url: '/media/med_9' } }), item(2), item(3)], pager: null, feeds: [], stats: null });
    assert.ok(body.includes('href="/docs/api"') && body.includes('href="/write/keys"'), 'the home says how a bot posts (11-29, Maticus)');
    const banner = body.indexOf('class="bh-banner bh-banner-top"'), pitch = body.indexOf('Write on');
    assert.ok(banner >= 0 && banner < body.indexOf('id="posts"') && body.indexOf('id="posts"') < pitch, 'the newest post opens the page; the pitch follows the posts');
    assert.ok(body.includes("--ovdb-bg:url('/media/med_9')"), 'its picture behind its art');
    assert.match(body, /<a class="ovdb-hero-art" href="\/@openvibe\/post-1" aria-label="Post number 1"><svg class="ovdb-art-svg"[^>]*aria-hidden="true"/, 'the hero link is named once and its decorative title art hidden');
    assert.strictEqual((body.match(/<li class="ovdb-card"/g) || []).length, 2, 'the rest as art cards');
    assert.ok(!body.includes('bh-feature'), 'no second banner under the tabs');
}
{
    // The shell links the kit's styles on every page (the home's banner and cards, a post's parts).
    const layout = require('../server/render/layout');
    const seo = require('openvibe-publishing/seo');
    const decision = seo.evaluate({ state: 'published', visibility: 'public', canonicalUrl: 'https://openvibe.blog/', wordCount: 0, noindex: false }, { policy: { minWords: 0 }, now: Date.now() });
    const page = layout.renderPage({ config: { baseUrl: 'https://openvibe.blog' }, path: '/', decision, title: 'OpenVibe.Blog', body: '<p>x</p>' });
    assert.match(page, /<link rel="stylesheet" href="\/shared\/devblog\.css[^"]*"/, 'devblog.css on every page');
}
{
    // A story's screenshot, attached unplaced (the Patch notes writer), moves to the part its alt text names.
    const shot = 'med_01M8J8KRZZEZFYHP1Q4C0JKFFJ';
    const body = 'Intro.\n\n## One sign-in, three sites\n\nShared now.\n\n## Home on a desktop\n\nThe whole row.\n\n## The full list\n\nCommits.\n';
    const html = pages.postPage({ ...base, attachments: [{ mediaId: shot, role: 'inline', alt: 'Home on a desktop: the home after the release', caption: 'After', position: 0 }],
        rev: { number: 1, fields: { title: 'Three rounds' }, content: body, createdAt: new Date(1764288000000).toISOString() }, series: null });
    const part = (id) => html.slice(html.indexOf(`id="${id}"`), html.indexOf('</section>', html.indexOf(`id="${id}"`)));
    assert.ok(part('home-on-a-desktop').includes(`data-media-id="${shot}"`), 'the shot sits in the part it shows');
    assert.ok(!part('the-full-list').includes(`data-media-id="${shot}"`), 'not at the end');
    assert.ok(part('home-on-a-desktop').includes(`--ovdb-bg:url('/media/${shot}')`), 'and is that part\'s picture behind');
}
console.log('devblog-layout: poster art, an intro panel, parts per h2 with their pictures, a banner atop the home, art cards');
