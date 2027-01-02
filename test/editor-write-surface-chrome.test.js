'use strict';
/**
 * The Blog's editor is the network's writing surface (openvibe-shared ov-write, 2027-01-02): a post looks like itself while
 * it is written. In real Chrome, at 390 (a finger) and 1280 (a mouse), dark and light, a post is written from nothing:
 * a heading, a sentence with bold, italic and a link, a list, a quote, a block from the surface's "/" menu (the registry of
 * /api/v1/blocks), and one from the Blog's own Insert a block form, at the caret. The heading is drawn large and the blocks
 * framed, the textarea keeps exactly what was typed (its input event fires, as draft saving listens to it), and Save draft
 * saves those words. Ask Vibe shortens a selected sentence through /write/@handle/ask and Ctrl+Z takes it back; a save
 * after someone else saved still says so (the 412 path). Nothing scrolls sideways and the editor's own buttons are 44 px.
 *
 * Skipped (exit 0) without Chrome, or with OV_SKIP_BROWSER=1; OV_REQUIRE_BROWSER=1 makes a missing Chrome an error.
 * OV_SHOTS=<dir> keeps a picture of each width and scheme.
 *
 *   node test/editor-write-surface-chrome.test.js
 */
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const c = require('./helpers/chrome');
c.needChrome('editor-write-surface-chrome');
const { boot, check, done } = require('./helpers/boot');

const RUN = 'run_01JAB2C3D4E5F6G7H8J9K0MNPQ';
const SURFACE = '.ov-editor [role="textbox"]';
const SHOTS = process.env.OV_SHOTS || '';

(async () => {
    // OpenVibe.AI, answered here: Ask Vibe's shorter sentence.
    const aiSrv = await new Promise((r) => { const s = http.createServer((req, res) => {
        req.resume(); req.on('end', () => {
            res.writeHead(req.method === 'POST' && req.url.startsWith('/api/v1/runs') ? 201 : 200, { 'content-type': 'application/json' });
            res.end(JSON.stringify(req.url.endsWith('/citations') ? { citations: [] } : { run: { id: RUN, status: 'succeeded', workflow: { key: 'blog.draft_post', version: 3 },
                provenance: { model: 'm-1' }, output: { title: 'x', dek: '', body_markdown: 'We left at seven.', tags: [], citations: [], gaps: [] } } }));
        });
    }).listen(0, '127.0.0.1', () => r(s)); });
    const t = await boot({ env: { OV_AI_INTERNAL_URL: `http://127.0.0.1:${aiSrv.address().port}` } });
    const ann = t.network.addUser('ann', { display_name: 'Ann' });
    await t.get('/api/v1/blogs', { as: ann, json: {} });
    const browser = await c.start(); // reaches nothing but this machine
    const value = (p) => p.evaluate("document.querySelector('#body').value");
    const drawn = (p) => c.until(p, "window.OVWrite && OVWrite.get(document.querySelector('#body')) && document.querySelector('.ov-editor [role=\"textbox\"]')", { timeout: 30000, why: 'the writing surface is drawn (the form kit loads it once the page settles)' });
    const ctrl = async (p, k) => {
        for (const type of ['rawKeyDown', 'keyUp']) await p.send('Input.dispatchKeyEvent', { type, key: k, code: `Key${k.toUpperCase()}`, windowsVirtualKeyCode: k.toUpperCase().charCodeAt(0), modifiers: 2 });
    };
    // The caret at the end of the last line (as a click after the last word puts it), and the surface has read it.
    const caretAtEnd = async (p) => {
        await p.evaluate(`(() => { const s = getSelection(); s.selectAllChildren(document.querySelector(${JSON.stringify(SURFACE)}).lastElementChild); s.collapseToEnd(); })()`);
        await c.until(p, `(() => { const l = document.querySelector(${JSON.stringify(SURFACE)}).lastElementChild; return l.classList.contains('is-here'); })()`, { why: 'the caret is on the last line' });
    };
    const lines = async (p, list) => { for (const line of list) { if (line) await c.insert(p, line); await c.key(p, 'Enter'); } };
    const shot = async (p, name) => {
        if (!SHOTS) return;
        fs.mkdirSync(SHOTS, { recursive: true });
        const { data } = await p.send('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(data, 'base64'));
    };

    const PROSE = '## Before the rain\nWe left at **seven**, when the path was still *dry*. See [the map](https://openvibe.blog/@ann).\n- bread\n- cheese\n\n> The river was loud.\n';
    try {
        for (const [label, size] of [['a phone', { width: 390, height: 844, touch: true }], ['a computer', { width: 1280, height: 900, touch: false }]]) for (const scheme of ['light', 'dark']) {
            const p = await c.open(browser, t.base, { width: size.width, height: size.height, token: t.network.userToken(ann), scheme });
            try {
                // The Blog's theme is its own: light is the Paper skin, dark the Vibe one (as editor-save-tap-chrome does).
                await p.goto(`${t.base}/write/@ann/new?ov-try=${scheme === 'light' ? 'paper' : 'vibe'}`);
                await drawn(p);
                await check(`a post written from nothing on ${label}, ${scheme}, looks like itself and saves exactly what was typed`, async () => {
                    await p.evaluate("window.__inputs = 0; document.querySelector('#body').addEventListener('input', () => { window.__inputs += 1; })");
                    await c.type(p, '#title', `By the river (${size.width}, ${scheme})`, { touch: size.touch });
                    await c.press(p, SURFACE, { touch: size.touch });
                    await lines(p, ['## Before the rain', 'We left at **seven**, when the path was still *dry*. See [the map](https://openvibe.blog/@ann).', '- bread', 'cheese', '', '', '> The river was loud.']);
                    // Enter goes on with the list and the quote; an empty item ends the list, a second Enter leaves a line.
                    let text = await value(p);
                    assert.strictEqual(text.replace(/> $/, ''), PROSE, 'the textarea holds the Markdown as typed: ' + JSON.stringify(text));
                    if (/> $/.test(text)) { await c.key(p, 'Enter'); text = await value(p); }
                    assert.ok(await p.evaluate('window.__inputs') > 10, 'the textarea told its listeners of every change');

                    // The surface's "/" menu, with the Blog's registry: Callout is written from its example.
                    await c.insert(p, '/call');
                    await c.until(p, "[...document.querySelectorAll('.ovw-menu [role=option]')].some((o) => /Callout/.test(o.textContent))", { why: 'Callout from /api/v1/blocks' });
                    await c.key(p, 'Enter');
                    await c.insert(p, 'Bring a coat.');
                    assert.match(await value(p), /\n:::callout\{[^}]*\}\n[^\n]*Bring a coat\.[^\n]*\n:::/, 'the callout block, its words written over');
                    // The Blog's own form for a block goes in where the caret stands, as one step of the history.
                    await caretAtEnd(p);
                    const before = await value(p);
                    await c.press(p, '[data-ov-insert]', { touch: size.touch });
                    await c.press(p, { css: '[data-ov-choice]', text: 'Stat' }, { touch: size.touch });
                    await c.type(p, '[data-ov-form] input[name="value"]', '43', { touch: size.touch });
                    await c.type(p, '[data-ov-form] input[name="label"]', 'steps to the water', { touch: size.touch });
                    await c.press(p, '[data-ov-insertbtn]', { touch: size.touch });
                    await c.until(p, `document.querySelector('#body').value.includes(':::stat{')`, { why: 'the stat block' });
                    const after = await value(p);
                    assert.ok(after.startsWith(before) && /^\n:::stat\{value="43" label="steps to the water"\}:::\n$/.test(after.slice(before.length)), JSON.stringify(after.slice(before.length)));
                    assert.strictEqual(await p.evaluate(`document.activeElement === document.querySelector(${JSON.stringify(SURFACE)})`), true, 'the writing has the focus again');
                    await ctrl(p, 'z');
                    assert.strictEqual(await value(p), before, 'one undo takes the inserted block away');
                    await ctrl(p, 'y');
                    assert.strictEqual(await value(p), after, 'and redo puts it back');

                    // The look: a heading is drawn large, the blocks framed; nothing sticks out, no sideways scroll.
                    const look = await p.evaluate(`(() => {
                        const size = (sel) => { const n = document.querySelector(sel); return n ? parseFloat(getComputedStyle(n).fontSize) : 0; };
                        const form = document.querySelector('.post-form').getBoundingClientRect(), box = document.querySelector('.ov-editor .ovw').getBoundingClientRect();
                        const root = document.documentElement;
                        return { h2: size('.ovw-surf .ovw-h2'), p: size('.ovw-surf .ovw-p'), blocks: [...document.querySelectorAll('.ovw-surf .ovw-blk.is-start .ovw-bname')].map((n) => n.textContent),
                            strong: getComputedStyle(document.querySelector('.ovw-surf .ovw-p strong, .ovw-surf .ovw-p b')).fontWeight,
                            inside: box.left >= form.left - 0.5 && box.right <= form.right + 0.5, width: root.scrollWidth, room: root.clientWidth,
                            buttons: [...document.querySelectorAll('.ov-editor-bar button')].map((b) => b.getBoundingClientRect().height) };
                    })()`);
                    assert.ok(look.h2 >= look.p * 1.2, `the heading is large (${look.h2} px beside ${look.p} px)`);
                    assert.ok(Number(look.strong) >= 600, `bold is bold (${look.strong})`);
                    assert.ok(look.blocks.includes('callout'), `the callout is framed as a block (${look.blocks.join(', ')})`);
                    assert.ok(look.inside, 'the surface stays inside the form');
                    assert.strictEqual(look.width, look.room, 'no sideways scroll');
                    assert.ok(look.buttons.every((h) => h >= 44), `the editor's buttons are 44 px (${look.buttons.join(', ')})`);
                    await p.evaluate(`document.querySelector(${JSON.stringify(SURFACE)}).scrollIntoView({ block: 'start' }); scrollBy(0, -140)`);
                    await shot(p, `write-${size.width}-${scheme}`);

                    // Save draft sends exactly what was typed.
                    const sent = await value(p);
                    await c.press(p, '.ed-save .ed-primary', { touch: size.touch });
                    await c.until(p, "/\\/write\\/posts\\/pst_/.test(location.pathname) && document.readyState === 'complete'", { why: 'the draft was saved' });
                    const id = await p.evaluate("location.pathname.split('/').pop()");
                    const saved = await t.get(`/api/v1/posts/${id}`, { as: ann });
                    assert.strictEqual(saved.json().post.body, sent, 'the saved draft is the Markdown as typed');
                    await drawn(p);
                    await shot(p, `edit-${size.width}-${scheme}`);
                });
                if (scheme === 'light') await check(`Ask Vibe shortens a selected sentence on ${label}, and Ctrl+Z takes it back`, async () => {
                    const before = await value(p);
                    await c.press(p, SURFACE, { touch: size.touch });
                    await p.evaluate("getSelection().selectAllChildren([...document.querySelectorAll('.ovw-surf .ovw-p')].find((n) => n.textContent.startsWith('We left')))");
                    await c.until(p, "(() => { const b = document.querySelector('.ovw-bar'); return b && !b.hidden && b.querySelector('[data-do=\"correct\"]'); })()", { why: 'the bar, with Ask Vibe' });
                    await shot(p, `vibe-${size.width}`);
                    await c.press(p, '.ovw-bar button[data-do="shorter"]', { touch: size.touch });
                    await c.until(p, "document.querySelector('#body').value.includes('\\nWe left at seven.\\n')", { why: 'the shorter sentence' });
                    assert.strictEqual(await value(p), before.replace(/We left at \*\*seven\*\*[^\n]*/, 'We left at seven.'), 'only the selected words changed');
                    await ctrl(p, 'z');
                    assert.strictEqual(await value(p), before, 'one undo brings the words back');
                });
                if (size.width === 1280 && scheme === 'dark') await check('a block for a text not yet touched goes at its end; a save after someone else saved still says so, and saves nothing', async () => {
                    const id = await p.evaluate("location.pathname.split('/').pop()");
                    await p.evaluate("window.__inputs = 0; document.querySelector('#body').addEventListener('input', () => { window.__inputs += 1; })");
                    const untouched = await value(p);
                    await c.click(p, '[data-ov-insert]');
                    await c.click(p, { css: '[data-ov-choice]', text: 'Stat' });
                    await c.type(p, '[data-ov-form] input[name="value"]', '7');
                    await c.click(p, '[data-ov-insertbtn]');
                    assert.strictEqual(await value(p), `${untouched}:::stat{value="7"}:::\n`, 'at the end of the text');
                    assert.strictEqual(await p.evaluate('window.__inputs'), 1, 'and the textarea said so once');
                    const rev = (await t.get(`/api/v1/posts/${id}`, { as: ann })).json().post.revision;
                    const other = await t.get(`/api/v1/posts/${id}`, { as: ann, method: 'PATCH', json: { expected_revision: rev, body: 'Saved elsewhere.' } });
                    assert.ok(other.status < 300, other.text);
                    await caretAtEnd(p);
                    await c.insert(p, 'One more line.');
                    await c.press(p, '.ed-save .ed-primary');
                    await c.until(p, "/Someone saved revision/.test(document.body.innerText)", { why: 'the conflict is said' });
                    assert.strictEqual((await t.get(`/api/v1/posts/${id}`, { as: ann })).json().post.body, 'Saved elsewhere.');
                });
            } finally { await p.close(); }
        }
    } finally {
        await browser.close();
        await t.close();
        aiSrv.close();
    }
    done();
})();
