'use strict';
/**
 * The post editor, redesigned (12-10, the owner: "this interface is garbage and needs a complete overhaul redesign"):
 * a header that says where the post stands, the writing first with one Save, publishing and settings in a side rail
 * whose fields still save with the post (form="post-form", no JavaScript needed), plain words instead of jargon, and
 * only the publishing actions that make sense for the post's state.
 *
 *   node test/post-editor-layout.test.js
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

(async () => {
    const t = await boot();
    const eve = t.network.addUser('eve');
    const csrfOf = (html) => (/name="_csrf" value="([^"]+)"/.exec(html) || [])[1];
    try {
        let postId;
        await check('a draft: Publish now, the rail fields belong to the post form, plain words', async () => {
            const home = await t.get('/write', { as: eve });
            await t.get('/write/start', { as: eve, form: { _csrf: csrfOf(home.text), handle: 'eve', title: 'Eve' } });
            const form = await t.get('/write/@eve/new', { as: eve });
            assert.match(form.text, /id="post-form"/);
            assert.match(form.text, /<select id="visibility" name="visibility">/, 'a new post keeps one column: no form= attribute needed');
            const made = await t.get('/write/@eve/new', { as: eve, form: { _csrf: csrfOf(form.text), title: 'Layout', body: 'Hello there.' } });
            postId = /\/write\/posts\/(pst_[0-9A-Z]+)/.exec(made.headers.get('location') || '')[1];
            const r = await t.get(`/write/posts/${postId}`, { as: eve });
            assert.strictEqual(r.status, 200);
            assert.match(r.text, /<div class="ed-grid">\s*<div class="ed-main">/, 'the writing first');
            assert.match(r.text, /<aside class="ed-rail" aria-label="Publishing and settings">/);
            assert.match(r.text, /<select id="visibility" name="visibility" form="post-form">/, 'a rail field saves with the post');
            assert.match(r.text, /<input type="checkbox" role="switch" name="noindex" value="1" form="post-form">/);
            assert.match(r.text, /<label for="slug">Address<\/label>/);
            assert.match(r.text, /<span class="ed-slug-base" title="\/@eve\/" aria-hidden="true">/);
            assert.match(r.text, /<input id="slug" name="slug" form="post-form"[^>]+aria-describedby="ed-full-address"/);
            assert.match(r.text, /<span data-slug-address="openvibe\.blog\/@eve\/">openvibe\.blog\/@eve\/layout<\/span>/, 'the full address is readable even without JavaScript');
            assert.match(r.text, /<span>Save changes<\/span>/);
            assert.match(r.text, /<span>Publish now<\/span>/, 'a draft offers Publish now');
            assert.doesNotMatch(r.text, /Unpublish/, 'nothing to unpublish yet');
            for (const jargon of ['Gate label', 'OpenVibe.Media object id', 'indexable (index', 'Part number in the series', '(comma-separated']) {
                assert.ok(!r.text.includes(jargon), `no jargon: ${jargon}`);
            }
        });

        await check('published at its latest revision: no Publish button, Unpublish and a republish schedule instead', async () => {
            const edit = await t.get(`/write/posts/${postId}`, { as: eve });
            await t.get(`/write/posts/${postId}/publish`, { as: eve, form: { _csrf: csrfOf(edit.text), revision: '1' } });
            const r = await t.get(`/write/posts/${postId}`, { as: eve });
            assert.match(r.text, /Readers see your latest version\./);
            assert.doesNotMatch(r.text, /Publish now|Publish the latest version/, 'never "publish" what readers already see');
            assert.match(r.text, />Unpublish</);
            assert.match(r.text, /Schedule a republish/);
            assert.match(r.text, /<span class="ed-pill is-published">Published<\/span>/);
        });

        await check('a rail switch saves with the post (form attribute)', async () => {
            const edit = await t.get(`/write/posts/${postId}`, { as: eve });
            const r = await t.get(`/write/posts/${postId}`, { as: eve, form: { _csrf: csrfOf(edit.text), expectedRevision: '1', title: 'Layout', body: 'Hello there, again.', visibility: 'public', noindex: '1', allowComments: '0' } });
            assert.ok([200, 303].includes(r.status), String(r.status));
            const after = await t.get(`/write/posts/${postId}`, { as: eve });
            assert.match(after.text, /name="noindex" value="1" form="post-form" checked/);
            assert.match(after.text, /Readers see revision 1; your latest is revision 2\./);
            assert.match(after.text, /<span>Publish the latest version<\/span>/);
        });
    } finally {
        await t.close();
        done();
    }
})();
