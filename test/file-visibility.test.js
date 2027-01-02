'use strict';
/**
 * A post's files follow who may read it (2027-01-02, server/domain/file-visibility.js): a draft's file is never public in
 * Media, it opens when the post is published (the publish itself never waits for Media), and it closes again when the
 * post is taken back, made members-only, deleted, or the file is taken off. While Media is slow the job asks again
 * later and the page says the file is on its way. The covered file's original is never opened. The call goes to Media's
 * PUT /api/v2/blog/objects/:id/visibility through the SDK's objects client (the mock checks the token and its capability).
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');
const { outcomeOf } = require('../server/domain/file-visibility');

const MED = (n) => `med_01MV${String(n).padStart(22, '0')}`;

(async () => {
    const kept = [];
    let media = null;
    const t = await boot({
        env: { BLOG_WORKER: 'off' },
        imageUpload: async (buf, opts) => { const id = MED(kept.length + 1); kept.push({ id, opts }); media.objects.set(id, 'ready'); return { id }; },
    });
    media = t.media;
    const files = t.ctx.fileVisibility;
    const maticus = t.network.addUser('maticus');
    const key = (await t.get('/write/keys', { as: maticus, method: 'POST', form: { _csrf: t.csrf(maticus), label: 'Report bot', ai: '0' } })).text.match(/ovbk_[A-Za-z0-9_-]{43}/)[0];
    await t.get('/api/v1/blogs', { as: key, json: { handle: 'maticus', title: 'Reports' } });
    const is = async (r, status) => { const x = await r; assert.strictEqual(x.status, status, x.text.slice(0, 300)); return x; };
    const newPost = async (title) => (await is(t.get('/api/v1/blogs/maticus/posts', { as: key, json: { title, summary: 'What broke.', body: 'First words.' } }), 201)).json().post;
    const send = (post, q, body) => is(t.get(`/api/v1/posts/${post.id}/files${q}`, { as: key, method: 'POST', body, headers: { 'content-type': 'application/octet-stream' } }), 201);
    const act = (post, what, json = {}) => is(t.get(`/api/v1/posts/${post.id}/${what}`, { as: key, method: 'POST', json }), 200);
    const edit = async (post, json) => is(t.get(`/api/v1/posts/${post.id}`, { as: key, method: 'PATCH', json }), 200);
    const told = (id) => media.visibility.filter((c) => c.id === id).map((c) => c.visibility);
    const row = async (id) => await t.ctx.store.db.prepare('SELECT * FROM blog_file_visibility WHERE media_id = ?').get(id);
    const page = async (post) => (await t.get(`/@maticus/${post.slug}`)).text;

    const post = await newPost('The outage');
    const json = (await send(post, '?name=stats.json&title=Errors%20per%20day', JSON.stringify({ days: [{ day: 1, errors: 3 }] }))).json();
    const signups = 'name,email\nAda,ada@example.com\n';
    const covered = (await send(post, '?name=signups.csv&cover=1', signups)).json();
    const [jsonId, copyId, originalId] = [json.file.media_id, covered.file.media_id, covered.file.original_id];
    await edit(post, { body: `First words.\n\n${json.block}\n\nSee [[file:${jsonId}|the numbers]].\n\n${covered.block}`, expected_revision: 1 });

    await check('a draft\'s files are kept private and stay private: the job sends Media nothing', async () => {
        assert.deepStrictEqual(kept.map((k) => k.opts.visibility), ['private', 'private', 'private']);
        assert.ok(originalId && originalId !== copyId);
        await files.run();
        assert.deepStrictEqual(media.visibility, [], JSON.stringify(media.visibility));
        assert.strictEqual((await row(jsonId)).visibility, 'private');
        assert.strictEqual((await row(jsonId)).due_at, null);
    });

    await check('published while Media is down: the publish answers, the page says "on its way", the job asks again later', async () => {
        media.setDown(true);
        const published = (await act(post, 'publish')).json();
        assert.strictEqual(published.post.state, 'published');
        assert.deepStrictEqual(media.visibility, [], 'the publish did not wait for Media');
        await files.run();
        media.setDown(false);
        const waiting = (await row(jsonId));
        assert.deepStrictEqual([waiting.visibility, waiting.attempts, Number(waiting.due_at) > t.clock.now()], ['private', 1, true]);
        const html = await page(post);
        assert.match(html, /data-file-state="coming"/);
        assert.match(html, /On its way: it opens here in a minute/);
        assert.match(html, /the numbers <span class="ov-file-wait">\(on its way\)<\/span>/);
        assert.ok(!html.includes(`/o/${jsonId}`), 'no link to a file its readers cannot open yet');
        await files.run();
        assert.deepStrictEqual(media.visibility, [], 'not asked again before its time');
    });

    await check('when its time comes, both files open; the covered file\'s original never does', async () => {
        t.clock.advance(16_000);
        await files.run();
        assert.deepStrictEqual([told(jsonId), told(copyId), told(originalId)], [['public'], ['public'], []]);
        assert.ok(media.visibility.every((c) => c.app === 'blog'));
        assert.deepStrictEqual([(await row(jsonId)).visibility, (await row(jsonId)).due_at, (await row(jsonId)).attempts], ['public', null, 0]);
        const html = await page(post);
        assert.ok(!/data-file-state=/.test(html), 'nothing on its way any more');
        assert.ok(html.includes(`/o/${jsonId}`), 'the file is a link again');
    });

    await check('members-only, taken back, published again and deleted: each time the files follow', async () => {
        await edit(post, { visibility: 'members' });
        await files.run();
        assert.deepStrictEqual(told(jsonId), ['public', 'private']);
        await edit(post, { visibility: 'public' });
        await files.run();
        await act(post, 'unpublish');
        await files.run();
        assert.deepStrictEqual(told(jsonId), ['public', 'private', 'public', 'private'], 'a taken-back post\'s file is private again');
        assert.deepStrictEqual(told(copyId), ['public', 'private', 'public', 'private']);
        await act(post, 'publish');
        await files.run();
        await is(t.get(`/api/v1/posts/${post.id}`, { as: key, method: 'DELETE' }), 200);
        await files.run();
        assert.deepStrictEqual(told(jsonId).slice(-2), ['public', 'private']);
        assert.deepStrictEqual(told(originalId), []);
    });

    await check('a file taken off a public post closes; one on another public post stays open', async () => {
        const other = await newPost('The fix');
        const a = (await send(other, '?name=a.txt', 'All fine now.\n')).json();
        await act(other, 'publish');
        await files.run();
        assert.deepStrictEqual(told(a.file.media_id), ['public']);
        await is(t.get(`/api/v1/posts/${other.id}/attachments/${a.attachment.id}`, { as: key, method: 'DELETE' }), 200);
        await files.run();
        assert.deepStrictEqual(told(a.file.media_id), ['public', 'private']);
    });

    await check('a file attached to a public post while it was being taken back is closed with it', async () => {
        const racing = await newPost('The race');
        await act(racing, 'publish');
        // Kept public (the post was public when the file was read), then the post is taken back before the job runs.
        const b = (await send(racing, '?name=b.txt', 'Words.\n')).json();
        assert.strictEqual(b.file.visibility, 'public');
        await act(racing, 'unpublish');
        await files.run();
        assert.deepStrictEqual([told(b.file.media_id), (await row(b.file.media_id)).visibility], [['private'], 'private']);
    });

    await check('taken back while Media opens it: the newer ask is not lost, and the file ends private', async () => {
        const racing = await newPost('The second race');
        const c = (await send(racing, '?name=c.txt', 'Words.\n')).json();
        await act(racing, 'publish');
        // Media is slow to answer the opening; the post is taken back meanwhile, and only then does Media answer.
        media.holdNext(async () => { await act(racing, 'unpublish'); });
        await files.run();
        assert.deepStrictEqual(told(c.file.media_id), ['public']);
        assert.ok((await row(c.file.media_id)).due_at != null, 'the unpublish\'s ask is still due');
        await files.run();
        assert.deepStrictEqual([told(c.file.media_id), (await row(c.file.media_id)).visibility, (await row(c.file.media_id)).due_at], [['public', 'private'], 'private', null]);
    });

    await check('a file Media will not open (a review closed it) is not asked again, and the page says it is not available', async () => {
        const held = await newPost('The held file');
        const d = (await send(held, '?name=d.txt&title=Held', 'Words.\n')).json();
        await edit(held, { body: `Words.\n\n${d.block}`, expected_revision: 1 });
        media.refuse.set(d.file.media_id, [409, 'media.object.review_closed']);
        await act(held, 'publish');
        await files.run();
        assert.deepStrictEqual([(await row(d.file.media_id)).visibility, (await row(d.file.media_id)).due_at, (await row(d.file.media_id)).error], ['private', null, 'media.object.review_closed']);
        assert.match(await page(held), /data-file-state="closed"[\s\S]*Not available/);
        t.clock.advance(60 * 60_000);
        assert.deepStrictEqual(await files.run(), []);
    });

    await check('what each answer of Media means for the job', async () => {
        const e = (status, code) => Object.assign(new Error(code || String(status)), { status, code });
        assert.deepStrictEqual([e(404, 'media.object.not_found'), e(404, 'route.not_found'), e(410), e(409, 'media.object.review_closed'), e(409, 'media.object.changed'), e(403), e(422), e(429), e(503), new Error('timeout')].map(outcomeOf),
            ['gone', 'retry', 'gone', 'refused', 'retry', 'refused', 'refused', 'retry', 'retry', 'retry']);
    });

    await done(t);
})();
