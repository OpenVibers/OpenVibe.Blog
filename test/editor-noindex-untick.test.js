'use strict';
/**
 * 'Hide from search engines' can be turned off again (audit 12-24). A browser sends nothing for an unticked box,
 * so the editor sends a hidden noindex=0 beside it, as it does for Comments. The test submits the edit page the
 * way a browser does: every field of the post form (inside it, or tied to it by form="post-form"), a checkbox only
 * when ticked. The form also sends the value it showed (noindexWas), so an older tab saved after a newer one, with
 * the box left alone, cannot undo the newer tab's choice.
 *
 *   node test/editor-noindex-untick.test.js
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

const LONG = Array.from({ length: 100 }, (_, i) => `w${i}`).join(' ');
const decode = (s) => String(s).replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const attr = (tag, name) => { const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag); return m ? decode(m[1]) : null; };
const has = (tag, name) => new RegExp(`\\s${name}(?=[\\s>=])`).test(tag);

/** The pairs a browser sends for form#id: `set` ticks (true) or unticks (false) checkboxes by name. */
function browserForm(html, id, set = {}) {
    const start = html.indexOf(`id="${id}"`);
    const open = html.lastIndexOf('<form', start);
    const close = html.indexOf('</form>', start);
    const inside = (i) => i > open && i < close;
    const pairs = [];
    const re = /<(input|select|textarea)\b[^>]*>/g;
    let m;
    while ((m = re.exec(html))) {
        const tag = m[0];
        const name = attr(tag, 'name');
        if (!name) continue;
        const owner = attr(tag, 'form');
        if (owner ? owner !== id : !inside(m.index)) continue;
        if (m[1] === 'textarea') { pairs.push([name, decode(html.slice(m.index + tag.length, html.indexOf('</textarea>', m.index)))]); continue; }
        if (m[1] === 'select') {
            const body = html.slice(m.index, html.indexOf('</select>', m.index));
            const opt = /<option[^>]*\sselected[^>]*>/.exec(body) || /<option[^>]*>/.exec(body);
            pairs.push([name, attr(opt[0], 'value')]);
            continue;
        }
        const type = attr(tag, 'type') || 'text';
        if (['submit', 'button', 'file'].includes(type)) continue;
        if (type === 'checkbox' || type === 'radio') {
            const on = Object.prototype.hasOwnProperty.call(set, name) ? set[name] : has(tag, 'checked');
            if (on) pairs.push([name, attr(tag, 'value') ?? 'on']);   // value="" is sent as it is; only a missing one is "on"
            continue;
        }
        pairs.push([name, attr(tag, 'value') || '']);
    }
    return pairs;
}

(async () => {
    const t = await boot();
    try {
        const eve = t.network.addUser('eve');
        await t.get('/api/v1/blogs', { as: eve, json: {} });
        const post = (await t.get('/api/v1/blogs/eve/posts', { as: eve, json: { title: 'Field notes', body: `Field notes ${LONG}`, visibility: 'public' } })).json().post;
        await t.get(`/api/v1/posts/${post.id}/publish`, { as: eve, json: {} });
        const noindexOf = async () => Number((await t.ctx.store.db.prepare('SELECT noindex FROM blog_posts WHERE id = ?').get(post.id)).noindex);
        const save = async (set) => {
            const page = await t.get(`/write/posts/${post.id}`, { as: eve });
            assert.strictEqual(page.status, 200);
            const r = await t.get(`/write/posts/${post.id}`, { as: eve, form: browserForm(page.text, 'post-form', set) });
            assert.ok([200, 303].includes(r.status), `save answered ${r.status}`);
        };
        const page = async () => { const r = await t.get(`/write/posts/${post.id}`, { as: eve }); assert.strictEqual(r.status, 200); return r.text; };
        const submit = async (html, set) => {
            const r = await t.get(`/write/posts/${post.id}`, { as: eve, form: browserForm(html, 'post-form', set) });
            assert.ok([200, 303].includes(r.status), `save answered ${r.status}`);
        };
        const box = async () => /<input type="checkbox" role="switch" name="noindex"[^>]*>/.exec((await t.get(`/write/posts/${post.id}`, { as: eve })).text)[0];

        await check('ticking Hide from search engines hides the post', async () => {
            await save({ noindex: true });
            assert.strictEqual(await noindexOf(), 1);
            assert.match(await box(), /\schecked/);
            assert.ok(!(await t.get('/sitemaps/posts.xml')).text.includes('/@eve/field-notes'), 'out of the sitemap');
        });

        await check('unticking it and saving shows the post to search engines again', async () => {
            await save({ noindex: false });
            assert.strictEqual(await noindexOf(), 0, 'the flag is cleared');
            assert.doesNotMatch(await box(), /\schecked/, 'the box comes back unticked');
            assert.ok((await t.get('/sitemaps/posts.xml')).text.includes('/@eve/field-notes'), 'back in the sitemap');
        });

        await check('a save that leaves the box alone keeps it as it was', async () => {
            await save({ noindex: true });
            await save({});
            assert.strictEqual(await noindexOf(), 1, 'still hidden');
            await save({ noindex: false });
            await save({});
            assert.strictEqual(await noindexOf(), 0, 'still shown');
        });

        // older-form-cannot-undo-newer-hide: two tabs open on the same revision; the newer one hides the post without
        // touching the text, then the older one, untouched, is saved. Its stale box must not show the post again.
        await check('older-form-cannot-undo-newer-hide', async () => {
            await save({ noindex: false });
            const older = await page();
            const newer = await page();
            await submit(newer, { noindex: true });
            assert.strictEqual(await noindexOf(), 1, 'the newer tab hid it');
            await submit(older, {});
            assert.strictEqual(await noindexOf(), 1, 'the older tab left the box alone: still hidden');
            assert.ok(!(await t.get('/sitemaps/posts.xml')).text.includes('/@eve/field-notes'), 'still out of the sitemap');
        });

        await check('an older form cannot hide again what a newer one showed', async () => {
            await save({ noindex: true });
            const older = await page();
            const newer = await page();
            await submit(newer, { noindex: false });
            await submit(older, {});
            assert.strictEqual(await noindexOf(), 0, 'still shown');
        });

        await check('an older form that does move the box still sets it', async () => {
            await save({ noindex: false });
            const older = await page();
            await submit(await page(), {});
            await submit(older, { noindex: true });
            assert.strictEqual(await noindexOf(), 1, 'a deliberate tick on an older form counts');
        });
    } finally {
        await t.close();
        done();
    }
})().catch((e) => { console.error(e); process.exit(1); });
