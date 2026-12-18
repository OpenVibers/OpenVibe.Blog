'use strict';
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const h = require('openvibe-shared/browser-harness');
const { articleBody } = require('../server/desks/render');
if (process.env.OV_SKIP_BROWSER === '1' || !h.findChrome()) { console.log('citation-targets-chrome: skipped (no Chrome; set CHROME_BIN)'); process.exit(0); }
(async () => {
    const desk = { key: 'food', title: 'Food recall desk', about: 'Recalls' };
    const post = { title: 'Recalls', dek: 'A digest', published_at: 1700000000000, sources: Array.from({ length: 10 }, (_, i) => ({ url: `https://example.org/${i + 1}`, title: String(i + 1), source_key: 'food' })),
        body: { sections: [{ heading: 'News', paragraphs: [{ text: 'Short note.', cites: [0, 1, 2] }, { text: 'More notes.', cites: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] }] }], gaps: [] } };
    const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/css/blog.css"></head><body><article class="post desk-post"><div class="post-body">${articleBody(desk, post)}<p id="plain">A plain line of prose.</p></div></article></body></html>`;
    const server = http.createServer((req, res) => {
        if (req.url === '/') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(html); }
        if (req.url === '/css/blog.css') { res.writeHead(200, { 'content-type': 'text/css' }); return res.end(fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'blog.css'))); }
        res.writeHead(404); res.end();
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'blog-cites-'));
    const browser = await h.launch({ tmpDir: tmp });
    try {
        const page = await h.openPage(browser, await browser.newContext(), { width: 390, height: 844 });
        await page.goto(`http://127.0.0.1:${server.address().port}/`, { maxMs: 10000 });
        const got = JSON.parse(await page.evaluate(`JSON.stringify((() => {
            const paras = [...document.querySelectorAll('.desk-cites')].map((s) => {
                const links = [...s.querySelectorAll('a')].map((a) => { const r = a.getBoundingClientRect(); return { text: a.textContent, left: r.left, right: r.right, top: r.top, bottom: r.bottom, w: r.width, h: r.height }; });
                return { h: s.closest('p').getBoundingClientRect().height, rows: new Set(links.map((l) => Math.round(l.top))).size, links };
            });
            const plain = document.querySelector('#plain').getBoundingClientRect().height;
            return { paras, plain, vw: innerWidth, sw: document.documentElement.scrollWidth };
        })())`));
        assert.strictEqual(got.vw, 390);
        assert.strictEqual(got.sw, 390, 'no horizontal overflow');
        assert.strictEqual(got.paras.length, 2);
        const short = got.paras[0], long = got.paras[1];
        assert.ok(short.links.length >= 3 && long.links.length >= 10, 'both citation groups rendered');
        assert.strictEqual(short.rows, 1, 'the short group stays on one row');
        assert.ok(short.h <= got.plain + 2, `the cited line is a normal prose line, not stretched (cited ${short.h}px vs plain ${got.plain}px)`);
        assert.ok(long.rows >= 2, `the longer group wraps at 390px (${long.rows} rows)`);
        const links = [...short.links, ...long.links];
        for (const l of links) {
            assert.ok(l.w >= 44 && l.h >= 44, `citation ${l.text} is at least 44x44 (${l.w}x${l.h})`);
            assert.ok(l.left >= 0 && l.right <= 390, `citation ${l.text} stays inside the phone (${l.left}..${l.right})`);
        }
        for (let i = 0; i < links.length; i++) for (let j = i + 1; j < links.length; j++) {
            const a = links[i], b = links[j];
            const overlap = a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
            assert.ok(!overlap, `citations ${a.text} and ${b.text} do not overlap`);
        }
        await page.close();
        console.log('citation-targets-chrome: 390x844 citations >=44x44, non-overlapping (single and wrapped rows), and no line-height stretch');
    } finally { await browser.close(); await server.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
})().catch((e) => { console.error(e); process.exit(1); });
