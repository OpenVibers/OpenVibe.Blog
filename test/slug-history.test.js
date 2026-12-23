'use strict';
/**
 * Ask 48 (12-19): an author changes a post's address in the editor; every old address answers 301 to the
 * newest for good, in any case; an address another post has, had, or had when it was deleted is refused in
 * plain words (and nothing of that save is kept); a private draft's old address shows nothing.
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

const LONG = Array.from({ length: 100 }, (_, i) => `w${i}`).join(' ');

(async () => {
    const t = await boot();
    const ann = t.network.addUser('ann');
    const csrf = t.csrf(ann);
    await t.get('/api/v1/blogs', { as: ann, json: {} });
    const make = async (title, extra = {}) => (await t.get('/api/v1/blogs/ann/posts', { as: ann, json: { title, body: LONG, ...extra } })).json().post;
    const head = async (id) => (await t.get(`/api/v1/posts/${id}`, { as: ann })).json().post.revision;
    const save = async (id, fields) => t.get(`/write/posts/${id}`, { as: ann, form: { _csrf: csrf, expectedRevision: String(await head(id)), title: 'First', body: LONG, visibility: 'public', ...fields } });

    const post = await make('First');
    assert.strictEqual(post.slug, 'first');
    await t.get(`/api/v1/posts/${post.id}/publish`, { as: ann, json: {} });

    await check('the author changes the address twice in the editor: both old ones go to the newest', async () => {
        for (const slug of ['second', 'third']) {
            const r = await save(post.id, { slug });
            assert.strictEqual(r.status, 303, r.text);
        }
        for (const old of ['first', 'second']) {
            const r = await t.get(`/@ann/${old}`);
            assert.strictEqual(r.status, 301, old);
            assert.strictEqual(r.headers.get('location'), '/@ann/third', old);
        }
        assert.strictEqual((await t.get('/@ann/third')).status, 200);
    });

    await check('an old address works in upper or lower case', async () => {
        for (const path of ['/@ann/FIRST', '/@ann/Second', '/@ann/THIRD']) {
            const r = await t.get(path);
            assert.strictEqual(r.status, 301, path);
            assert.strictEqual(r.headers.get('location'), '/@ann/third', path);
        }
    });

    await check('the post may go back to one of its own old addresses', async () => {
        assert.strictEqual((await save(post.id, { slug: 'first' })).status, 303);
        assert.strictEqual((await t.get('/@ann/first')).status, 200);
        for (const old of ['second', 'third']) assert.strictEqual((await t.get(`/@ann/${old}`)).headers.get('location'), '/@ann/first', old);
        assert.strictEqual((await save(post.id, { slug: 'third' })).status, 303);
    });

    const other = await make('Other');
    await t.get(`/api/v1/posts/${other.id}/publish`, { as: ann, json: {} });

    await check('an address another post once used is refused in plain words, in the editor and the API', async () => {
        for (const slug of ['second', 'SECOND', 'third', 'first']) {
            const r = await save(other.id, { slug, title: 'Other, retitled' });
            assert.strictEqual(r.status, 409, slug);
            assert.match(r.text, /Another post uses or once used the address &quot;[a-z]+&quot;, so it stays theirs\. Pick a different address\. Nothing was saved\./, slug);
            const api = await t.get(`/api/v1/posts/${other.id}`, { as: ann, method: 'PATCH', json: { slug } });
            assert.strictEqual(api.status, 409, slug);
            assert.strictEqual(api.json().code, 'post.slug_taken');
        }
        const now = (await t.get(`/api/v1/posts/${other.id}`, { as: ann })).json().post;
        assert.strictEqual(now.slug, 'other', 'the refused save kept the old address');
        assert.strictEqual(await head(other.id), 1, 'and not its text either');
        for (const old of ['first', 'second']) assert.strictEqual((await t.get(`/@ann/${old}`)).headers.get('location'), '/@ann/third', old);
    });

    await check('a new post asking for another post\'s address through the API is refused (409) and no draft is made', async () => {
        const list = async () => (await t.get('/api/v1/blogs/ann/posts?all=1&limit=100', { as: ann })).json().posts.map((p) => p.id).sort();
        const before = JSON.stringify(await list());
        const created = (await t.events(/blog\.post\.created/)).length;
        for (const slug of ['second', 'first', 'third', 'other']) {
            const r = await t.get('/api/v1/blogs/ann/posts', { as: ann, json: { title: 'Fresh', body: LONG, slug } });
            assert.strictEqual(r.status, 409, `${slug}: ${r.text}`);
            assert.strictEqual(r.json().code, 'post.slug_taken', slug);
        }
        assert.strictEqual(JSON.stringify(await list()), before, 'no draft was made');
        assert.strictEqual((await t.events(/blog\.post\.created/)).length, created, 'and none was announced');
        assert.strictEqual((await t.get('/@ann/second')).headers.get('location'), '/@ann/third');
        const free = await t.get('/api/v1/blogs/ann/posts', { as: ann, json: { title: 'Fresh', body: LONG, slug: 'fresh-start' } });
        assert.strictEqual(free.status, 201, free.text);
        assert.strictEqual(free.json().post.slug, 'fresh-start', 'a free chosen address is taken as asked');
    });

    await check('a new post titled like an old address gets its own; the old link still goes to its post', async () => {
        const again = await make('Second');
        assert.strictEqual(again.slug, 'second-2');
        await t.get(`/api/v1/posts/${again.id}/publish`, { as: ann, json: {} });
        assert.strictEqual((await t.get('/@ann/second')).headers.get('location'), '/@ann/third');
    });

    await check('a deleted post keeps its address (410): another post cannot take it', async () => {
        const gone = await make('Gone soon');
        await t.get(`/api/v1/posts/${gone.id}/publish`, { as: ann, json: {} });
        assert.strictEqual((await t.get(`/api/v1/posts/${gone.id}`, { as: ann, method: 'DELETE' })).status, 200);
        const r = await t.get(`/api/v1/posts/${other.id}`, { as: ann, method: 'PATCH', json: { slug: 'gone-soon' } });
        assert.strictEqual(r.status, 409);
        assert.strictEqual((await make('Gone soon')).slug, 'gone-soon-2');
        assert.strictEqual((await t.get('/@ann/gone-soon')).status, 410);
    });

    await check('a free address is taken at once', async () => {
        const r = await t.get(`/api/v1/posts/${other.id}`, { as: ann, method: 'PATCH', json: { slug: 'brand-new' } });
        assert.strictEqual(r.status, 200, r.text);
        assert.strictEqual(r.json().post.slug, 'brand-new');
    });

    await check('a private draft shows nothing through its old address', async () => {
        const draft = await make('Secret plan', { body: `Hidden words. ${LONG}` });
        const r = await t.get(`/api/v1/posts/${draft.id}`, { as: ann, method: 'PATCH', json: { slug: 'quiet-plan' } });
        assert.strictEqual(r.status, 200, r.text);
        for (const path of ['/@ann/secret-plan', '/@ann/SECRET-PLAN', '/@ann/secret-plan.json', '/@ann/quiet-plan']) {
            const seen = await t.get(path);
            assert.strictEqual(seen.status, 404, path);
            assert.strictEqual(seen.headers.get('location'), null, path);
            assert.doesNotMatch(seen.text, /Secret plan|Hidden words/, path);
            if (!path.includes('quiet')) assert.doesNotMatch(seen.text, /quiet-plan/i, `${path} does not name the new address`);
        }
        const own = await t.get('/@ann/secret-plan', { as: ann });
        assert.strictEqual(own.status, 301, 'its author still follows it');
        assert.strictEqual(own.headers.get('location'), '/@ann/quiet-plan');
    });

    await check('a post the previous release put on a deleted post\'s address keeps it, and may go back to it', async () => {
        // Before Ask 48 a new post could take a deleted post's address, so rows like these exist: a deleted post and a
        // live one on the same slug. The live one is the address's newest holder; the deleted one no longer holds it.
        const dead = await make('Shared name');
        assert.strictEqual((await t.get(`/api/v1/posts/${dead.id}`, { as: ann, method: 'DELETE' })).status, 200);
        const live = await make('Placeholder');
        await t.ctx.store.db.prepare("UPDATE blog_posts SET slug = 'shared-name' WHERE id = ?").run(live.id);
        // A never-published post follows its title: the same address from a retitle stays where it is.
        const retitled = await t.get(`/api/v1/posts/${live.id}`, { as: ann, method: 'PATCH', json: { expected_revision: 1, title: 'Shared name!' } });
        assert.strictEqual(retitled.status, 200, retitled.text);
        assert.strictEqual(retitled.json().post.slug, 'shared-name', 'a retitle to the same address does not move it to -2');
        await t.get(`/api/v1/posts/${live.id}/publish`, { as: ann, json: {} });
        const away = await t.get(`/api/v1/posts/${live.id}`, { as: ann, method: 'PATCH', json: { slug: 'shared-elsewhere' } });
        assert.strictEqual(away.status, 200, away.text);
        assert.strictEqual((await t.get('/@ann/shared-name')).headers.get('location'), '/@ann/shared-elsewhere');
        const back = await t.get(`/api/v1/posts/${live.id}`, { as: ann, method: 'PATCH', json: { slug: 'shared-name' } });
        assert.strictEqual(back.status, 200, `its own old address: ${back.text}`);
        assert.strictEqual(back.json().post.slug, 'shared-name');
        assert.strictEqual((await t.get('/@ann/shared-name')).status, 200);
        // Another post still cannot take it, and the deleted post's own address rules are unchanged.
        assert.strictEqual((await t.get(`/api/v1/posts/${other.id}`, { as: ann, method: 'PATCH', json: { slug: 'shared-elsewhere' } })).status, 409);
        assert.strictEqual((await make('Shared name')).slug, 'shared-name-2');
    });

    await t.close();
    done();
})();
