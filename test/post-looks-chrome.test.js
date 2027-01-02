'use strict';
// Looks for a whole post in a real Chrome (files plan 0102, C1): every preset at 390 and 1280 px, in a light and a dark
// theme, with no sideways scroll; the report's side column (facts, contents, files) beside the text on a desktop and one
// fold above the text on a phone; print puts that side on top in dark ink, with no fold; the shelf's and the picker's
// targets are 44 px; the editor's pictures follow its knobs. LOOKS_SHOTS=<dir> keeps a screenshot of each.
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const h = require('openvibe-shared/browser-harness');
const { BUILTIN_THEMES, deriveTokens } = require('openvibe-shared/builtin-themes');
const pages = require('../server/render/pages');
const editor = require('../server/render/editor');
const looks = require('../server/domain/looks');
const chrome = require('./helpers/chrome');
chrome.needChrome('post-looks-chrome');

const FILES = ['med_01M8J8KRZZEZFYHP1Q4C0JKFF1', 'med_01M8J8KRZZEZFYHP1Q4C0JKFF2', 'med_01M8J8KRZZEZFYHP1Q4C0JKFF3'];
const content = `On 2 January the sign-in service refused every third request for 41 minutes. This is what happened, what it cost and what changed.

## What happened

At 09:12 a new certificate reached one of three servers. Its clock was an hour ahead, so each token it signed looked like it came from the future.

> The errors came in waves, one server in three. — the on-call log, 09:20

## Who it reached

| Site | Refused | Share | Longest wait | Retried | Gave up |
|---|---|---|---|---|---|
| OpenVibe.Chat | 12,408 | 33 % | 41 min | 9,112 | 3,296 |
| OpenVibe.Blog | 2,031 | 31 % | 38 min | 1,640 | 391 |
| OpenVibe.Live | 880 | 34 % | 40 min | 702 | 178 |

## What we changed

1. Every server checks its clock before it signs.
2. A token from the future is refused with a plain message.

\`\`\`bash
ov clock check --all --fail-over 2s
\`\`\`

## What is next

We watch the clocks for a month and write again on 2 February.
`;
const NOW = Date.UTC(2027, 0, 2, 10);
const o = (look, extra = {}) => pages.postPage({
    blog: { kind: 'member', title: 'Network status', handle: 'status' }, blogUrl: '/@status', author: { name: 'Quinn', url: '/@status/authors/quinn' },
    tags: [{ name: 'incident', url: '/t/incident' }], categories: [{ name: 'Reports', url: '/c/reports' }],
    attachments: [{ id: 1, role: 'cover', mediaId: 'med_01M8J8KRZZEZFYHP1Q4C0JKFF0', alt: 'Three servers', position: 0 },
        ...FILES.map((mediaId, i) => ({ id: 2 + i, role: 'file', mediaId, caption: ['refused-requests-by-site.csv', 'on-call-log-2027-01-02.txt', 'certificate.json'][i], position: 1 + i }))],
    citations: [{ url: 'https://example.org/status', title: 'The status page, 2 January', quote: { text: 'Sign-in is slow for some people.' }, retrievedAt: '2027-01-02T10:00:00Z' }],
    disclosure: null, decisionNote: null, comments: null, canEdit: false, urlFor: (id) => `/media/${id}`, breadcrumbs: [{ name: 'Network status', url: '/@status' }, { name: 'Sign-in refused' }], jsonUrl: '/x.json', series: null,
    post: { id: 'pst_1', visibility: 'public', state: 'published', published_at: NOW, first_published_at: NOW },
    rev: { number: 3, fields: { title: 'Sign-in refused one request in three for 41 minutes', summary: 'A clock an hour ahead, what it cost and what changed.', look, ...extra }, content, createdAt: new Date(NOW).toISOString() },
});
const THEMES = { light: 'daylight', dark: 'abyss' };
const tokens = (slug) => { const t = BUILTIN_THEMES.find((x) => x.slug === slug); return { mode: t.mode, style: Object.entries(deriveTokens(t.variables, t.mode)).map(([k, v]) => `${k}:${v}`).join(';') }; };
const doc = (scheme, body, cls = 'post-page') => {
    const t = tokens(THEMES[scheme]);
    return `<!doctype html><html data-theme="${THEMES[scheme]}" data-theme-mode="${t.mode}" style="${t.style}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/shared/devblog.css"><link rel="stylesheet" href="/css/blog.css"></head><body class="${cls}"><main class="page">${body}</main></body></html>`;
};
const PUB = path.join(__dirname, '..', 'public');
const files = {
    '/css/blog.css': path.join(PUB, 'css', 'blog.css'), '/css/blocks.css': path.join(PUB, 'css', 'blocks.css'), '/css/looks.css': path.join(PUB, 'css', 'looks.css'),
    '/css/editor.css': path.join(PUB, 'css', 'editor.css'), '/css/post-time.css': path.join(PUB, 'css', 'post-time.css'), '/js/blog-editor.js': path.join(PUB, 'js', 'blog-editor.js'),
    '/css/publishing-blocks.css': require.resolve('openvibe-publishing/blocks.css'), '/shared/devblog.css': require.resolve('openvibe-shared/devblog.css'),
};
const COVER = '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900"><defs><linearGradient id="g" x2="1" y2="1"><stop offset="0" stop-color="#1d4ed8"/><stop offset="1" stop-color="#14b8a6"/></linearGradient></defs><rect width="1600" height="900" fill="url(#g)"/></svg>';
const card = (look) => editor.postForm({ blog: { handle: 'status' }, post: { id: 'pst_1', visibility: 'public', slug: 'x', allow_comments: 1 }, head: { number: 3, content: '', fields: { title: 'T', look } }, terms: {}, series: null, csrf: 'c', action: '/write/posts/pst_1', split: true }).side;
const editorDoc = (scheme) => doc(scheme, `<link rel="stylesheet" href="/css/editor.css"><div class="ed-grid"><div><p>The text goes here.</p></div><aside class="ed-rail">${card({ preset: 'report' })}</aside></div><script src="/js/blog-editor.js"></script>`, 'editor');

const PROBE = `JSON.stringify((() => {
    const vis = (s) => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect(); return getComputedStyle(e).display !== 'none' && b.height > 0 ? { top: b.top + scrollY, left: b.left, right: b.right, height: b.height } : null; };
    const lum = (s) => { const m = s.match(/\\d+(\\.\\d+)?/g).map(Number); const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(m[0]) + 0.7152 * f(m[1]) + 0.0722 * f(m[2]); };
    const shelf = [...document.querySelectorAll('.look-shelf a')].filter((a) => a.getBoundingClientRect().height > 0).map((a) => a.getBoundingClientRect().height);
    const wide = [...document.querySelectorAll('body *')].filter((e) => e.getBoundingClientRect().right > innerWidth + 1 && !e.closest('.md-table, pre')).map((e) => e.tagName + '.' + e.className).slice(0, 3);
    return { vw: innerWidth, sw: document.documentElement.scrollWidth, wide, side: vis('.look-side'), fold: vis('.look-fold'), body: vis('.post-body'), main: vis('.post-main'),
        shelf, paper: lum(getComputedStyle(document.body).backgroundColor), ink: document.querySelector('.post-body p') ? lum(getComputedStyle(document.querySelector('.post-body p')).color) : null };
})())`;

(async () => {
    const server = http.createServer((req, res) => {
        const url = req.url.split('?')[0];
        const m = url.match(/^\/(light|dark)\/(post|print|editor)\/([a-z]+)$/);
        if (m) { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(m[2] === 'editor' ? editorDoc(m[1]) : doc(m[1], o(m[3] === 'none' ? undefined : looks.EXAMPLES[m[3]]))); }
        if (url.startsWith('/media/')) { res.writeHead(200, { 'content-type': 'image/svg+xml' }); return res.end(COVER); }
        if (files[url]) { res.writeHead(200, { 'content-type': url.endsWith('.js') ? 'text/javascript' : 'text/css' }); return res.end(fs.readFileSync(files[url])); }
        res.writeHead(404); res.end();
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const shots = process.env.LOOKS_SHOTS || null;
    if (shots) fs.mkdirSync(shots, { recursive: true });
    const shoot = async (page, name) => {
        if (!shots) return;
        const { data } = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: await page.evaluate(`({ x: 0, y: 0, width: innerWidth, height: Math.min(document.documentElement.scrollHeight, 3200), scale: 1 })`) });
        fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from(data, 'base64'));
    };
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'blog-looks-'));
    const browser = await h.launch({ tmpDir: tmp });
    try {
        const context = await browser.newContext();
        for (const width of [390, 1280]) for (const scheme of ['light', 'dark']) for (const preset of Object.keys(looks.PRESETS)) {
            const page = await h.openPage(browser, context, { width, height: 900 });
            await page.goto(`${base}/${scheme}/post/${preset}`, { maxMs: 10000 });
            const got = JSON.parse(await page.evaluate(PROBE));
            const at = `${preset}, ${scheme}, ${width} px`;
            assert.strictEqual(got.vw, width, at);
            assert.ok(got.sw <= width, `${at}: no sideways scroll (${got.sw}: ${got.wide.join(', ')})`);
            for (const hgt of got.shelf) assert.ok(hgt >= 44, `${at}: a file on the shelf is a 44 px target (${hgt})`);
            if (preset === 'report') {
                if (width === 1280) {
                    assert.ok(got.side && !got.fold, `${at}: the side column, no fold`);
                    assert.ok(got.side.right <= got.main.left, `${at}: the side column stands beside the text`);
                } else {
                    assert.ok(got.fold && !got.side, `${at}: one fold, no side column`);
                    assert.ok(got.fold.top < got.body.top, `${at}: the fold stands above the text`);
                    await chrome.tap(page, '.look-fold > summary');
                    await chrome.until(page, `document.querySelector('.look-fold').open && [...document.querySelectorAll('.look-fold :is(dl, .look-toc, .look-shelf)')].every((e) => e.getBoundingClientRect().height > 0)`, { why: `${at}: a tap opens facts, contents and files` });
                    await shoot(page, `report-fold-${scheme}-${width}`);
                }
            }
            await shoot(page, `${preset}-${scheme}-${width}`);
            // A picture set to wide or full stays on the page and clear of the side column, whatever the look.
            const pic = JSON.parse(await page.evaluate(`JSON.stringify((() => { const to = document.querySelector('.post-body') || document.querySelector('.ovdb-sec-panel'); const side = document.querySelector('.toc-rail');
                const edge = side && getComputedStyle(side).display !== 'none' ? side.getBoundingClientRect().right : 0;
                return ['ov-is-wide', 'ov-is-full'].map((k) => { const f = document.createElement('figure'); f.className = 'ov-media ov-figure ' + k; f.textContent = 'x'; to.append(f); const b = f.getBoundingClientRect(); return [k, Math.round(b.left - edge), Math.round(innerWidth - b.right)]; }); })())`));
            for (const [k, left, right] of pic) assert.ok(left >= 0 && right >= 0, `${at}: a picture that is ${k} stays on the page (${left} px left, ${right} px right)`);
            await page.close();
        }
        // Print: the side on top, no fold, dark ink on white, in either theme.
        for (const scheme of ['light', 'dark']) {
            const page = await h.openPage(browser, context, { width: 1280, height: 900 });
            await page.send('Emulation.setEmulatedMedia', { media: 'print' });
            await page.goto(`${base}/${scheme}/print/report`, { maxMs: 10000 });
            const got = JSON.parse(await page.evaluate(PROBE));
            assert.ok(got.side && !got.fold, `print, ${scheme}: the side column prints, the fold does not`);
            assert.ok(got.side.top < got.body.top, `print, ${scheme}: the side column prints above the text`);
            assert.ok(got.ink < 0.05 && got.paper > 0.9, `print, ${scheme}: the text prints in dark ink on white (${got.ink.toFixed(3)} on ${got.paper.toFixed(3)})`);
            await shoot(page, `report-print-${scheme}`);
            await page.close();
        }
        // The editor's Look card: 44 px choices, no sideways scroll, the pictures follow the knobs.
        for (const width of [390, 1280]) for (const scheme of ['light', 'dark']) {
            const page = await h.openPage(browser, context, { width, height: 900 });
            await page.goto(`${base}/${scheme}/editor/x`, { maxMs: 10000 });
            const got = JSON.parse(await page.evaluate(`JSON.stringify({ sw: document.documentElement.scrollWidth, picks: [...document.querySelectorAll('.ed-look-pick')].map((e) => e.getBoundingClientRect().height),
                checked: document.querySelector('.ed-look-pick input:checked').value })`));
            assert.ok(got.sw <= width, `editor, ${scheme}, ${width} px: no sideways scroll (${got.sw})`);
            assert.strictEqual(got.picks.length, 1 + Object.keys(looks.PRESETS).length);
            for (const hgt of got.picks) assert.ok(hgt >= 44, `editor, ${width} px: each look is a 44 px target (${hgt})`);
            assert.strictEqual(got.checked, 'report');
            if (width === 390) {
                await chrome.tap(page, { css: '.ed-look-pick', text: 'Guide' });
                await chrome.until(page, `document.querySelector('.ed-look-pick input:checked').value === 'guide'`, { why: 'a tap picks the guide' });
                await chrome.tap(page, '.ed-look .ed-more > summary');
                await chrome.type(page, '#look_accent', '120', { touch: true });
                await chrome.until(page, `document.querySelector('[data-look-picker]').style.getPropertyValue('--pick-h') === '120'`, { why: 'the pictures take the colour as it is typed' });
            }
            await shoot(page, `editor-${scheme}-${width}`);
            await page.close();
        }
        console.log('post-looks-chrome: every preset at 390 and 1280 px, light and dark, without sideways scroll; the report side is a fold above the text on a phone and prints on top');
        console.log('post-looks-chrome: the Look card\'s choices are 44 px targets and its pictures follow the knobs');
    } finally { await browser.close(); await server.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
})().catch((e) => { console.error(e); process.exit(1); });
