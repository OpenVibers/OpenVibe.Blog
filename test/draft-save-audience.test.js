'use strict';
/**
 * Saving a draft in the editor keeps it Only me (audit 12-24). The editor's "Who can read it" names who reads
 * the post once it is published; until then the share row stays private, so the page and its .json stay
 * absent for everyone else. Publishing widens it; a published post still follows the select; the sheet's own
 * choice on a draft is kept; and migration 0024 puts back to Only me the drafts an older editor had opened.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { boot, check, done } = require('./helpers/boot');

const LONG = Array.from({ length: 100 }, (_, i) => `w${i}`).join(' ');
const idFrom = (location) => (location.match(/\/write\/posts\/(pst_[0-9A-Z]+)/) || [])[1];

(async () => {
    const t = await boot({ env: { BLOG_WORKER: 'off' } });
    const carol = t.network.addUser('carol');
    const sam = t.network.addUser('sam');
    const csrf = t.csrf(carol);
    await t.get('/api/v1/blogs', { as: carol, json: {} });

    const db = t.ctx.store.db;
    const row = async (id) => await db.prepare('SELECT * FROM shares WHERE service = ? AND kind = ? AND resource_id = ?').get('blog', 'post', id);
    const post = async (id) => await db.prepare('SELECT * FROM blog_posts WHERE id = ?').get(id);
    const draft = async (title, visibility = 'public') => {
        const r = await t.get('/write/@carol/new', { as: carol, form: { _csrf: csrf, title, body: `SECRET-DRAFT ${title}. ${LONG}`, visibility } });
        assert.strictEqual(r.status, 303, r.text);
        return idFrom(r.headers.get('location'));
    };
    const save = async (id, fields) => {
        const p = await post(id);
        const head = await t.ctx.store.revisions.head(id);
        const r = await t.get(`/write/posts/${id}`, { as: carol, form: { _csrf: csrf, expectedRevision: String(head.number), title: head.fields.title, body: head.content, visibility: p.visibility, ...fields } });
        assert.strictEqual(r.status, 303, r.text);
    };
    const putShare = (id, json) => t.get(`/api/v1/post/${id}/share`, { as: carol, method: 'PUT', headers: { 'x-requested-with': 'ov-share' }, json });
    const shut = async (slug, who) => {
        for (const url of [`/@carol/${slug}`, `/@carol/${slug}.json`]) {
            const r = await t.get(url, who ? { as: who } : {});
            assert.strictEqual(r.status, 404, `${url} ${r.status}`);
            assert.ok(!r.text.includes('SECRET-DRAFT'), `${url} shows no draft text`);
        }
    };

    await check('saving a draft with Everyone keeps it Only me; publishing opens it', async () => {
        const id = await draft('First idea');
        assert.strictEqual((await row(id)).audience, 'private');
        await save(id, { title: 'Field notes from the bridge', visibility: 'public' });
        const p = await post(id);
        assert.strictEqual(p.slug, 'field-notes-from-the-bridge', 'the address follows the new title');
        assert.strictEqual(p.visibility, 'public', 'the select is kept for publishing');
        assert.strictEqual((await row(id)).audience, 'private', 'the share row stays Only me');
        await shut(p.slug);
        await shut(p.slug, sam);
        assert.match((await t.get(`/write/posts/${id}`, { as: carol })).text, /Not public yet\./);
        assert.strictEqual((await t.get(`/@carol/${p.slug}`, { as: carol })).status, 200, 'the author reads it');

        const pub = await t.get(`/write/posts/${id}/publish`, { as: carol, form: { _csrf: csrf } });
        assert.strictEqual(pub.status, 303, pub.text);
        assert.strictEqual((await row(id)).audience, 'public');
        const page = await t.get(`/@carol/${p.slug}`);
        assert.strictEqual(page.status, 200);
        assert.ok(page.text.includes('SECRET-DRAFT'));
        assert.strictEqual((await t.get(`/@carol/${p.slug}.json`)).status, 200);
    });

    await check('a saved draft with Anyone with the link stays Only me too, also through the API', async () => {
        const id = await draft('Link idea');
        await save(id, { visibility: 'unlisted' });
        assert.strictEqual((await row(id)).audience, 'private');
        const head = await t.ctx.store.revisions.head(id);
        const api = await t.get(`/api/v1/posts/${id}`, { as: carol, method: 'PATCH', json: { visibility: 'public', title: 'Link idea, again', expectedRevision: head.number } });
        assert.ok(api.status < 300, `${api.status} ${api.text}`);
        assert.strictEqual((await row(id)).audience, 'private');
        await shut((await post(id)).slug);
    });

    await check('a published post still follows the select, both ways', async () => {
        const id = await draft('Out already');
        await t.get(`/write/posts/${id}/publish`, { as: carol, form: { _csrf: csrf } });
        assert.strictEqual((await row(id)).audience, 'public');
        await save(id, { visibility: 'unlisted' });
        assert.strictEqual((await row(id)).audience, 'link');
        await save(id, { visibility: 'private' });
        assert.strictEqual((await row(id)).audience, 'private');
        await shut((await post(id)).slug);
        await save(id, { visibility: 'public' });
        assert.strictEqual((await row(id)).audience, 'public');
    });

    await check('an unpublished post saved with Everyone stays closed', async () => {
        const id = await draft('Taken back');
        await t.get(`/write/posts/${id}/publish`, { as: carol, form: { _csrf: csrf } });
        const un = await t.get(`/write/posts/${id}/unpublish`, { as: carol, form: { _csrf: csrf } });
        assert.strictEqual(un.status, 303, un.text);
        assert.strictEqual((await row(id)).audience, 'private');
        await save(id, { visibility: 'public' });
        assert.strictEqual((await row(id)).audience, 'private');
        await shut((await post(id)).slug);
    });

    await check('an edit that read the post while it was published, saved after it was taken back, does not reopen it', async () => {
        const id = await draft('Read while out');
        await t.get(`/write/posts/${id}/publish`, { as: carol, form: { _csrf: csrf } });
        const stale = await post(id);
        assert.strictEqual(stale.state, 'published');
        await t.get(`/write/posts/${id}/unpublish`, { as: carol, form: { _csrf: csrf } });
        const viewer = { kind: 'user', subject: carol.subject, username: 'carol' };
        await t.ctx.posts.update(viewer, stale, { visibility: 'public' });
        assert.strictEqual((await row(id)).audience, 'private');
        await shut((await post(id)).slug);
    });

    await check('Only me on a draft narrows its row; the sheet’s own link on a draft is kept by a save', async () => {
        const id = await draft('Shared for a look');
        const put = await t.get(`/api/v1/post/${id}/share`, { as: carol, method: 'PUT', headers: { 'x-requested-with': 'ov-share' }, json: { audience: 'link' } });
        assert.strictEqual(put.status, 200, put.text);
        await save(id, { visibility: 'public' });
        assert.strictEqual((await row(id)).audience, 'link', 'the author chose the link in the sheet');
        await save(id, { visibility: 'private' });
        assert.strictEqual((await row(id)).audience, 'private', 'Only me always narrows');
    });

    await check('a draft or a post shared with specific people keeps them when its text is saved', async () => {
        for (const out of [false, true]) {
            const id = await draft(out ? 'Out for sam' : 'For sam');
            if (out) await t.get(`/write/posts/${id}/publish`, { as: carol, form: { _csrf: csrf } });
            const put = await putShare(id, { audience: 'people', members: [{ subject: { type: 'user', id: sam.subject }, role: 'viewer' }] });
            assert.strictEqual(put.status, 200, put.text);
            assert.strictEqual((await post(id)).visibility, 'private', 'the select reads Only me');
            await save(id, { body: `SECRET-DRAFT a typo fixed. ${LONG}` });
            assert.strictEqual((await row(id)).audience, 'people', 'saving the text keeps the people on it');
            assert.strictEqual((await t.get(`/@carol/${(await post(id)).slug}`, { as: sam })).status, 200, 'sam still reads it');
            await shut((await post(id)).slug);
            await save(id, { visibility: 'public' });
            await save(id, { visibility: 'private' });
            assert.strictEqual((await row(id)).audience, 'private', 'choosing Only me again narrows it');
        }
    });

    await check('migration 0024 closes drafts an older editor opened and keeps what the sheet chose', async () => {
        const opened = await draft('Saved by the old editor');
        await db.prepare("UPDATE shares SET audience = 'public' WHERE service = 'blog' AND kind = 'post' AND resource_id = ?").run(opened);
        const sheet = await draft('Shared by the sheet');
        await t.get(`/api/v1/post/${sheet}/share`, { as: carol, method: 'PUT', headers: { 'x-requested-with': 'ov-share' }, json: { audience: 'public' } });
        const out = await draft('Published one');
        await t.get(`/write/posts/${out}/publish`, { as: carol, form: { _csrf: csrf } });
        assert.strictEqual((await t.get(`/@carol/${(await post(opened)).slug}`)).status, 200, 'the old leak, set up');

        const sql = fs.readFileSync(path.join(__dirname, '..', 'migrations', '0024_unshared_drafts_only_me.sql'), 'utf8');
        await db.exec(sql);
        await db.exec(sql);
        assert.strictEqual((await row(opened)).audience, 'private');
        assert.strictEqual((await post(opened)).visibility, 'public', 'the column keeps what publishing will use');
        await shut((await post(opened)).slug);
        assert.strictEqual((await row(sheet)).audience, 'public', 'the sheet’s Everyone on a draft is kept');
        assert.strictEqual((await row(out)).audience, 'public', 'a published post is not touched');
    });

    await check('migration 0024 puts back the sheet’s last narrower choice, and closes a post that was out once', async () => {
        const open = async (id) => await db.prepare("UPDATE shares SET audience = 'public' WHERE service = 'blog' AND kind = 'post' AND resource_id = ?").run(id);
        const people = await draft('Sam before the old editor');
        await putShare(people, { audience: 'people', members: [{ subject: { type: 'user', id: sam.subject }, role: 'viewer' }] });
        await open(people);
        const link = await draft('Link before the old editor');
        await putShare(link, { audience: 'link' });
        await open(link);
        // Shared with Everyone from the sheet, published, taken back (Only me, unlogged), then opened by the old editor.
        const back = await draft('Out once');
        await putShare(back, { audience: 'link' });
        await putShare(back, { audience: 'public' });
        await t.get(`/write/posts/${back}/publish`, { as: carol, form: { _csrf: csrf } });
        await t.get(`/write/posts/${back}/unpublish`, { as: carol, form: { _csrf: csrf } });
        assert.strictEqual((await row(back)).audience, 'private');
        await open(back);
        assert.strictEqual((await t.get(`/@carol/${(await post(back)).slug}`)).status, 200, 'the old leak, set up');

        const sql = fs.readFileSync(path.join(__dirname, '..', 'migrations', '0024_unshared_drafts_only_me.sql'), 'utf8');
        await db.exec(sql);
        await db.exec(sql);
        assert.strictEqual((await row(people)).audience, 'people', 'the people the sheet named');
        assert.strictEqual((await t.get(`/@carol/${(await post(people)).slug}`, { as: sam })).status, 200, 'sam still reads it');
        await shut((await post(people)).slug);
        assert.strictEqual((await row(link)).audience, 'link', 'the sheet’s link, not Everyone');
        assert.strictEqual((await row(back)).audience, 'private', 'an unpublished post is Only me again');
        await shut((await post(back)).slug);
    });

    await done();
})();
