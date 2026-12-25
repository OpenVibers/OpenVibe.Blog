'use strict';
/**
 * Taking a post back while its scheduled publish is running. The worker has claimed the due job (so nothing can cancel
 * it any more) and holds the post's row; an unpublish, a second worker's scheduled unpublish or a cancel of the schedule
 * arrives in that window, on a connection of its own. Each must wait for the publish and then act on what it wrote, so a
 * post never ends up a draft while Search and the feeds still have it published.
 *
 * Two transactions at once need two connections: this runs on PostgreSQL (npm run test:pg). PGlite has one connection
 * and runs transactions in turn, so there the race cannot happen and the file says it skipped.
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

const LONG = Array.from({ length: 100 }, (_, i) => `w${i}`).join(' ');
const MIN = 60 * 1000;

(async () => {
    if (process.env.BLOG_TEST_STORE !== 'pg') {
        console.log('  - skipped on PGlite (one connection, no race): npm run test:pg runs it');
        return done();
    }
    const t = await boot();
    const ann = t.network.addUser('ann');
    await t.get('/api/v1/blogs', { as: ann, json: {} });
    const mk = async (title) => (await t.get('/api/v1/blogs/ann/posts', { as: ann, json: { title, body: LONG } })).json().post;
    const db = t.ctx.store.db;

    // The publish gate runs inside the publish's transaction, after its row lock: holding it there holds the row.
    let hold = null;
    t.ctx.posts.setPublishGate(async (post, rev) => {
        if (hold && !hold.fired && post.id === hold.postId) { hold.fired = true; hold.enter(); await hold.released; }
        return await t.ctx.patchNotes.gate(post, rev);
    });

    // Some connection of this run is waiting for a row lock.
    const waitsOnLock = async () => {
        for (let i = 0; i < 150; i++) {
            const row = await db.prepare("SELECT count(*)::int AS n FROM pg_stat_activity WHERE usename = current_user AND wait_event_type = 'Lock'").get();
            if (row.n > 0) return 'waited';
            await new Promise((r) => setTimeout(r, 20));
        }
        return 'timeout';
    };

    /** A post scheduled and due; its job runs and, holding the post's row, lets other() run beside it. */
    async function racedByDuePublish(title, other) {
        const p = await mk(title);
        const s = await t.get(`/api/v1/posts/${p.id}/schedule`, { as: ann, json: { at: new Date(t.clock.now() + 10 * MIN).toISOString() } });
        assert.strictEqual(s.status, 201, s.text);
        t.clock.advance(11 * MIN);
        let enter;
        let release;
        const entered = new Promise((r) => { enter = r; });
        hold = { postId: p.id, fired: false, enter, released: new Promise((r) => { release = r; }) };
        try {
            const tick = t.ctx.worker.scheduleTick();
            await Promise.race([entered, tick.then((s) => { throw new Error(`the due publish never held the post: ${JSON.stringify(s)}`); })]);
            // From here, not from inside the tick: its own transaction on its own connection.
            const second = Promise.resolve().then(() => other(p));
            const seen = await Promise.race([second.then(() => 'finished', () => 'finished'), waitsOnLock()]);
            release();
            const [summary, result] = await Promise.all([tick, second]);
            assert.ok(summary && summary.done.length === 1 && summary.done[0].result === true, `the due publish ran: ${JSON.stringify(summary)}`);
            return { p, result, seen, post: await t.ctx.posts.get(p.id) };
        } finally { release(); hold = null; }
    }

    const postEvents = async (id) => (await t.events(/^blog\.post\.(published|updated|unpublished|deleted)$/)).filter((e) => e.subject.id === id).map((e) => e.event_type);
    const lastIndex = async (id) => ((await t.events(/^blog\.index_document\./)).filter((e) => e.subject.id === id).pop() || {}).event_type;

    await check('an unpublish sent while the due publish holds the post waits, then takes the post down everywhere', async () => {
        const { p, result, seen, post } = await racedByDuePublish('Race unpublish', (x) => t.get(`/api/v1/posts/${x.id}/unpublish`, { as: ann, json: {} }));
        assert.strictEqual(result.status, 200, result.text);
        assert.strictEqual(seen, 'waited', 'the unpublish waited for the publish');
        assert.strictEqual(result.json().changed, true);
        assert.strictEqual(post.state, 'unpublished', 'not a draft that Search and the feeds still show');
        assert.deepStrictEqual(await postEvents(p.id), ['blog.post.published', 'blog.post.unpublished']);
        assert.strictEqual(await lastIndex(p.id), 'blog.index_document.deleted', 'Search gets the tombstone');
        assert.notStrictEqual((await t.get('/@ann/race-unpublish')).status, 200);
        assert.doesNotMatch((await t.get('/@ann/feed.xml')).text, /Race unpublish/);
        assert.doesNotMatch((await t.get('/@ann/feed.json')).text, /Race unpublish/);
    });

    await check('a scheduled unpublish another worker runs while the due publish holds the post waits, then unpublishes it', async () => {
        const { p, result, post } = await racedByDuePublish('Race scheduled unpublish', (x) => t.ctx.posts.applyUnpublish(x.id, null));
        assert.strictEqual(result.changed, true, 'it acted on the published post, not on the scheduled one it would have read');
        assert.strictEqual(post.state, 'unpublished');
        assert.deepStrictEqual(await postEvents(p.id), ['blog.post.published', 'blog.post.unpublished']);
        assert.strictEqual(await lastIndex(p.id), 'blog.index_document.deleted');
        assert.doesNotMatch((await t.get('/@ann/feed.xml')).text, /Race scheduled unpublish/);
    });

    await check('cancelling the schedule once its publish is running leaves the post published, not a published draft', async () => {
        const { p, result, seen, post } = await racedByDuePublish('Race cancel', (x) => t.get(`/api/v1/posts/${x.id}/schedule`, { as: ann, method: 'DELETE' }));
        assert.strictEqual(result.status, 200, result.text);
        assert.strictEqual(seen, 'waited', 'the cancel waited for the publish');
        assert.strictEqual(result.json().cancelled, 0, 'a running job cannot be cancelled');
        assert.strictEqual(result.json().post.state, 'published', 'the answer says what readers see');
        assert.strictEqual(post.state, 'published');
        assert.deepStrictEqual(await postEvents(p.id), ['blog.post.published']);
        assert.strictEqual(await lastIndex(p.id), 'blog.index_document.upserted');
        assert.strictEqual((await t.get('/@ann/race-cancel')).status, 200);
        assert.match((await t.get('/@ann/feed.xml')).text, /Race cancel/);
    });

    await t.close();
    done();
})().catch((e) => { console.error(e); process.exit(1); });
