'use strict';
// The home's post cards are drawn when the reader gets near them (render/home.js, openvibe-shared docs/fold.md): on a
// phone they were most of the home's blocked time, and none is on the first screen. The served HTML is whole: every
// card, title and link is there, the list is the fold's root for / only, each card a block, and nothing above the cards
// is one. In real Chrome at 390 (touch), 768 and 1280: a fresh visit folds the cards far below and opens what is on the
// screen; a hard swipe to the bottom shows a folded card in two frames at most; the page shifts no more at the load
// than the same page unfolded (scrollbars hidden) and never scrolls sideways; the next visit keeps the cards' places;
// a reload, an #anchor, Tab and a tab Boost swaps in open everything.
//   node test/home-fold-chrome.test.js
const assert = require('node:assert/strict');
const http = require('node:http');
const vm = require('node:vm');
const h = require('openvibe-shared/browser-harness');
const { boot } = require('./helpers/boot');
const chrome = require('./helpers/chrome');

const LONG = 'The quick brown fox jumps over the lazy dog while the network ships. '.repeat(12);
const LINE = /<script src="\/shared\/ov-fold-first\.js[^"]*"><\/script>/;

// In the page: each card's state; whether the page scrolls sideways; the places kept for /.
const STATE = `(() => {
    const folding = document.documentElement.hasAttribute('data-ov-folding');
    const cards = [...document.querySelectorAll('.bh-artcards > li')].map((b) => { const r = b.getBoundingClientRect();
        return { name: b.dataset.ovFold || '', open: !folding || !b.dataset.ovFold || b.hasAttribute('data-ov-open'), top: r.top, bottom: r.bottom,
            shown: [...b.children].some((c) => getComputedStyle(c).display !== 'none') }; });
    return { folding, cards, vh: innerHeight, cls: Math.round((window.__cls || 0) * 1000) / 1000, mark: window.__mark || null,
        wide: document.documentElement.scrollWidth > document.documentElement.clientWidth, search: location.search,
        kept: (() => { try { return JSON.parse(localStorage.getItem('ov_fold') || '{}')['/'] || null; } catch { return null; } })() };
})()`;
const WATCH = `(() => { window.__cls = 0;
    new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__cls += e.value; }).observe({ type: 'layout-shift', buffered: true }); })()`;
// Every frame of a swipe: a folded card that is on the screen, as frame:card@scrollY. The frame is the count: a card
// still folded while the page stands at one place is one frame each tick, not one place.
const SAMPLE = `(() => { window.__seen = []; window.__frames = 0; window.__sampling = true;
    const tick = () => { if (!window.__sampling) return; window.__frames++;
        for (const b of document.querySelectorAll('.bh-artcards > [data-ov-fold]:not([data-ov-open])')) { const r = b.getBoundingClientRect(); if (r.height && r.top < innerHeight && r.bottom > 0) window.__seen.push(window.__frames + ':' + b.dataset.ovFold + '@' + Math.round(scrollY)); }
        requestAnimationFrame(tick); };
    requestAnimationFrame(tick); })()`;
const framesWith = (swipe) => new Set(swipe.seen.map((x) => x.split(':')[0])).size;
const swipeOk = (swipe) => framesWith(swipe) <= 2;
const allOpen = (s) => s.cards.length > 0 && s.cards.every((c) => c.open && c.shown);

// folded-frame-count: SAMPLE itself, run in a page of stubs with a frame clock this test moves on, counted by the
// framesWith and swipeOk the swipes below use. A card folded on the screen while the page stands still at y=1200 is
// one frame per tick (1/2/3 ticks: accept/accept/reject); two folded cards in one tick are one frame.
const sampled = (ticks) => {
    let frame = null;
    const win = { innerHeight: 844, scrollY: 0, requestAnimationFrame: (f) => { frame = f; } };
    const card = (name) => ({ dataset: { ovFold: name }, open: false, top: 300, getBoundingClientRect() { return { height: 400, top: this.top, bottom: this.top + 400 }; } });
    const cards = {};
    win.document = { querySelectorAll: (sel) => {
        assert.equal(sel, '.bh-artcards > [data-ov-fold]:not([data-ov-open])');
        return Object.values(cards).filter((c) => !c.open);
    } };
    win.window = win;
    vm.runInNewContext(SAMPLE, win);
    for (const { y, folded = [] } of ticks) {
        win.scrollY = y;
        for (const c of Object.values(cards)) c.open = true;
        for (const name of folded) (cards[name] = cards[name] || card(name)).open = false;
        const f = frame; frame = null; f();
    }
    win.__sampling = false;
    return { seen: win.__seen, frames: win.__frames, y: win.scrollY };
};
{
    const still = (n) => Array.from({ length: n }, () => ({ y: 1200, folded: ['post-7'] }));
    for (const [n, ok] of [[1, true], [2, true], [3, false]]) {
        const s = sampled(still(n));
        assert.equal(framesWith(s), n, `folded-frame-count: post-7 folded at y=1200 for ${n} ticks is ${n} frames (${s.seen})`);
        assert.equal(swipeOk(s), ok, `folded-frame-count: ${n} ticks is ${ok ? 'accepted' : 'rejected'}`);
    }
    const ending = sampled([...still(3), { y: 1200 }, { y: 1200 }]);
    assert.equal(ending.frames, 5);
    assert.equal(framesWith(ending), 3, `folded-frame-count: 5 frames ending open, folded in 3 (${ending.seen})`);
    assert.equal(swipeOk(ending), false, 'folded-frame-count: 3 frames with a folded card are rejected');
    const two = sampled([{ y: 1200, folded: ['post-7', 'post-8'] }]);
    assert.equal(two.seen.length, 2);
    assert.equal(framesWith(two), 1, `folded-frame-count: two cards in one tick are one frame (${two.seen})`);
    const moving = sampled([{ y: 1000, folded: ['post-7'] }, { y: 1400 }, { y: 1800, folded: ['post-9'] }]);
    assert.equal(framesWith(moving), 2);
    assert.equal(swipeOk(moving), true, 'folded-frame-count: 2 frames in a moving swipe are accepted');
    console.log('home-fold-chrome folded-frame-count: ok');
}

(async () => {
    const t = await boot();
    let b = null, plain = null;
    try {
        // 18 posts: the newest is the banner, 14 cards on the first page, three on the next.
        for (let i = 1; i <= 18; i++) {
            const r = await t.get('/api/v1/blogs/openvibe/posts', { as: t.official, json: { title: `Update number ${i}`, categories: 'Devblog', summary: `What changed in update ${i}.`, body: `Update ${i}.\n\n${LONG}` } });
            assert.equal(r.status, 201, r.text);
            assert.equal((await t.get(`/api/v1/posts/${r.json().post.id}/publish`, { as: t.official, json: {} })).status, 200);
            t.clock.advance(60_000);
        }

        // The served HTML: the head line after the stylesheets, the list a root for / only, each card a block once, every
        // card's link and title there, and nothing above the cards folded (the shared footer and strip are their own).
        const html = (await t.get('/')).text;
        const line = LINE.exec(html);
        assert.ok(line && html.indexOf(line[0]) > html.indexOf('/css/blog.css') && html.indexOf(line[0]) < html.indexOf('</head>'), 'the head line is in <head>, after the stylesheets');
        assert.match(html, /<ol class="ovdb ovdb-grid bh-artcards" data-ov-fold-root="\/">/, 'the cards are the fold\'s root, for / only');
        const list = html.slice(html.indexOf('<ol class="ovdb ovdb-grid bh-artcards"'), html.indexOf('</ol>', html.indexOf('bh-artcards')));
        assert.equal((list.match(/<li class="ovdb-card"[^>]* data-ov-fold="post-\d+">/g) || []).length, 14, 'each of the 14 cards is a block');
        for (let i = 1; i <= 14; i++) assert.equal((list.match(new RegExp(`data-ov-fold="post-${i}"`, 'g')) || []).length, 1, `post-${i} is a block once`);
        for (let i = 4; i <= 17; i++) assert.ok(list.includes(`>Update number ${i}<`), `update ${i}'s card and title are in the HTML`);
        assert.ok(!/data-ov-fold=/.test(html.slice(html.indexOf('<main'), html.indexOf('<ol class="ovdb ovdb-grid bh-artcards"'))), 'nothing above the cards is a block');
        assert.match(html, /<script src="\/js\/blog-index\.js" defer><\/script>/);
        const second = (await t.get('/?page=2')).text;
        assert.match(second, /<ol class="ovdb ovdb-grid bh-artcards">/, 'the next page, which the home adds in place, is not folded');
        assert.ok(!/data-ov-fold="post-/.test(second));

        chrome.needChrome('home-fold-chrome');
        // The same page with no head line: nothing folds. Anything else comes from the app.
        const unfoldedHtml = html.replace(line[0], '');
        plain = http.createServer(async (req, res) => {
            if (req.url === '/') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(unfoldedHtml); }
            const r = await fetch(t.base + req.url);
            res.writeHead(r.status, { 'content-type': r.headers.get('content-type') || 'application/octet-stream' });
            res.end(Buffer.from(await r.arrayBuffer()));
        });
        await new Promise((ok) => plain.listen(0, '127.0.0.1', ok));
        const folded = `${t.base}/`, unfolded = `http://127.0.0.1:${plain.address().port}/`;
        b = await chrome.start();
        // Both pages are measured against a warm server. Its first requests are slow (12-30: each shared file 0.5 to 1.4 s,
        // then 20 to 50 ms), so the page measured first was drawn in pieces as its files came, and the hero shifted as the
        // late ones landed: 0.076 at 390 px with the CI runner's fonts (DejaVu), for the unfolded page measured first as for
        // the folded one, and 0 for either measured second. That shift was the cold server's, not the fold's. One visit to
        // each first, in contexts of their own (no place kept, no cache shared).
        for (const url of [folded, unfolded]) {
            const w = await h.openPage(b, await b.newContext(), { width: 390, height: 844, block: ['https://*'] });
            try { await w.goto(url, { maxMs: 20000 }); } finally { await w.close(); }
        }

        for (const width of [390, 768, 1280]) {
            const where = `${width}px`, height = width < 700 ? 844 : 900;
            const tab = async () => {
                const p = await h.openPage(b, await b.newContext(), { width, height, block: ['https://*'] });
                if (width < 700) await p.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
                // Scrollbars take no room, as on a phone. A page the browser draws before the rest of its HTML has come
                // (a loaded machine: the CI runner, 01-01) is shorter than the window, so its scrollbar comes later and moves
                // the whole column 5 px: 0.006 at 1280 on whichever page was drawn early, the folded one there (0 unfolded).
                // That shift is the early draw's, not the fold's; the fold's own still shows on every load.
                await p.send('Emulation.setScrollbarsHidden', { hidden: true });
                await p.send('Page.addScriptToEvaluateOnNewDocument', { source: WATCH });
                return p;
            };
            // Load, then a hard swipe to the bottom at 6000 px/s (as Shared's and Network's tests do).
            const visit = async (p, to) => {
                await p.goto(to, { maxMs: 20000 });
                const loaded = await p.evaluate(STATE);
                await p.evaluate(SAMPLE);
                const total = await p.evaluate('document.documentElement.scrollHeight');
                await p.send('Input.synthesizeScrollGesture', { x: Math.round(width / 2), y: Math.round(height * 0.7), yDistance: -total, speed: 6000 }, 30000);
                await p.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
                const swipe = await p.evaluate('(() => { window.__sampling = false; return { seen: window.__seen, frames: window.__frames, y: scrollY }; })()');
                return { loaded, swipe, after: await p.evaluate(STATE) };
            };
            const p = await tab();
            try {
                const { loaded: s, swipe, after } = await visit(p, folded);
                assert.equal(s.folding, true, `${where}: a fresh visit folds`);
                assert.ok(s.cards.length === 14 && s.cards[0].top > s.vh, `${where}: no card is on the first screen (first at ${Math.round(s.cards[0].top)})`);
                const far = s.cards.filter((c) => c.top > s.vh * 2.2);
                assert.ok(far.length >= 3, `${where}: cards are far below the first screen (${far.length})`);
                for (const c of far) assert.ok(!c.open && !c.shown, `${where}: ${c.name}, far below, is folded (top ${Math.round(c.top)})`);
                for (const c of s.cards.filter((x) => x.top < s.vh)) assert.ok(c.open && c.shown, `${where}: ${c.name} on the screen is open`);
                assert.equal(s.wide, false, `${where}: no sideways scroll`);
                assert.ok(swipe.frames >= 5 && swipe.y > 1000, `${where}: the swipe ran (${swipe.frames} frames, at ${swipe.y})`);
                assert.ok(swipeOk(swipe), `${where}: a hard swipe shows a folded card in two frames at most: ${swipe.seen}`);
                assert.ok(allOpen(after), `${where}: every card passed is open`);
                assert.equal(after.wide, false, `${where}: no sideways scroll once open`);

                const q = await tab();
                let off;
                try { await q.goto(unfolded, { maxMs: 20000 }); off = await q.evaluate(STATE); } finally { await q.close(); }
                assert.equal(off.folding, false);
                assert.ok(s.cls <= off.cls + 0.005, `${where}: layout shift at the load ${s.cls} folded, ${off.cls} unfolded`);

                // The next visit takes the places the cards took open at this width; a reload is never folded.
                const { loaded: next, swipe: swipe2 } = await visit(p, folded);
                const kept = (next.kept || {})[`w${width}`] || {};
                assert.ok(next.folding && Object.keys(kept).filter((k) => k.startsWith('post-')).length >= 8, `${where}: the cards' places are kept (${Object.keys(kept)})`);
                for (const c of next.cards.filter((x) => !x.open && kept[x.name])) assert.ok(Math.abs(c.bottom - c.top - kept[c.name][0]) <= 1, `${where}: folded again, ${c.name} takes its place (${Math.round(c.bottom - c.top)}, ${kept[c.name][0]})`);
                assert.ok(swipeOk(swipe2), `${where}: the next visit's swipe shows no folded card either: ${swipe2.seen}`);
                await p.send('Page.reload');
                await h.eventually(async () => assert.equal(await p.evaluate('document.readyState'), 'complete'), { timeout: 15000 });
                assert.ok(allOpen(await p.evaluate(STATE)), `${where}: a reload is not folded`);
                console.log(`home-fold-chrome ${where}: ok (folded at load: ${s.cards.filter((x) => !x.open).length} of 14; swipe ${swipe.frames} frames, ${framesWith(swipe)} with a folded card; shift at load ${s.cls} vs ${off.cls})`);
            } finally { await p.close(); }
        }

        // Everything opens at once: an #anchor in the page, Tab, and a tab of the home that Boost swaps in without a load
        // (public/js/blog-index.js).
        const p = await h.openPage(b, await b.newContext(), { width: 1280, height: 900, block: ['https://*'] });
        try {
            const fresh = async () => { await p.goto(folded, { maxMs: 20000 }); const s = await p.evaluate(STATE); assert.ok(s.folding && !allOpen(s), 'a fresh visit folds'); };
            await fresh();
            await p.evaluate("location.hash = 'posts'");
            await h.eventually(async () => assert.ok(allOpen(await p.evaluate(STATE)), 'a jump to #posts opens every card'), { timeout: 4000 });
            await fresh();
            await p.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
            await p.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
            await h.eventually(async () => assert.ok(allOpen(await p.evaluate(STATE)), 'Tab opens every card'), { timeout: 4000 });
            // A tab clicked: Boost swaps it in (its cards open at once) or, as on Shared 4.587.0 whose fold adds ov-fold.js to
            // the page and so to the scripts Boost compares, loads it fresh (folded again, nothing folded on the screen).
            await fresh();
            await p.evaluate("window.__mark = 'same page'");
            await chrome.click(p, { css: '.bh-tabs a', text: 'Devblog' });
            const swapped = await h.eventually(async () => {
                const s = await p.evaluate(STATE);
                assert.equal(s.search, '?tab=devblog');
                assert.equal(s.cards.length, 14);
                if (s.mark) assert.ok(allOpen(s), 'the swapped-in tab\'s cards are open');
                else assert.ok(s.cards.every((c) => (c.open && c.shown) || c.top >= s.vh || c.bottom <= 0), 'no folded card on the screen');
                return Boolean(s.mark);
            }, { timeout: 8000 });
            // The cards of a swapped-in page are new blocks nothing watches: Boost's load event opens them all.
            await fresh();
            await p.evaluate("document.dispatchEvent(new CustomEvent('ov:boost:load', { bubbles: true }))");
            assert.ok(allOpen(await p.evaluate(STATE)), 'Boost\'s load event opens every card');
            console.log(`home-fold-chrome anchor, Tab, Boost: ok (the tab was ${swapped ? 'swapped in' : 'loaded'})`);
        } finally { await p.close(); }
    } finally {
        if (b) await b.close();
        if (plain) plain.close();
        await t.close();
    }
    console.log('home-fold-chrome: ok');
    process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
