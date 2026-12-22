'use strict';
/**
 * A post's dates in real Chrome (plan 134, review of #619): the date is a button that shows the exact time.
 * - On the devblog's hero, which is always dark, the date, its age chip and the exact time read at 4.5:1 in light
 *   themes too (Bright and Paper read 1.4 to 2.3:1 when they took the theme's dark text colours onto the dark hero).
 * - On a phone, each date is its own 44 px target: a republished post's "December 18" and "Updated December 21" sat on
 *   neighbouring lines, the later date's touch area covered the first one's, and a tap 20 px below the first opened
 *   the second.
 * Paper, Vibe and Bright; the devblog layout and the article layout; 390 px (touch) and 1280 px.
 *
 *   node test/post-time-targets-chrome.test.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const h = require('openvibe-shared/browser-harness');
const { BUILTIN_THEMES } = require('openvibe-shared/builtin-themes');
const pages = require('../server/render/pages');
if (process.env.OV_SKIP_BROWSER === '1' || !h.findChrome()) { console.log('post-time-targets-chrome: skipped (no Chrome; set CHROME_BIN)'); process.exit(0); }

const HOUR = 3600000;
const now = Date.now();
// First published three days ago, republished two hours ago: the byline carries both dates.
const post = { id: 'pst_1', visibility: 'public', state: 'published', published_at: now - 2 * HOUR, first_published_at: now - 72 * HOUR };
const base = {
    blogUrl: '/@openvibe', author: { name: 'Eve Example', url: '/@openvibe/authors/eve' },
    tags: [{ name: 'devblog', url: '/tags/devblog' }], categories: [], attachments: [], citations: [], disclosure: null,
    decisionNote: null, comments: null, canEdit: false, urlFor: (id) => `/media/${id}`, breadcrumbs: [], jsonUrl: '/x.json', post,
};
const rev = { number: 2, fields: { title: 'One sign-in now opens Actor, AI and Network', summary: 'Sign in once.' }, content: 'Signing in used to mean signing in again.\n\n## One sign-in\n\nActor, AI and Network share a sign-in.\n', createdAt: new Date(post.published_at).toISOString() };
const LAYOUTS = {
    devblog: pages.postPage({ ...base, blog: { kind: 'official', title: 'The OpenVibe blog', handle: 'openvibe' }, rev, series: null }),
    article: pages.postPage({ ...base, blog: { kind: 'member', title: 'Eve', handle: 'eve' }, rev, series: null }),
};
const THEMES = ['paper', 'vibe', 'bright'].map((slug) => BUILTIN_THEMES.find((t) => t.slug === slug));

const root = path.join(__dirname, '..');
const FILES = {
    '/css/blog.css': path.join(root, 'public/css/blog.css'),
    '/css/post-time.css': path.join(root, 'public/css/post-time.css'),
    '/js/post-time.js': path.join(root, 'public/js/post-time.js'),
    '/shared/devblog.css': require.resolve('openvibe-shared/devblog.css'),
};
function pageHtml(theme, layout) {
    const vars = Object.entries(theme.variables).filter(([k]) => /^--[a-z0-9-]+$/.test(k)).map(([k, v]) => `${k}:${v}`).join(';');
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/shared/devblog.css"><link rel="stylesheet" href="/css/blog.css">
<style>:root{${vars}}body{margin:0;padding:0 16px;background:var(--bg-primary);color:var(--text-primary);font:16px/1.5 system-ui,sans-serif}</style>
</head><body><main>${LAYOUTS[layout]}</main></body></html>`;
}

// In the page: each date's colours over what is behind it, and each date's touch area, found with elementFromPoint.
const MEASURE = `(() => {
    const parse = (s) => {
        let m = /^rgba?\\(([^)]+)\\)$/.exec(s);
        if (m) { const p = m[1].split(/[ ,\\/]+/).filter(Boolean).map(Number); return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1]; }
        m = /^color\\(srgb ([^)]+)\\)$/.exec(s);
        if (m) { const p = m[1].split(/[ \\/]+/).filter(Boolean).map(Number); return [p[0] * 255, p[1] * 255, p[2] * 255, p.length > 3 ? p[3] : 1]; }
        throw new Error('colour ' + s);
    };
    const over = (top, under) => top.slice(0, 3).map((v, i) => v * top[3] + under[i] * (1 - top[3])).concat(1);
    const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
    const ratio = (a, b) => { const [p, q] = [lum(a), lum(b)].sort((x, y) => y - x); return (p + 0.05) / (q + 0.05); };
    // The layers behind el, from el up to the first opaque one; floor is what shows under them all.
    const behind = (el, floor) => {
        const layers = [];
        for (let n = el; n; n = n.parentElement) { const c = parse(getComputedStyle(n).backgroundColor); if (c[3] > 0) layers.push(c); if (c[3] >= 1) break; }
        return layers.reverse().reduce((acc, c) => over(c, acc), floor);
    };
    const contrast = (el) => {
        const hero = !!el.closest('.ovdb');
        const color = parse(getComputedStyle(el).color);
        const bg = behind(el, [255, 255, 255, 1]);
        const out = { cls: el.className, hero, text: el.textContent.trim(), ratio: ratio(over(color, bg), bg) };
        // The hero's dark ground can be a blurred screenshot: the words must also read over white showing through.
        if (hero) { const layers = []; for (let n = el; n && !n.classList.contains('ovdb'); n = n.parentElement) layers.push(n);
            const own = layers.map((n) => parse(getComputedStyle(n).backgroundColor)).filter((c) => c[3] > 0).reverse().reduce((acc, c) => over(c, acc), [255, 255, 255, 1]);
            out.overImage = ratio(over(color, own), own); }
        return out;
    };
    const stamps = [...document.querySelectorAll('time.ov-ts')].filter((e) => e.getClientRects().length);
    const run = (el, x, y) => { let a = y, b = y; const mine = (yy) => { const hit = document.elementFromPoint(x, yy); return !!hit && hit.closest('time.ov-ts') === el; };
        if (!mine(y)) return 0; while (a > 0 && mine(a - 1)) a--; while (b < innerHeight - 1 && mine(b + 1)) b++; return b - a + 1; };
    const targets = stamps.map((el) => { const r = el.getBoundingClientRect(); const cy = Math.round(r.top + r.height / 2);
        const xs = [r.left + 3, r.left + r.width / 2, r.right - 3].map(Math.round);
        return { text: el.textContent.trim(), hero: !!el.closest('.ovdb'), x: xs[1], y: cy, top: r.top, bottom: r.bottom, left: r.left, right: r.right, h: Math.min(...xs.map((x) => run(el, x, cy))) }; });
    const parts = [...document.querySelectorAll('.ov-ts, .ov-ts-ago, .ov-ts-exact')].filter((e) => e.getClientRects().length);
    return JSON.stringify({ coarse: matchMedia('(pointer: coarse)').matches, vw: innerWidth, sw: document.documentElement.scrollWidth,
        expanded: stamps.map((e) => e.getAttribute('aria-expanded')), chips: document.querySelectorAll('.ov-ts-ago').length,
        exact: document.querySelectorAll('.ov-ts-exact').length, contrast: parts.map(contrast), targets });
})()`;

(async () => {
    const server = http.createServer((req, res) => {
        const u = new URL(req.url, 'http://x');
        if (u.pathname === '/') {
            const theme = THEMES.find((t) => t.slug === u.searchParams.get('theme'));
            res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
            return res.end(pageHtml(theme, u.searchParams.get('layout')));
        }
        const file = FILES[u.pathname];
        if (!file) { res.writeHead(404); return res.end(); }
        res.writeHead(200, { 'content-type': file.endsWith('.js') ? 'text/javascript' : 'text/css' });
        res.end(fs.readFileSync(file));
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'blog-post-time-'));
    const browser = await h.launch({ tmpDir: tmp });
    const low = [], small = [], wrong = [];
    let cases = 0;
    try {
        for (const width of [390, 1280]) {
            const page = await h.openPage(browser, await browser.newContext(), { width, height: 1600 });
            for (const theme of THEMES) for (const layout of Object.keys(LAYOUTS)) {
                const where = `${theme.slug} ${layout} ${width}px`;
                await page.goto(`${origin}/?theme=${theme.slug}&layout=${layout}`, { maxMs: 10000 });
                const before = JSON.parse(await page.evaluate(MEASURE));
                assert.strictEqual(before.vw, width);
                assert.ok(before.sw <= width, `${where}: no sideways scroll (${before.sw})`);
                assert.strictEqual(before.targets.length, 2, `${where}: the first date and the update`);
                assert.ok(before.chips >= 1, `${where}: the age chip is there`);
                if (layout === 'devblog') assert.ok(before.targets[0].hero, `${where}: the first date sits on the hero`);
                // Open every date's exact time, then measure the words with everything showing.
                await page.evaluate(`document.querySelectorAll('time.ov-ts').forEach((e) => e.click())`);
                const open = JSON.parse(await page.evaluate(MEASURE));
                assert.ok(open.expanded.every((v) => v === 'true') && open.exact === 2, `${where}: both exact times open`);
                assert.ok(open.sw <= width, `${where}: no sideways scroll with the exact times open (${open.sw})`);
                for (const c of open.contrast) {
                    if (c.ratio < 4.5) low.push(`${where} ${c.cls} "${c.text}" ${c.ratio.toFixed(2)}:1`);
                    if (c.hero && c.overImage < 4.5) low.push(`${where} ${c.cls} "${c.text}" over a light picture ${c.overImage.toFixed(2)}:1`);
                }
                if (width < 700) {
                    // With the exact times shut, the first date and the update sit on neighbouring lines of the byline.
                    await page.evaluate(`document.querySelectorAll('time.ov-ts').forEach((e) => e.click())`);
                    const shut = JSON.parse(await page.evaluate(MEASURE));
                    assert.ok(shut.coarse, `${where}: a touch screen`);
                    assert.ok(shut.expanded.every((v) => v === 'false'), `${where}: both shut again`);
                    for (const t of shut.targets) if (t.h < 44) small.push(`${where} "${t.text}" ${t.h}px`);
                    // A finger 20 px below the first date's middle opens that date, never the update.
                    const first = shut.targets[0];
                    const finger = { x: first.x, y: first.y + 20 };
                    await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [finger] });
                    await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
                    const tapped = await h.eventually(async () => { const m = JSON.parse(await page.evaluate(MEASURE)); assert.notDeepStrictEqual(m.expanded, ['false', 'false']); return m; }, { timeout: 3000 }).catch(() => shut);
                    if (tapped.expanded[0] !== 'true' || tapped.expanded[1] !== 'false') wrong.push(`${where}: a tap 20 px below "${first.text}" opened ${JSON.stringify(tapped.expanded)}`);
                }
                cases++;
            }
            await page.close();
        }
    } finally { await browser.close(); server.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
    // Every date, age chip and exact time reads at 4.5:1; every date is a 44 px target of its own on a phone; a tap
    // opens the date under the finger.
    assert.deepStrictEqual({ low, small, wrong }, { low: [], small: [], wrong: [] });
    console.log(`post-time-targets-chrome: ${cases} cases (Paper, Vibe, Bright; devblog and article; 390 and 1280 px): 4.5:1 everywhere, 44 px targets of their own on a phone`);
})().catch((e) => { console.error(e.stack || e); process.exit(1); });
