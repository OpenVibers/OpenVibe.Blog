'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const h = require('openvibe-shared/browser-harness');
const { boot } = require('./helpers/boot');
if (!h.findChrome()) throw new Error('archive-targets-chrome requires Chrome');
const LONG = 'The quick brown fox jumps over the lazy dog while the network ships. '.repeat(12);
(async () => {
    const t = await boot();
    const publish = async (title, tags) => {
        const r = await t.get('/api/v1/blogs/openvibe/posts', { as: t.official, json: { title, tags, body: `${title}.\n\n${LONG}` } });
        assert.strictEqual(r.status, 201, r.text);
        const p = await t.get(`/api/v1/posts/${r.json().post.id}/publish`, { as: t.official, json: {} });
        assert.strictEqual(p.status, 200, p.text);
        t.clock.advance(60_000);
    };
    for (let i = 0; i < 16; i++) await publish(`Archive target ${i}`, i === 0 ? 'ai, open source' : i === 1 ? 'ai' : 'notes');
    const page = await t.get('/');
    assert.strictEqual(page.status, 200);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'archive-targets-'));
    const browser = await h.launch({ tmpDir: tmp });
    try {
        const p = await h.openPage(browser, await browser.newContext(), { width: 390, height: 844 });
        await p.goto(t.base + '/', { maxMs: 30000 });
        const got = JSON.parse(await p.evaluate(`JSON.stringify({tags:[...document.querySelectorAll('.bh-chips a')].filter(e=>e.getClientRects().length).map(e=>{const r=e.getBoundingClientRect();return {w:r.width,h:r.height}}),pages:[...document.querySelectorAll('.ov-pagination a, a.bh-next')].filter(e=>e.getClientRects().length).map(e=>{const r=e.getBoundingClientRect();return {w:r.width,h:r.height}}),overflow:document.documentElement.scrollWidth-innerWidth})`));
        assert.ok(got.tags.length > 0, 'real archive tags');
        assert.ok(got.pages.length > 0, 'real archive pagination');
        for (const l of got.tags.concat(got.pages)) assert.ok(l.w >= 44 && l.h >= 44, `target ${l.w}x${l.h}`);
        assert.ok(got.overflow <= 1, 'no horizontal overflow');
        console.log(`archive targets chrome: ${got.tags.length} tags and ${got.pages.length} pager links >=44x44 at 390px`);
    } finally { await browser.close(); await t.close(); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} }
})().catch((e) => { console.error(e.stack || e); process.exit(1); });
