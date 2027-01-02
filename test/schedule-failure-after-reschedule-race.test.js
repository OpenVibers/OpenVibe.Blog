'use strict';
// A stale schedule failure must not draft a post that was cancelled and scheduled again after the
// failure read it: the row says 'scheduled' again (for the new job), so state alone cannot tell the
// stale reset from a live one. Only the failed job still being the current one can. An unchanged
// scheduled post still returns to draft. Under test:pg the old read and the newer
// cancel+reschedule use separate transactions; on PGlite (one connection) the old read is retained
// across the intervening committed change, as in schedule-failure-reset-race.test.js.
// unpublish-only: only a publish keeps the post scheduled. A failed publish with a later pending unpublish for the same
// post (which does nothing when due: the post never published) returns it to draft; a running publish keeps it scheduled.
const assert = require('node:assert/strict');
const { createTestDb } = require('openvibe-sdk/testing');
const { createPosts } = require('../server/domain/posts');

async function main() {
    const t = await createTestDb({
        service: 'blogreschedule',
        store: process.env.BLOG_TEST_STORE || 'pglite',
        seedKey: 'schedule-failure-after-reschedule-state-v2',
        seed: async (db) => {
            await db.exec('CREATE TABLE blog_posts (id text PRIMARY KEY, state text NOT NULL, updated_at bigint NOT NULL)');
            // The real action column (openvibe-publishing/schedule): publish or unpublish.
            await db.exec("CREATE TABLE blog_schedule_jobs (id text PRIMARY KEY, entity_id text NOT NULL, action text NOT NULL CHECK (action IN ('publish','unpublish')), status text NOT NULL)");
            await db.exec("INSERT INTO blog_posts VALUES ('race', 'scheduled', 10), ('ordinary', 'scheduled', 10), ('unpub', 'scheduled', 10), ('running', 'scheduled', 10)");
            await db.exec(`INSERT INTO blog_schedule_jobs VALUES ('old-job', 'race', 'publish', 'failed'), ('ordinary-job', 'ordinary', 'publish', 'failed'),
                ('unpub-job', 'unpub', 'publish', 'failed'), ('unpub-later', 'unpub', 'unpublish', 'pending'),
                ('running-old', 'running', 'publish', 'failed'), ('running-new', 'running', 'publish', 'running')`);
        },
    });
    const db = t.db, editor = t.open ? t.open() : db;
    const read = (handle, id) => handle.prepare('SELECT * FROM blog_posts WHERE id = ?').get(id);
    // The person cancels (state would go to draft) and schedules again (new pending job, state
    // scheduled again): the net committed row is scheduled at the newer time, with the new job pending.
    // Both writes are awaited: a write the transaction does not await runs on the pool after it has
    // ended (openvibe-sdk/db), so it would not be the committed change the stale failure must see.
    const reschedule = async () => {
        await editor.prepare("UPDATE blog_posts SET state = 'scheduled', updated_at = ? WHERE id = ?").run(20, 'race');
        await editor.prepare("INSERT INTO blog_schedule_jobs VALUES ('new-job', 'race', 'publish', 'pending')").run();
    };
    // Before the stale failure goes on: the reschedule has committed, row and new job both.
    const rescheduled = async () => {
        const row = await read(db, 'race');
        const job = await db.prepare('SELECT status FROM blog_schedule_jobs WHERE id = ?').get('new-job');
        assert.deepEqual([row.state, Number(row.updated_at), job && job.status], ['scheduled', 20, 'pending'], 'the cancel and new schedule committed before the stale failure resumes');
    };

    let failedJob = { id: 'old-job', entityId: 'race', action: 'publish', revision: null, runAt: null, attempts: 5, lastError: 'fixture refusal' };
    let heldRead = async id => read(db, id);
    let receipts = 0;
    const unused = () => { throw new Error('unexpected operation in reschedule test'); };
    const posts = createPosts({
        store: {
            db: {
                prepare(sql) {
                    if (sql === 'SELECT * FROM blog_posts WHERE id = ?' || sql === 'SELECT * FROM blog_posts WHERE id = ? FOR UPDATE') return { get: id => heldRead(id) };
                    if (/^UPDATE blog_posts SET state = 'draft'/.test(sql)) return db.prepare(sql);
                    if (/FROM blog_schedule_jobs/.test(sql)) return db.prepare(sql);
                    return { get: unused, all: unused, run: unused };
                },
            },
            now: () => 30,
            tx: fn => db.tx(() => fn()),
            scheduler: { table: 'blog_schedule_jobs', runDue: async () => ({ failed: [failedJob] }) },
        },
        blogs: {}, publication: {}, access: {},
        outbox: { emit: async () => { receipts++; } },
        log: { warn() {} },
    });
    try {
        if (t.store === 'postgresql') {
            let started, proceed;
            const ready = new Promise(resolve => { started = resolve; });
            const held = new Promise(resolve => { proceed = resolve; });
            heldRead = async id => {
                const old = await read(db, id);
                assert.equal(old.state, 'scheduled');
                started(); await held;
                return old;
            };
            const failed = posts.runScheduled('fixture');
            try {
                await Promise.race([ready, failed]);
                await editor.tx(reschedule); // cancel + schedule again commits first
                await rescheduled();
            } finally {
                proceed();
                await failed;
            }
        } else {
            const old = await read(db, 'race');
            assert.equal(old.state, 'scheduled');
            await reschedule();
            await rescheduled();
            heldRead = async () => old;
            await posts.runScheduled('fixture');
        }
        const after = await read(db, 'race');
        assert.deepEqual([after.state, Number(after.updated_at)], ['scheduled', 20], 'a stale failure does not draft a post rescheduled after a cancel: the new job is still pending');
        failedJob = { id: 'ordinary-job', entityId: 'ordinary', action: 'publish', revision: null, runAt: null, attempts: 5, lastError: 'fixture refusal' };
        heldRead = id => read(db, id);
        await posts.runScheduled('fixture');
        const ordinary = await read(db, 'ordinary');
        assert.deepEqual([ordinary.state, Number(ordinary.updated_at)], ['draft', 30], 'an unchanged scheduled row still returns to draft');
        // unpublish-only: the only publish failed for good; the later pending unpublish does not replace it.
        failedJob = { id: 'unpub-job', entityId: 'unpub', action: 'publish', revision: null, runAt: null, attempts: 5, lastError: 'fixture refusal' };
        await posts.runScheduled('fixture');
        const unpub = await read(db, 'unpub');
        assert.deepEqual([unpub.state, Number(unpub.updated_at)], ['draft', 30], 'a pending unpublish alone does not keep a post scheduled whose only publish failed');
        // A publish still running for the post is a replacement: it stays scheduled.
        failedJob = { id: 'running-old', entityId: 'running', action: 'publish', revision: null, runAt: null, attempts: 5, lastError: 'fixture refusal' };
        await posts.runScheduled('fixture');
        const running = await read(db, 'running');
        assert.deepEqual([running.state, Number(running.updated_at)], ['scheduled', 10], 'a running publish for the post keeps it scheduled');
        assert.equal(receipts, 4, 'each failed receipt is still recorded, one per failed job');
        console.log('schedule-failure-after-reschedule-race: ' + t.store + ' rescheduled post stays scheduled; unchanged scheduled row reset; unpublish-only reset; running publish kept');
    } finally {
        if (editor !== db) await editor.close();
        await t.close();
    }
}
main().catch(err => { console.error(err); process.exitCode = 1; });
