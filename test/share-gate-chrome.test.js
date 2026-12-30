'use strict';
/**
 * The "not on the list" gate in a real headless Chrome (openvibe-shared 4.123.0's [data-ov-share-gate]):
 * the post page carries markup only, ov-share.js draws the gate when it loads, signed out it offers
 * Sign in, and a signed-in person who is not on the list is offered Ask for access — with no console
 * error and no CSP refusal.
 *
 * Skipped (exit 0) without Chrome, or with OV_SKIP_BROWSER=1; OV_REQUIRE_BROWSER=1 makes a missing Chrome an error.
 */
const assert = require('assert');
const c = require('./helpers/chrome');
c.needChrome('share-gate-chrome');
const { boot, check, done } = require('./helpers/boot');

const REFUSED = /Content Security Policy|Refused to (?:load|execute|apply)|Uncaught SyntaxError/i;

(async () => {
    const t = await boot();
    const carol = t.network.addUser('carol');
    const sam = t.network.addUser('sam');
    await t.get('/api/v1/blogs', { as: carol, json: {} });
    const made = await t.get('/api/v1/blogs/carol/posts', { as: carol, json: { title: 'Secret draft', body: 'SECRET-GATE words about the bridge. '.repeat(6), visibility: 'public' } });
    assert.strictEqual(made.status, 201, made.text);
    const post = made.json().post;
    await t.ctx.sharing.shares.setAudience(
        { subject: { type: 'user', id: carol.subject } }, { service: 'blog', kind: 'post', id: post.id }, 'people',
    );

    let browser;
    const pages = [];
    // Every console error, page error and browser log entry (a CSP refusal is one) of every page this test opened.
    const errors = () => pages.flatMap((p) => p.state.errors.map((e) => e.text));
    const settled = async (p) => {
        await c.until(p, "document.querySelector('#share-gate .ov-share-gate')", { timeout: 8000, why: 'the gate is drawn' });
        return await p.evaluate("document.querySelector('#share-gate').textContent.replace(/\\s+/g, ' ').trim()");
    };
    const visit = async (as) => {
        const p = await c.open(browser, t.base, { token: as ? t.network.userToken(as) : null });
        pages.push(p);
        await p.goto(`${t.base}/@carol/${post.slug}`);
        return p;
    };

    try {
        await check('headless Chrome: the gate draws itself, signed out, with Sign in', async () => {
            browser = await c.start();
            const p = await visit(null);
            assert.strictEqual(p.state.doc && p.state.doc.status, 404, 'the gate answers 404, never the post');
            const text = await settled(p);
            assert.ok(/Sign in/.test(text), `signed out the gate offers Sign in, got: ${text}`);
            const href = await p.evaluate("document.querySelector('#share-gate .ov-share-gate a').getAttribute('href')");
            assert.match(href, /^\/auth\/login\?next=/);
            await p.close();
        });

        await check('headless Chrome: a stranger is offered Ask for access', async () => {
            const p = await visit(sam);
            const text = await settled(p);
            assert.ok(/Ask for access/.test(text), `a stranger is offered Ask for access, got: ${text}`);
            assert.ok(/@sam/.test(text), 'the gate names the account it is signed in as');
            await p.close();
        });

        await check('headless Chrome: no console error and no CSP refusal on the gate page', async () => {
            const refused = errors().filter((e) => REFUSED.test(e));
            assert.deepStrictEqual(refused, [], `the gate page was refused: ${refused.join(' | ')}`);
        });
    } finally {
        if (browser) await browser.close().catch(() => {});
        await t.close();
        done();
    }
})();
