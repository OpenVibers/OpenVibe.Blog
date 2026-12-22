'use strict';
// A post's parts follow the reader's theme (plan 133, UI note #2628): under Bright the prose panel stayed a near-black
// slab at 390 and 1280 px, because openvibe-shared/devblog.css paints it dark whatever the theme. A light theme now
// gives the floor, the panel, its words, links and quotes the theme's tokens; a dark theme keeps the dark panel.
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const h = require('openvibe-shared/browser-harness');
const { BUILTIN_THEMES, deriveTokens } = require('openvibe-shared/builtin-themes');
const pages = require('../server/render/pages');
if (process.env.OV_SKIP_BROWSER === '1' || !h.findChrome()) { console.log('devblog-light-panels-chrome: skipped (no Chrome; set CHROME_BIN)'); process.exit(0); }

const content = 'Signing in used to mean signing in again.\n\n## One sign-in, three sites\n\nActor, AI and Network share a sign-in. [Read the guide](https://openvibe.network/help).\n\n'
    + '### What changed\n\nOne cookie, three sites.\n\n> **From the report, part 9**\n>\n> The second sign-in is gone.\n\n## Home on a desktop\n\nThe feed takes the whole row. Use `ov login` once.\n';
const post = pages.postPage({
    blog: { kind: 'official', title: 'The OpenVibe blog', handle: 'openvibe' }, blogUrl: '/@openvibe', author: { name: 'Eve', url: '/@openvibe/authors/eve' },
    tags: [], categories: [], attachments: [], citations: [], disclosure: null, decisionNote: null, comments: null, canEdit: false,
    urlFor: (id) => `/media/${id}`, breadcrumbs: [], jsonUrl: '/x.json', series: null,
    post: { id: 'pst_1', visibility: 'public', state: 'published', published_at: 1764288000000, first_published_at: 1764288000000 },
    rev: { number: 1, fields: { title: 'One sign-in now opens Actor, AI and Network', summary: 'Sign in once.' }, content, createdAt: new Date(1764288000000).toISOString() },
});
const files = {
    '/css/blog.css': path.join(__dirname, '..', 'public', 'css', 'blog.css'),
    '/css/blocks.css': path.join(__dirname, '..', 'public', 'css', 'blocks.css'),
    '/css/publishing-blocks.css': require.resolve('openvibe-publishing/blocks.css'),
    '/shared/devblog.css': require.resolve('openvibe-shared/devblog.css'),
};
const doc = (slug) => {
    const t = BUILTIN_THEMES.find((x) => x.slug === slug);
    const vars = Object.entries(deriveTokens(t.variables, t.mode)).map(([k, v]) => `${k}:${v}`).join(';');
    return `<!doctype html><html data-theme="${slug}" data-theme-mode="${t.mode}" style="${vars}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/shared/devblog.css"><link rel="stylesheet" href="/css/blog.css"></head><body><main class="page">${post}</main></body></html>`;
};

// Colours as the browser reports them: rgb()/rgba() or color(srgb …) for color-mix().
const PROBE = `JSON.stringify((() => {
    const rgb = (s) => { let m = s.match(/^rgba?\\(([^)]+)\\)/); if (m) { const p = m[1].split(/[ ,\\/]+/).filter(Boolean).map(Number); return [p[0], p[1], p[2], p[3] == null ? 1 : p[3]]; }
        m = s.match(/^color\\(srgb ([^)]+)\\)/); if (m) { const p = m[1].split(/[ \\/]+/).filter(Boolean).map(Number); return [p[0] * 255, p[1] * 255, p[2] * 255, p[3] == null ? 1 : p[3]]; } return null; };
    const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
    const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
    const cs = (el, p) => getComputedStyle(el)[p];
    const panels = [...document.querySelectorAll('.ovdb-sec-panel')];
    const out = panels.map((el) => {
        const bg = rgb(cs(el, 'backgroundColor')); const r = el.getBoundingClientRect();
        const pair = (sel, prop = 'color') => { const t = el.querySelector(sel); return t ? ratio(rgb(cs(t, prop)), bg) : null; };
        return { bg, bgLum: lum(bg), text: ratio(rgb(cs(el, 'color')), bg), link: pair('a'), h3: pair('h3'), quote: pair('blockquote p:last-child'),
            label: el.querySelector('blockquote strong') ? ratio(rgb(cs(el.querySelector('blockquote strong'), 'color')), rgb(cs(el.querySelector('blockquote'), 'backgroundColor'))) : null,
            left: r.left, right: r.right };
    });
    const sec = document.querySelector('.ovdb-sec:not(.ovdb-intro)');
    const author = sec.querySelector('.ovdb-author');
    return { panels: out, author: author ? ratio(rgb(cs(author, 'color')), rgb(cs(sec, 'backgroundColor'))) : null,
        floorLum: lum(rgb(cs(sec, 'backgroundColor'))), vw: innerWidth, sw: document.documentElement.scrollWidth };
})())`;

(async () => {
    const server = http.createServer((req, res) => {
        const url = req.url.split('?')[0];
        const m = url.match(/^\/(bright|daylight|abyss)$/);
        if (m) { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(doc(m[1])); }
        if (files[url]) { res.writeHead(200, { 'content-type': 'text/css' }); return res.end(fs.readFileSync(files[url])); }
        res.writeHead(404); res.end();
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'blog-light-panels-'));
    const browser = await h.launch({ tmpDir: tmp });
    try {
        const context = await browser.newContext();
        for (const width of [390, 1280]) for (const theme of ['bright', 'daylight', 'abyss']) {
            const page = await h.openPage(browser, context, { width, height: 900 });
            await page.goto(`http://127.0.0.1:${server.address().port}/${theme}`, { maxMs: 10000 });
            const got = JSON.parse(await page.evaluate(PROBE));
            const at = `${theme} at ${width}px`;
            assert.strictEqual(got.vw, width, at);
            assert.ok(got.sw <= width, `${at}: no sideways scroll (${got.sw})`);
            assert.ok(got.panels.length >= 3, `${at}: the intro and both parts have panels (${got.panels.length})`);
            for (const p of got.panels) {
                if (theme === 'abyss') { assert.ok(p.bgLum < 0.05, `${at}: a dark theme keeps the dark panel (${p.bg})`); continue; }
                assert.ok(p.bgLum > 0.85 && p.bg[3] === 1, `${at}: the panel is the theme's light card, not the dark slab (${p.bg})`);
                assert.ok(p.text >= 7, `${at}: the panel's words read at 7:1 or better (${p.text.toFixed(2)})`);
                for (const k of ['link', 'h3', 'quote', 'label']) if (p[k] != null) assert.ok(p[k] >= 4.5, `${at}: the panel's ${k} reads at 4.5:1 or better (${p[k].toFixed(2)})`);
                assert.ok(p.left >= 0 && p.right <= width, `${at}: the panel stays on screen (${p.left}..${p.right})`);
            }
            if (theme !== 'abyss') {
                assert.ok(got.floorLum > 0.8, `${at}: the part's floor is light (${got.floorLum.toFixed(2)})`);
                assert.ok(got.author != null && got.author >= 4.5, `${at}: the part's author reads on the light floor (${got.author})`);
            }
            await page.close();
        }
        console.log('devblog-light-panels-chrome: Bright and Daylight panels are light with readable words, links, headings and quotes at 390 and 1280; Abyss stays dark');
    } finally { await browser.close(); await server.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
})().catch((e) => { console.error(e); process.exit(1); });
