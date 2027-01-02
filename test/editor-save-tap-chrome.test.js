'use strict';
/**
 * Save changes saves at every width (UI note #460, 12-10: at 390 px a tap on Save changes did nothing). The shared app
 * bar steps aside for the keyboard while a field has the focus (html.ov-typing sets --ovnav-appbar-h to 0); the tap
 * blurred the title, the bar came back and the sticky save bar jumped 58 px under the finger, so the click landed on
 * the form and nothing was sent. In real Chrome: edit the title, press Save, and the edit is a new revision, on a
 * phone (a tap) and on a computer (a click); and the save bar does not move when the field loses the focus. On a phone
 * the save bar is one row (#459), and an empty media block asks for its media instead of calling it missing (#457).
 *
 * Skipped (exit 0) without Chrome, or with OV_SKIP_BROWSER=1; OV_REQUIRE_BROWSER=1 makes a missing Chrome an error.
 *
 *   node test/editor-save-tap-chrome.test.js
 */
const assert = require('assert');
const c = require('./helpers/chrome');
c.needChrome('editor-save-tap-chrome');
const { boot, check, done } = require('./helpers/boot');

(async () => {
    const t = await boot();
    const eve = t.network.addUser('eve');
    const csrfOf = (html) => (/name="_csrf" value="([^"]+)"/.exec(html) || [])[1];
    const fixture = { mediaId: 'med_01J8ZQ4X3M000000000000000A', url: t.base + '/fixture-image.svg', provider: 'commons',
        title: 'Workbench', alt: 'A synthetic workbench', caption: 'Workshop', credit: 'Fixture, CC BY-SA' };
    t.media.objects.set(fixture.mediaId, 'ready');
    const browser = await c.start(); // reaches nothing but this machine
    // The editor of the post, signed in as eve, with the picture search and its image answered here.
    const editor = async (opts, query = '') => {
        const p = await c.open(browser, t.base, { ...opts, token: t.network.userToken(eve) });
        await c.route(p, '/write/find-images', () => ({ json: { items: [fixture] } }));
        await c.route(p, '/fixture-image.svg', () => ({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="32"/>' }));
        await p.goto(`${t.base}/write/posts/${postId}${query}`);
        return p;
    };
    // The saved page has loaded (its URL alone changes before its fields are there).
    const savedHere = (p) => c.until(p, "/[?&]saved=/.test(location.search) && document.readyState === 'complete'", { why: 'the page came back saved' });
    const bodyValue = (p) => p.evaluate("document.querySelector('#body').value");
    const PICTURE = { css: '[data-ov-choice]', text: 'Picture' };
    // The text is the network's writing surface (openvibe-shared ov-write); its textarea is the hidden source. Words are
    // typed in the surface, and a block's form opens from Insert a block (the surface's own "/" writes a block as text).
    const SURFACE = '.ov-editor [role="textbox"]';
    // As c.type did in the textarea: the words typed over everything that was there.
    const write = async (p, text, finger) => {
        await c.press(p, SURFACE, { touch: finger });
        await p.evaluate(`getSelection().selectAllChildren(document.querySelector(${JSON.stringify(SURFACE)}))`);
        await c.insert(p, text);
    };
    const pictureForm = async (p, finger) => { await c.press(p, '[data-ov-insert]', { touch: finger }); await c.press(p, PICTURE, { touch: finger }); };
    const textOf = (p, sel) => p.evaluate(`(document.querySelector(${JSON.stringify(sel)}) || {}).innerText || ''`);
    const eventuallyText = (p, sel, re) => c.until(p, `${re}.test((document.querySelector(${JSON.stringify(sel)}) || {}).innerText || '')`, { why: `${sel} says ${re}` });

    let postId;
    try {
        const home = await t.get('/write', { as: eve });
        await t.get('/write/start', { as: eve, form: { _csrf: csrfOf(home.text), handle: 'eve', title: 'Eve' } });
        const form = await t.get('/write/@eve/new', { as: eve });
        const made = await t.get('/write/@eve/new', { as: eve, form: { _csrf: csrfOf(form.text), title: 'First title', body: 'Hello there.' } });
        postId = /\/write\/posts\/(pst_[0-9A-Z]+)/.exec(made.headers.get('location') || '')[1];

        // A phone width is a touch screen with a phone's viewport (openvibe-shared/browser-harness openPage).
        const sizes = [
            ['a phone, by a tap', { width: 390, height: 844, touch: true }],
            ['a computer, by a click', { width: 1280, height: 900, touch: false }],
        ];
        for (const [label, opts] of sizes) {
            await check(`Save changes saves the edit on ${label}, and the save bar holds still when the title loses the focus`, async () => {
                const p = await editor(opts);
                try {
                    const save = '.ed-save .ed-primary';
                    await c.type(p, 'input[name="title"]', `Edited on ${label}`, { touch: opts.touch });
                    const typing = await c.box(p, save);
                    await p.evaluate('document.activeElement && document.activeElement.blur()');
                    const after = await c.box(p, save);
                    assert.strictEqual(Math.round(after.y), Math.round(typing.y), `the save bar moved ${Math.round(after.y - typing.y)} px when the field lost the focus`);
                    await p.evaluate("document.querySelector('input[name=\"title\"]').focus()");
                    await c.press(p, save, { touch: opts.touch });
                    await savedHere(p);
                    const r = await t.get(`/write/posts/${postId}`, { as: eve });
                    assert.ok(r.text.includes(`Edited on ${label}`), 'the edit was saved');
                } finally { await p.close(); }
            });
        }

        for (const [label, opts] of sizes) for (const skin of ['paper', 'vibe']) {
            const p = await editor({ ...opts, scheme: skin === 'paper' ? 'light' : 'dark' }, `?ov-try=${skin}`);
            try {
                await check(`the writing area stays clear on ${label}, ${skin}`, async () => {
                    const geometry = await p.evaluate(`(() => {
                        const el = document.querySelector('.ov-editor .ovw');
                        el.focus({ preventScroll: true });
                        window.scrollTo(0, scrollY + el.getBoundingClientRect().top - innerHeight + 120);
                        const text = el.getBoundingClientRect(), save = document.querySelector('.ed-save').getBoundingClientRect();
                        const root = document.documentElement;
                        return { textTop: text.top, textBottom: text.bottom, saveTop: save.top, width: root.scrollWidth, room: root.clientWidth };
                    })()`);
                    assert.ok(geometry.textTop < opts.height && geometry.textBottom > opts.height, 'writing straddles viewport edge');
                    assert.ok(geometry.saveTop >= geometry.textBottom, 'Save must not sit on top of the writing');
                    // No sideways scroll: the page is as wide as the room beside a desktop scrollbar (a phone's overlays).
                    assert.ok(geometry.room <= opts.width && geometry.room >= opts.width - 20, `the page has the window's width (${geometry.room} of ${opts.width} px)`);
                    assert.strictEqual(geometry.width, geometry.room, 'no sideways scroll');
                });
                await check(`choosing a Commons picture previews that image before save on ${label}, ${skin}`, async () => {
                    assert.strictEqual(await p.evaluate("document.documentElement.getAttribute('data-ov-trying')"), skin);
                    await write(p, 'Normal body edit.', opts.touch);
                    await pictureForm(p, opts.touch);
                    await eventuallyText(p, '[data-ov-preview]', /Find a picture or paste a Media id/);
                    await c.click(p, '[data-ov-search]');
                    await c.type(p, '[data-ov-searchform] input', 'workbench');
                    await c.click(p, '[data-ov-searchgo]');
                    if (opts.touch) await c.tap(p, '[data-ov-pick]');
                    else {
                        await c.until(p, "document.querySelector('[data-ov-pick]')", { why: 'a search result' });
                        await p.evaluate("document.querySelector('[data-ov-pick]').focus()");
                        await c.key(p, 'Enter');
                    }
                    assert.strictEqual((await bodyValue(p)).split(fixture.mediaId).length, 2, 'one editable figure');
                    const count = await p.evaluate("document.querySelectorAll('[data-ov-preview] img').length");
                    assert.strictEqual(count, 1, 'selected result is visible in preview, not just a search thumbnail');
                    const picture = await p.evaluate(`(async () => { const img = document.querySelector('[data-ov-preview] img');
                        await img.decode(); return { src: img.getAttribute('src'), alt: img.getAttribute('alt') }; })()`);
                    assert.strictEqual(picture.src, fixture.url);
                    assert.strictEqual(picture.alt, fixture.alt);
                    assert.match(await textOf(p, '[data-ov-preview]'), /Workshop.*Fixture, CC BY-SA/s);
                    await c.click(p, 'button[aria-label="Close preview"]');
                    assert.strictEqual(await p.evaluate(`document.querySelector(${JSON.stringify(SURFACE)}) === document.activeElement`), true, 'the writing has the focus again');
                    await c.press(p, '.ed-save .ed-primary', { touch: opts.touch });
                    await savedHere(p);
                    assert.match(await bodyValue(p), /Normal body edit/);
                    const saved = await t.get(`/write/posts/${postId}/preview`, { as: eve });
                    assert.strictEqual(saved.status, 200);
                    assert.ok(saved.text.includes('/o/' + fixture.mediaId), 'saved preview resolves the chosen Media object');
                });
            } finally { await p.close(); }
        }

        for (const [label, opts] of sizes) {
            await check(`Enter on a button of an empty Picture form does what the button says, and leaves the draft alone, on ${label}`, async () => {
                const p = await editor(opts);
                try {
                    await write(p, 'Kept as typed.', opts.touch);
                    await pictureForm(p, opts.touch);
                    const before = await bodyValue(p);
                    await c.until(p, "document.querySelector('[data-ov-search]')", { why: 'Find a picture' });
                    await p.evaluate("document.querySelector('[data-ov-search]').focus()");
                    await c.key(p, 'Enter');
                    assert.strictEqual(await bodyValue(p), before, 'Enter on Find a picture changes nothing in the draft');
                    assert.doesNotMatch(await bodyValue(p), /:::figure/, 'no empty figure was inserted');
                    await c.until(p, "document.querySelector('[data-ov-searchform] input[name=\"q\"]')", { timeout: 5000, why: 'the search opened' });
                    // Enter in a field of the form still inserts the block, as before.
                    await c.click(p, '[data-ov-close]');
                    await pictureForm(p, opts.touch);
                    await c.type(p, '[data-ov-form] input[name="src"]', fixture.mediaId);
                    await c.key(p, 'Enter');
                    assert.strictEqual((await bodyValue(p)).split(fixture.mediaId).length, 2, 'Enter in the Media id field inserts one figure');
                    assert.strictEqual(await p.evaluate("document.querySelectorAll('[data-ov-form]').length"), 0, 'and closes the form');
                } finally { await p.close(); }
            });
        }

        await check('on a phone the save bar is one row, and an empty Picture block asks for a picture (UI notes #459, #457)', async () => {
            const p = await editor(sizes[0][1]);
            try {
                const note = await c.box(p, '.ed-save-note');
                const button = await c.box(p, '.ed-save .ed-primary');
                assert.ok(Math.abs((note.y + note.height / 2) - (button.y + button.height / 2)) < 4, `the note and the button share one row (note y ${Math.round(note.y)}, button y ${Math.round(button.y)})`);
                assert.ok(button.height >= 44, 'the button stays a full tap target');
                assert.strictEqual(await p.evaluate('document.documentElement.scrollWidth'), 390, 'no sideways scroll');
                await c.tap(p, SURFACE);
                await c.tap(p, '[data-ov-insert]');
                await c.tap(p, PICTURE, { timeout: 5000 });
                const preview = '[data-ov-preview]';
                // "Later" is when the page has gone quiet: longer than the preview's 350 ms wait, nothing on the wire.
                await eventuallyText(p, preview, /Find a picture or paste a Media id/);
                await p.settle({ quietMs: 700, minMs: 0 });
                const words = await textOf(p, preview);
                assert.match(words, /Find a picture or paste a Media id/, words);
                assert.doesNotMatch(words, /no longer available/, 'nothing is missing yet: nothing was picked');
                // Clear a populated field while its earlier preview is still on the wire.
                let started, release;
                const sent = new Promise(resolve => { started = resolve; });
                const gated = new Promise(resolve => { release = resolve; });
                await c.route(p, '/write/preview', async ({ networkId }) => {
                    started(networkId);
                    await gated;
                    return { json: { html: '<p>This media is no longer available.</p>' } };
                });
                const source = '[data-ov-form] input[name="src"]';
                await c.type(p, source, fixture.mediaId, { touch: true });
                const wire = await Promise.race([sent, new Promise((_, no) => setTimeout(() => no(new Error('no preview was asked for')), 5000))]);
                await c.type(p, source, '', { touch: true });
                const arrived = c.finished(p, wire);
                release();
                await arrived;
                await p.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
                assert.match(await textOf(p, preview), /Find a picture or paste a Media id/, 'a late answer cannot turn a cleared picture into an error');
            } finally { await p.close(); }
        });
    } finally {
        await browser.close();
        await t.close();
    }
    done();
})();
