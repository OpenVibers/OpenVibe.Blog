'use strict';
// A post's lists and tables in both layouts (12-22, a list in a draft post): a row such as "Home internet connection: **High**,
// documented" was drawn as a card with "High" alone on a line, and a table in a post with section panels had no style, so
// a phone broke "Documented" in the middle of the word.
//
//   node test/post-lists-tables-chrome.test.js
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const h = require('openvibe-shared/browser-harness');
const pages = require('../server/render/pages');
if (process.env.OV_SKIP_BROWSER === '1' || !h.findChrome()) { console.log('post-lists-tables-chrome: skipped (no Chrome; set CHROME_BIN)'); process.exit(0); }

const body = ['- **First point.** The detail follows.', '- Home internet connection: **High**, documented', '', '| Finding | Risk | Evidence |', '|---|---|---|',
    '| Community inference prompt confidentiality | Moderate-High | Documented |', '| Unauthorized GPU enrollment | Unconfirmed | No supporting evidence found |'].join('\n');
const fold = `<details><summary>All rows</summary>\n\n${body}\n\n</details>`;
const plain = `<article class="post-body">${pages.renderMarkdownWithDetails(`${body}\n\n${fold}`)}</article>`;
const panels = `<div class="post-devblog"><section class="ovdb-sec"><div class="ovdb-sec-panel">${pages.renderMarkdownWithDetails(`${body}\n\n${fold}`)}</div></section></div>`;
const css = (f) => path.join(__dirname, '..', 'public', 'css', f);
const files = { '/css/blog.css': css('blog.css'), '/css/blocks.css': css('blocks.css'), '/shared/devblog.css': require.resolve('openvibe-shared/devblog.css') };
const doc = (inner) => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/shared/devblog.css"><link rel="stylesheet" href="/css/blog.css"><link rel="stylesheet" href="/css/blocks.css"></head><body><main class="page">${inner}</main></body></html>`;

const PROBE = `JSON.stringify((() => {
    for (const d of document.querySelectorAll('details')) d.open = true;
    const lines = (node) => { const r = document.createRange(); r.selectNodeContents(node); return new Set([...r.getClientRects()].map((c) => Math.round(c.top))).size; };
    return {
        vw: innerWidth, sw: document.documentElement.scrollWidth,
        items: [...document.querySelectorAll('li')].map((li) => ({ text: li.textContent.slice(0, 20), bold: getComputedStyle(li.querySelector('strong')).display, edge: getComputedStyle(li).borderLeftWidth })),
        cells: [...document.querySelectorAll('.md-table td')].map((td) => ({ text: td.textContent, lines: lines(td.firstChild), line: getComputedStyle(td).borderBottomWidth, align: getComputedStyle(td).textAlign })),
        heads: [...document.querySelectorAll('.md-table th')].map((th) => getComputedStyle(th).textAlign),
    };
})())`;

(async () => {
    const server = http.createServer((req, res) => {
        const url = req.url.split('?')[0];
        if (url === '/plain' || url === '/panels') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(doc(url === '/plain' ? plain : panels)); }
        if (files[url]) { res.writeHead(200, { 'content-type': 'text/css' }); return res.end(fs.readFileSync(files[url])); }
        res.writeHead(404); res.end();
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'blog-lists-tables-'));
    const browser = await h.launch({ tmpDir: tmp });
    try {
        const context = await browser.newContext();
        for (const width of [390, 1280]) for (const layout of ['plain', 'panels']) {
            const page = await h.openPage(browser, context, { width, height: 900 });
            await page.goto(`http://127.0.0.1:${server.address().port}/${layout}`, { maxMs: 10000 });
            const got = JSON.parse(await page.evaluate(PROBE));
            const at = `${layout} at ${width}px`;
            assert.ok(got.sw <= width, `${at}: the page does not scroll sideways (${got.sw})`);
            assert.strictEqual(got.items.length, 4, `${at}: the list outside and inside the fold`);
            for (const it of got.items) {
                const lead = it.text.startsWith('First point');
                assert.strictEqual(it.bold, lead ? 'block' : 'inline', `${at}: "${it.text}": only a lead-in gets its own line (${it.bold})`);
                assert.strictEqual(it.edge, lead ? '3px' : '0px', `${at}: "${it.text}": only a lead-in is a card (${it.edge})`);
            }
            assert.strictEqual(got.cells.length, 12, `${at}: the table outside and inside the fold`);
            for (const c of got.cells) {
                assert.strictEqual(c.line, '1px', `${at}: "${c.text}" has the table's row line`);
                if (!/[\s-]/.test(c.text)) assert.strictEqual(c.lines, 1, `${at}: "${c.text}" is one word on one line (${c.lines})`);
            }
            assert.ok(got.heads.every((a) => a === 'left'), `${at}: the headings stand over their columns (${got.heads})`);
            await page.close();
        }
        console.log('post-lists-tables-chrome: bold in the middle of a row stays in the row, and tables keep their words whole, in both layouts at 390 and 1280');
    } finally { await browser.close(); await server.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
})().catch((e) => { console.error(e); process.exit(1); });
