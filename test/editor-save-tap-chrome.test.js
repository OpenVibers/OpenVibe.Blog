'use strict';
/**
 * Save changes saves at every width (UI note #460, 12-10: at 390 px a tap on Save changes did nothing). The shared app
 * bar steps aside for the keyboard while a field has the focus (html.ov-typing sets --ovnav-appbar-h to 0); the tap
 * blurred the title, the bar came back and the sticky save bar jumped 58 px under the finger, so the click landed on
 * the form and nothing was sent. In real Chrome: edit the title, press Save, and the edit is a new revision, on a
 * phone (a tap) and on a computer (a click); and the save bar does not move when the field loses the focus. On a phone
 * the save bar is one row (#459), and an empty media block asks for its media instead of calling it missing (#457).
 *
 *   node test/editor-save-tap-chrome.test.js
 */
const assert = require('assert');
const fs = require('fs');
const { boot, check, done } = require('./helpers/boot');

let playwright = null;
try { playwright = require('playwright'); } catch {
    try { playwright = require(process.env.PLAYWRIGHT_MODULE || '/home/workstation/openvibe/work/OpenVibe.Games/node_modules/playwright'); } catch { playwright = null; }
}
const CHROME = process.env.CHROME_BIN || '/usr/bin/google-chrome';
if (process.env.OV_SKIP_BROWSER === '1' || !playwright || !fs.existsSync(CHROME)) {
    console.log('editor-save-tap-chrome: skipped (no Chrome; set CHROME_BIN)');
    process.exit(0);
}

(async () => {
    const t = await boot();
    const eve = t.network.addUser('eve');
    const csrfOf = (html) => (/name="_csrf" value="([^"]+)"/.exec(html) || [])[1];
    const fixture = { mediaId: 'med_01J8ZQ4X3M000000000000000A', url: t.base + '/fixture-image.svg', provider: 'commons',
        title: 'Workbench', alt: 'A synthetic workbench', caption: 'Workshop', credit: 'Fixture, CC BY-SA' };
    t.media.objects.set(fixture.mediaId, 'ready');
    const localOnly = async (ctx) => ctx.route('**/*', (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(t.base).origin) return route.abort();
        if (url.pathname === '/write/find-images') return route.fulfill({ json: { items: [fixture] } });
        if (url.pathname === '/fixture-image.svg') return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="32"/>' });
        return route.continue();
    });
    const browser = await playwright.chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
    try {
        const home = await t.get('/write', { as: eve });
        await t.get('/write/start', { as: eve, form: { _csrf: csrfOf(home.text), handle: 'eve', title: 'Eve' } });
        const form = await t.get('/write/@eve/new', { as: eve });
        const made = await t.get('/write/@eve/new', { as: eve, form: { _csrf: csrfOf(form.text), title: 'First title', body: 'Hello there.' } });
        const postId = /\/write\/posts\/(pst_[0-9A-Z]+)/.exec(made.headers.get('location') || '')[1];

        const sizes = [
            ['a phone, by a tap', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }],
            ['a computer, by a click', { viewport: { width: 1280, height: 900 } }],
        ];
        for (const [label, opts] of sizes) {
            await check(`Save changes saves the edit on ${label}, and the save bar holds still when the title loses the focus`, async () => {
                const ctx = await browser.newContext(opts);
                await localOnly(ctx);
                await ctx.addCookies([{ name: 'ov_token', value: t.network.userToken(eve), url: t.base }]);
                const page = await ctx.newPage();
                await page.goto(`${t.base}/write/posts/${postId}`, { waitUntil: 'load' });
                const save = page.locator('.ed-save .ed-primary');
                const title = page.locator('input[name="title"]').first();
                await title.fill(`Edited on ${label}`);
                const typing = await save.boundingBox();
                await page.evaluate(() => document.activeElement && document.activeElement.blur());
                const after = await save.boundingBox();
                assert.strictEqual(Math.round(after.y), Math.round(typing.y), `the save bar moved ${Math.round(after.y - typing.y)} px when the field lost the focus`);
                await title.focus();
                if (opts.hasTouch) await save.tap(); else await save.click();
                await page.waitForURL(/[?&]saved=/, { timeout: 10000 });
                const r = await t.get(`/write/posts/${postId}`, { as: eve });
                assert.ok(r.text.includes(`Edited on ${label}`), 'the edit was saved');
                await ctx.close();
            });
        }

        for (const [label, opts] of sizes) for (const skin of ['paper', 'vibe']) {
            const ctx = await browser.newContext({ ...opts, colorScheme: skin === 'paper' ? 'light' : 'dark' });
            await localOnly(ctx);
            await ctx.addCookies([{ name: 'ov_token', value: t.network.userToken(eve), url: t.base }]);
            try {
                const page = await ctx.newPage();
                await page.goto(`${t.base}/write/posts/${postId}?ov-try=${skin}`, { waitUntil: 'load' });
                const body = page.locator('#body');
                await check(`the writing area stays clear on ${label}, ${skin}`, async () => {
                    const geometry = await body.evaluate((el) => {
                        el.focus({ preventScroll: true });
                        window.scrollTo(0, scrollY + el.getBoundingClientRect().top - innerHeight + 120);
                        const text = el.getBoundingClientRect(), save = document.querySelector('.ed-save').getBoundingClientRect();
                        return { textTop: text.top, textBottom: text.bottom, saveTop: save.top, width: document.documentElement.scrollWidth };
                    });
                    assert.ok(geometry.textTop < opts.viewport.height && geometry.textBottom > opts.viewport.height, 'writing straddles viewport edge');
                    assert.ok(geometry.saveTop >= geometry.textBottom, 'Save must not sit on top of the writing');
                    assert.strictEqual(geometry.width, opts.viewport.width);
                });
                await check(`choosing a Commons picture previews that image before save on ${label}, ${skin}`, async () => {
                    assert.strictEqual(await page.locator('html').getAttribute('data-ov-trying'), skin);
                    await body.fill('Normal body edit.\n/picture');
                    await page.locator('[data-ov-choice]').filter({ hasText: 'Picture' }).first().click();
                    assert.match(await page.locator('[data-ov-preview]').innerText(), /Find a picture or paste a Media id/);
                    await page.locator('[data-ov-search]').click();
                    await page.locator('[data-ov-searchform] input').fill('workbench');
                    await page.locator('[data-ov-searchgo]').click();
                    const pick = page.locator('[data-ov-pick]').first();
                    if (opts.hasTouch) await pick.tap(); else { await pick.focus(); await page.keyboard.press('Enter'); }
                    assert.strictEqual((await body.inputValue()).split(fixture.mediaId).length, 2, 'one editable figure');
                    const picture = page.locator('[data-ov-preview] img');
                    assert.strictEqual(await picture.count(), 1, 'selected result is visible in preview, not just a search thumbnail');
                    await picture.evaluate(img => img.decode());
                    assert.strictEqual(await picture.getAttribute('src'), fixture.url);
                    assert.strictEqual(await picture.getAttribute('alt'), fixture.alt);
                    assert.match(await page.locator('[data-ov-preview]').innerText(), /Workshop.*Fixture, CC BY-SA/s);
                    await page.getByRole('button', { name: 'Close preview' }).click();
                    assert.strictEqual(await body.evaluate(el => el === document.activeElement), true);
                    const save = page.locator('.ed-save .ed-primary');
                    if (opts.hasTouch) await save.tap(); else await save.click();
                    await page.waitForURL(/[?&]saved=/, { timeout: 10000 });
                    assert.match(await body.inputValue(), /Normal body edit/);
                    const saved = await t.get(`/write/posts/${postId}/preview`, { as: eve });
                    assert.strictEqual(saved.status, 200);
                    assert.ok(saved.text.includes('/o/' + fixture.mediaId), 'saved preview resolves the chosen Media object');
                });
            } finally { await ctx.close(); }
        }

        for (const [label, opts] of sizes) {
            await check(`Enter on a button of an empty Picture form does what the button says, and leaves the draft alone, on ${label}`, async () => {
                const ctx = await browser.newContext(opts);
                await localOnly(ctx);
                await ctx.addCookies([{ name: 'ov_token', value: t.network.userToken(eve), url: t.base }]);
                const page = await ctx.newPage();
                await page.goto(`${t.base}/write/posts/${postId}`, { waitUntil: 'load' });
                const body = page.locator('#body');
                await body.fill('Kept as typed.\n/picture');
                await page.locator('[data-ov-choice]').filter({ hasText: 'Picture' }).first().click();
                const before = await body.inputValue();
                await page.locator('[data-ov-search]').focus();
                await page.keyboard.press('Enter');
                assert.strictEqual(await body.inputValue(), before, 'Enter on Find a picture changes nothing in the draft');
                assert.doesNotMatch(await body.inputValue(), /:::figure/, 'no empty figure was inserted');
                await page.locator('[data-ov-searchform] input[name="q"]').waitFor({ timeout: 5000 });
                // Enter in a field of the form still inserts the block, as before.
                await page.locator('[data-ov-close]').click();
                await body.fill('Kept as typed.\n/picture');
                await page.locator('[data-ov-choice]').filter({ hasText: 'Picture' }).first().click();
                await page.locator('[data-ov-form] input[name="src"]').fill(fixture.mediaId);
                await page.keyboard.press('Enter');
                assert.strictEqual((await body.inputValue()).split(fixture.mediaId).length, 2, 'Enter in the Media id field inserts one figure');
                assert.strictEqual(await page.locator('[data-ov-form]').count(), 0, 'and closes the form');
                await ctx.close();
            });
        }

        await check('on a phone the save bar is one row, and an empty Picture block asks for a picture (UI notes #459, #457)', async () => {
            const ctx = await browser.newContext(sizes[0][1]);
            await localOnly(ctx);
            await ctx.addCookies([{ name: 'ov_token', value: t.network.userToken(eve), url: t.base }]);
            const page = await ctx.newPage();
            // The page's timers run on a clock the test moves on, so "later" needs no sleep.
            await page.clock.install();
            await page.goto(`${t.base}/write/posts/${postId}`, { waitUntil: 'load' });
            const note = await page.locator('.ed-save-note').boundingBox();
            const button = await page.locator('.ed-save .ed-primary').boundingBox();
            assert.ok(Math.abs((note.y + note.height / 2) - (button.y + button.height / 2)) < 4, `the note and the button share one row (note y ${Math.round(note.y)}, button y ${Math.round(button.y)})`);
            assert.ok(button.height >= 44, 'the button stays a full tap target');
            assert.strictEqual(await page.evaluate(() => document.documentElement.scrollWidth), 390, 'no sideways scroll');
            const body = page.locator('textarea[name="body"]');
            await body.click();
            await page.keyboard.press('End');
            await page.keyboard.type('\n/picture');
            await page.clock.runFor(200);
            const choice = page.locator('[data-ov-choice]', { hasText: 'Picture' }).first();
            await choice.waitFor({ timeout: 5000 });
            await choice.click();
            const preview = page.locator('[data-ov-preview]');
            await page.clock.runFor(700);
            const words = (await preview.textContent()) || '';
            assert.match(words, /Find a picture or paste a Media id/, words);
            assert.doesNotMatch(words, /no longer available/, 'nothing is missing yet: nothing was picked');
            // Clear a populated field while its earlier preview is still on the wire.
            let started, release;
            const sent = new Promise(resolve => { started = resolve; });
            const gated = new Promise(resolve => { release = resolve; });
            await page.route('**/write/preview', async route => {
                started();
                await gated;
                await route.fulfill({ json: { html: '<p>This media is no longer available.</p>' } });
            });
            const source = page.locator('[data-ov-form] input[name="src"]');
            await source.fill(fixture.mediaId);
            await page.clock.runFor(400);
            await sent;
            await source.fill('');
            const arrived = page.waitForResponse(r => new URL(r.url()).pathname === '/write/preview');
            release();
            await (await arrived).finished();
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            assert.match(await preview.innerText(), /Find a picture or paste a Media id/, 'a late answer cannot turn a cleared picture into an error');
            await ctx.close();
        });
    } finally {
        await browser.close();
        await t.close();
    }
    done();
})();
