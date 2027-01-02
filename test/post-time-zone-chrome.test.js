'use strict';
// A post's date is the day and the time it first went out, for the person who reads it (the owner, 2027-01-02: a post of January 1,
// 7:05 PM said "January 2", the day in UTC). A real post page in Chrome in time zones on both sides of UTC: the label, the hover and
// the age chip name one moment, in the device's zone or in the one the person chose for OpenVibe; a later revision changes the label
// of neither; "Updated" is not said where both days are one for the reader; without script the server's words say UTC.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const h = require('openvibe-shared/browser-harness');
if (process.env.OV_SKIP_BROWSER === '1' || !h.findChrome()) { console.log('post-time-zone-chrome: skipped (no Chrome)'); process.exit(0); }
const { boot, check, done } = require('./helpers/boot');
const words = (ms, zone, o) => new Intl.DateTimeFormat('en-US', { timeZone: zone, ...o }).format(ms);

(async () => {
    const t = await boot({ entitlementCheck: async () => false });
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ov-post-zone-')), browser = await h.launch({ tmpDir });
    try {
        const writer = t.network.addUser('zonewriter');
        assert.equal((await t.get('/api/v1/blogs', { as: writer, json: {} })).status, 201);
        const post = (await t.get('/api/v1/blogs/zonewriter/posts', { as: writer, json: { title: 'One moment', body: 'Words.' } })).json().post;
        assert.equal((await t.get(`/api/v1/posts/${post.id}/publish`, { as: writer, json: {} })).status, 200);
        const at = `/@zonewriter/${post.slug}`;
        const first = Date.parse(/<time class="ov-ts" datetime="([^"]+)"/.exec((await t.get(at)).text)[1]);

        // A revision 20 hours later: the next day in UTC, the same day in some zones.
        t.clock.advance(20 * 3600 * 1000);
        assert.equal((await t.get(`/api/v1/posts/${post.id}`, { as: writer, method: 'PATCH', json: { expectedRevision: post.revision, body: 'Better words.' } })).status, 200);
        assert.equal((await t.get(`/api/v1/posts/${post.id}/publish`, { as: writer, json: {} })).status, 200);
        const second = first + 20 * 3600 * 1000;

        const read = async (zone, chosen) => {
            const ctx = await browser.newContext(), p = await h.openPage(browser, ctx, { width: 1280, height: 900 });
            await p.send('Emulation.setTimezoneOverride', { timezoneId: zone });
            await p.send('Emulation.setLocaleOverride', { locale: 'en-US' });
// As the theme menu keeps it (openvibe-shared/theme-loader.js, display.set).
            if (chosen) await p.send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('ov_display', ${JSON.stringify(JSON.stringify({ tz: chosen, clock: '24' }))}); } catch { /* */ }` });
            await p.goto(t.base + at, { maxMs: 8000 });
            const got = JSON.parse(await p.evaluate(`JSON.stringify((() => { const e = document.querySelector('time.ov-ts:not(.ov-ts-quiet)'), u = document.querySelector('.ov-ts-upd'); return { label: e.querySelector('.ov-ts-w').textContent, title: e.title, icon: !!e.querySelector('svg'), updated: u && !u.hidden && u.getClientRects().length ? u.querySelector('time').textContent : null }; })())`));
            await p.close(); return got;
        };
        const LONG = { dateStyle: 'long', timeStyle: 'short' }, FULL = { dateStyle: 'full', timeStyle: 'short' }, DAY = { dateStyle: 'long' };
        const flat = (s) => String(s).replace(/\u202f/g, ' ');

        await check('the label, the hover and the "Updated" day are the reader\'s own, on both sides of UTC', async () => {
            let other = 0;
            for (const zone of ['Pacific/Pago_Pago', 'America/Los_Angeles', 'UTC', 'Europe/Berlin', 'Pacific/Kiritimati']) {
                const got = await read(zone);
                assert.equal(flat(got.label), flat(words(first, zone, LONG)), zone);
                assert.equal(flat(got.title), flat(words(first, zone, FULL)), zone);
                assert.equal(got.icon, true, 'the glyph stays');
                const same = words(first, zone, DAY) === words(second, zone, DAY);
                assert.equal(got.updated, same ? null : words(second, zone, DAY), `${zone}: Updated`);
                if (words(first, zone, DAY) !== words(first, 'UTC', DAY)) other++;
            }
            assert.ok(other >= 1, 'one of these zones has another day than UTC');
        });
        await check('the zone and clock a person chose win over the device\'s', async () => {
            const got = await read('America/Los_Angeles', 'Asia/Tokyo');
            assert.equal(flat(got.label), flat(words(first, 'Asia/Tokyo', { ...LONG, hour12: false })));
        });
        await check('without script the server\'s words say which clock they are in', async () => {
            const html = (await t.get(at)).text;
            assert.ok(html.includes(`<span class="ov-ts-w">${words(first, 'UTC', LONG)} UTC</span></time>`), 'UTC is said');
        });
    } finally { await browser.close(); await t.close(); fs.rmSync(tmpDir, { recursive: true, force: true }); }
    done();
})().catch((e) => { console.error(e); process.exit(1); });
