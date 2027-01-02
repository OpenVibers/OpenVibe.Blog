'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const chrome = require('openvibe-shared/browser-harness');
const { boot, check, done } = require('./helpers/boot');

require('./helpers/chrome').needChrome('editor-address-chrome'); // OV_SKIP_BROWSER=1 skips, OV_REQUIRE_BROWSER=1 needs a Chrome

(async () => {
    const t = await boot();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'blog-address-chrome-'));
    let browser;
    try {
        const handle = 'address-' + 'long-'.repeat(6) + 'xy'; // 40-character handle
        const initial = 'article-' + 'abcdefghij-'.repeat(6) + 'finish'; // 80-character slug
        const person = t.network.addUser('addresstest');
        const _csrf = t.csrf(person);
        const started = await t.get('/write/start', { as: person, form: { _csrf, handle, title: 'Address test' } });
        assert.equal(started.status, 303);
        const made = await t.get(`/write/@${handle}/new`, { as: person, form: { _csrf, title: 'Match this title', slug: initial, body: 'Address fixture.' } });
        assert.equal(made.status, 303);
        const editorUrl = t.base + made.headers.get('location').split('?')[0];
        const prefix = `/@${handle}/`;
        const address = 'openvibe.blog' + prefix;
        browser = await chrome.launch({ tmpDir: tmp, args: ['--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
        console.log('  ' + browser.version);

        // The four width/scheme combinations are independent pages in one browser: run them together
        // instead of paying each page's load (the first one also pays the apps' first-load asset cost).
        const combos = [];
        for (const width of [390, 1280]) for (const colorScheme of ['light', 'dark']) combos.push([width, colorScheme]);
        await Promise.all(combos.map(async ([width, colorScheme]) => {
            await check(`Address fits, reads, and updates at ${width} px in ${colorScheme} mode`, async () => {
                const ctx = await browser.newContext();
                try {
                    const page = await chrome.openPage(browser, ctx, { width, height: width === 390 ? 844 : 900 });
                    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: colorScheme }] });
                    await page.send('Page.addScriptToEvaluateOnNewDocument', {
                        source: "localStorage.setItem('ov_display', JSON.stringify({ scheme: 'auto', seasonal: 'off', at: Date.now() }));",
                    });
                    await page.send('Network.setCookie', { name: 'ov_token', value: t.network.userToken(person), url: t.base, httpOnly: true });
                    // The theme and the slug row are waited on below; the navigation needs to be loaded, not quiet for 600 ms.
                    await page.goto(editorUrl, { quietMs: 600 });
                    assert.equal(page.state.doc.status, 200);
                    const expectedTheme = colorScheme === 'light' ? 'cloud' : 'vibe';   // the everyday pair: seasons are off above, so no date decides this
                    await chrome.eventually(async () => assert.equal(await page.evaluate('document.documentElement.dataset.theme'), expectedTheme));
                    const fit = await page.evaluate(`(() => {
                        const input = document.querySelector('#slug');
                        const row = input.closest('.ed-slug');
                        const short = row.querySelector('.ed-slug-base-text');
                        const full = document.getElementById('ed-full-address');
                        const style = getComputedStyle(short);
                        return {
                            input: input.getBoundingClientRect().width, row: row.clientWidth, viewport: innerWidth,
                            document: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth,
                            full: full.clientWidth, fullScroll: full.scrollWidth, height: full.getBoundingClientRect().height, form: input.form.id,
                            value: input.value, label: input.labels[0].textContent, description: input.getAttribute('aria-describedby'),
                            prefix: short.parentElement.title, text: full.querySelector('[data-slug-address]').textContent,
                            ellipsisAtStart: style.textOverflow === 'ellipsis' && style.direction === 'rtl' && short.scrollWidth > short.clientWidth,
                        };
                    })()`);
                    assert.deepEqual([fit.value, fit.label, fit.description, fit.prefix, fit.text], [initial, 'Address', 'ed-full-address', prefix, address + initial]);
                    assert.ok(fit.input >= 160 && fit.input >= fit.row * .6 - .5, JSON.stringify(fit));
                    assert.ok(fit.ellipsisAtStart, JSON.stringify(fit));
                    assert.ok(fit.height > 0 && fit.fullScroll === fit.full, 'the full address is visible and wraps instead of clipping');
                    assert.equal(fit.viewport, width, 'the requested viewport is active');
                    assert.equal(fit.scroll, fit.document, 'no horizontal page scroll (excluding the vertical scrollbar)');
                    assert.equal(fit.form, 'post-form');
                    console.log(`    ${colorScheme} ${width}px: input ${fit.input.toFixed(1)}px of ${fit.row}px, full address fits ${fit.full}px`);

                    const edit = async (text) => {
                        await page.evaluate("(() => { const input = document.getElementById('slug'); input.focus(); input.select(); })()");
                        await page.send('Input.insertText', { text });
                    };
                    const current = () => page.evaluate("document.querySelector('[data-slug-address]').textContent");
                    await edit('updated-address');
                    assert.equal(await current(), address + 'updated-address');
                    assert.equal(await page.evaluate('document.activeElement.id'), 'slug');
                    await edit('<b>plain</b>');
                    assert.equal(await current(), address + '<b>plain</b>');
                    assert.equal(await page.evaluate("document.querySelector('[data-slug-address]').children.length"), 0, 'preview is plain text, never markup or a link');
                    await page.evaluate("document.querySelector('[data-slug-match]').click()");
                    assert.equal(await page.evaluate("document.getElementById('slug').value"), 'match-this-title');
                    assert.equal(await current(), address + 'match-this-title');
                    assert.equal(await page.evaluate('document.activeElement.id'), 'slug', 'matching the title keeps focus on the Address field');
                    await page.close();
                } finally { await ctx.dispose(); }
            });
        }));
    } finally {
        if (browser) await browser.close();
        fs.rmSync(tmp, { recursive: true, force: true });
        await t.close();
    }
    done();
})().catch((err) => { console.error(err); process.exitCode = 1; });
