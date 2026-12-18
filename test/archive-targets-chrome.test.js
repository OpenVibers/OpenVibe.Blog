'use strict';
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const h = require('openvibe-shared/browser-harness');
const { renderPage } = require('../server/render/layout');
if (!h.findChrome()) throw new Error('archive-targets-chrome requires Chrome');
const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'blog.css'), 'utf8');
const body = `<main><p class="tags">${['a','ai','b','bb','c','d','e'].map((x) => `<a href="/tags/${x}">#${x}</a>`).join(' ')}</p><nav class="ov-pagination"><a href="/tags/ai">1</a><a href="/tags/ai?page=2">2</a></nav></main>`;
const html = renderPage({ config: { baseUrl: 'https://openvibe.blog' }, path: '/tags/ai', decision: { robots: 'index, follow' }, title: 'Archive', body }).replace('</head>', `<style>${css}</style></head>`);
(async () => {
    const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(html); });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = 'http://127.0.0.1:' + server.address().port;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'archive-targets-'));
    const browser = await h.launch({ tmpDir: tmp });
    try {
        const page = await h.openPage(browser, await browser.newContext(), { width: 390, height: 844 });
        await page.goto(base + '/tags/ai', { maxMs: 30000 });
        const got = JSON.parse(await page.evaluate(`JSON.stringify({links:[...document.querySelectorAll('.tags a, .ov-pagination a')].map(e=>{const r=e.getBoundingClientRect();return {w:r.width,h:r.height}}),overflow:document.documentElement.scrollWidth-innerWidth})`));
        assert.strictEqual(got.links.length, 9);
        for (const l of got.links) assert.ok(l.w >= 44 && l.h >= 44, `target ${l.w}x${l.h}`);
        assert.ok(got.overflow <= 1, 'no horizontal overflow');
        console.log('archive targets chrome: 9 links >=44x44 at 390px');
    } finally { await browser.close(); await new Promise((r) => server.close(r)); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} }
})().catch((e) => { console.error(e.stack || e); process.exit(1); });
