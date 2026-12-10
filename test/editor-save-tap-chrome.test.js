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
    const browser = await playwright.chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
    try {
        const home = await t.get('/write', { as: eve });
        await t.get('/write/start', { as: eve, form: { _csrf: csrfOf(home.text), handle: 'eve', title: 'Eve' } });
        const form = await t.get('/write/@eve/new', { as: eve });
        const made = await t.get('/write/@eve/new', { as: eve, form: { _csrf: csrfOf(form.text), title: 'First title', body: 'Hello there.' } });
        const postId = /\/write\/posts\/(pst_[0-9A-Z]+)/.exec(made.headers.get('location') || '')[1];

        const sizes = [
            ['a phone, by a tap', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }],
            ['a computer, by a click', { viewport: { width: 1440, height: 1000 } }],
        ];
        for (const [label, opts] of sizes) {
            await check(`Save changes saves the edit on ${label}, and the save bar holds still when the title loses the focus`, async () => {
                const ctx = await browser.newContext(opts);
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

        await check('on a phone the save bar is one row, and an empty Picture block asks for a picture (UI notes #459, #457)', async () => {
            const ctx = await browser.newContext(sizes[0][1]);
            await ctx.addCookies([{ name: 'ov_token', value: t.network.userToken(eve), url: t.base }]);
            const page = await ctx.newPage();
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
            const choice = page.locator('[data-ov-choice]', { hasText: 'Picture' }).first();
            await choice.waitFor({ timeout: 5000 });
            await choice.click();
            const preview = page.locator('[data-ov-preview]');
            await page.waitForTimeout(700);
            const words = (await preview.textContent()) || '';
            assert.match(words, /Find a picture or paste a Media id/, words);
            assert.doesNotMatch(words, /no longer available/, 'nothing is missing yet: nothing was picked');
            await ctx.close();
        });
    } finally {
        await browser.close();
        await t.close();
    }
    done();
})();
