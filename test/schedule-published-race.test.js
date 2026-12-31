'use strict';
/** A draft's state must not be overwritten by a schedule that races the editor's publish.
 * Two connections are needed, so this named regression runs only with npm run test:pg -- schedule-published-race.
 * This fixture uses the test harness's own disposable database, synthetic post and mocked neighbours.
 */
const assert = require('node:assert/strict');
const { boot, check, done } = require('./helpers/boot');
const MIN = 60 * 1000;
const LONG = Array.from({ length: 100 }, (_, i) => `word${i}`).join(' ');

(async () => {
    if (process.env.BLOG_TEST_STORE !== 'pg') {
        console.log('schedule-published-race: skipped (two concurrent PostgreSQL connections needed)');
        return;
    }
    const t = await boot({ env: { INDEXNOW_KEY: '', EVENTS_URL: '' } });
    const db = t.ctx.store.db;
    try {
        const editor = t.network.addUser('fixture-editor');
        const blog = await t.get('/api/v1/blogs', { as: editor, json: {} });
        assert.equal(blog.status, 201, blog.text);
        const make = async title => {
            const r = await t.get('/api/v1/blogs/fixture-editor/posts', { as: editor, json: { title, body: LONG } });
            assert.equal(r.status, 201, r.text);
            return r.json().post;
        };
        const schedule = post => t.get(`/api/v1/posts/${post.id}/schedule`, { as: editor, json: { at: new Date(t.clock.now() + 10 * MIN).toISOString() } });

        await check('draft without concurrent publication becomes scheduled', async () => {
            const post = await make('Ordinary schedule fixture');
            const r = await schedule(post);
            assert.equal(r.status, 201, r.text);
            assert.equal(r.json().post.state, 'scheduled');
            assert.equal((await t.ctx.posts.get(post.id)).state, 'scheduled');
        });

        await check('a schedule waits for the editor publication and keeps the committed published revision', async () => {
            const post = await make('Concurrent publication fixture');
            let enter, release, fired = false;
            const entered = new Promise(resolve => { enter = resolve; });
            const released = new Promise(resolve => { release = resolve; });
            t.ctx.posts.setPublishGate(async (p, rev) => {
                if (p.id === post.id && !fired) { fired = true; enter(); await released; }
                return await t.ctx.patchNotes.gate(p, rev);
            });
            let publishing, scheduling;
            try {
                publishing = t.get(`/api/v1/posts/${post.id}/publish`, { as: editor, json: {} });
                await Promise.race([entered, publishing.then(() => { throw new Error('editor did not reach the held publication'); })]);
                scheduling = schedule(post);
                const waiter = async () => {
                    for (let i = 0; i < 150; i++) {
                        const row = await db.prepare("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND usename = current_user AND wait_event_type = 'Lock'").get();
                        if (row.n > 0) return 'waited';
                        await new Promise(resolve => setTimeout(resolve, 20));
                    }
                    return 'timeout';
                };
                const observed = await Promise.race([scheduling.then(() => 'finished', () => 'finished'), waiter()]);
                release();
                const [published, scheduled] = await Promise.all([publishing, scheduling]);
                assert.equal(observed, 'waited', 'both transactions actually overlapped');
                assert.equal(published.status, 200, published.text);
                assert.equal(scheduled.status, 201, scheduled.text);
                assert.deepEqual([scheduled.json().post.state, scheduled.json().post.published_revision], ['published', 1]);
                const fresh = await t.ctx.posts.get(post.id);
                assert.deepEqual([fresh.state, fresh.published_revision], ['published', 1]);
            } finally {
                release();
                await Promise.allSettled([publishing, scheduling]);
                t.ctx.posts.setPublishGate((p, rev) => t.ctx.patchNotes.gate(p, rev));
            }
        });
    } finally { await t.close(); }
    done();
})().catch(err => { console.error(err); process.exitCode = 1; });
