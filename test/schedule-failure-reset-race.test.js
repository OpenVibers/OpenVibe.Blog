'use strict';
// The real failure handler, an inert failed-job receipt, and a disposable table of
// fictional row metadata. No actual scheduling, editing, publication or outbox service
// runs. Under test:pg the old read and newer state write use separate transactions.
const assert = require('node:assert/strict');
const { createTestDb } = require('openvibe-sdk/testing');
const { createPosts } = require('../server/domain/posts');

async function main() {
    const t = await createTestDb({
        service: 'blogreset',
        store: process.env.BLOG_TEST_STORE || 'pglite',
        seedKey: 'schedule-failure-reset-state-v1',
        seed: async (db) => {
            await db.exec('CREATE TABLE blog_posts (id text PRIMARY KEY, state text NOT NULL, updated_at bigint NOT NULL)');
            await db.exec("INSERT INTO blog_posts VALUES ('race', 'scheduled', 10), ('ordinary', 'scheduled', 10)");
        },
    });
    const db = t.db, editor = t.open ? t.open() : db;
    const read = (handle, id) => handle.prepare('SELECT * FROM blog_posts WHERE id = ?').get(id);
    const change = () => editor.prepare("UPDATE blog_posts SET state = 'published', updated_at = ? WHERE id = ?").run(20, 'race');

    let jobId = 'race', heldRead = async id => read(db, id);
    let receipts = 0;
    // Wire only the failure branch's read/reset to the fixture table. Every other
    // prepared statement refuses to execute, and the scheduler returns a receipt,
    // never calling its handler. The event sink merely counts the failure receipt.
    const unused = () => { throw new Error('unexpected operation in reset test'); };
    const posts = createPosts({
        store: {
            db: {
                prepare(sql) {
                    if (sql === 'SELECT * FROM blog_posts WHERE id = ?' || sql === 'SELECT * FROM blog_posts WHERE id = ? FOR UPDATE') return { get: id => heldRead(id) };
                    if (/FROM unused/.test(sql)) return { get: () => null, all: () => [], run: unused };
                    if (/^UPDATE blog_posts SET state = 'draft', updated_at = \? WHERE id = \?/.test(sql)) return db.prepare(sql);
                    return { get: unused, all: unused, run: unused };
                },
            },
            now: () => 30,
            tx: fn => db.tx(() => fn()),
            scheduler: { table: 'unused', runDue: async () => ({ failed: [{ id: 'fixture', entityId: jobId, action: 'publish', lastError: 'fixture refusal' }] }) },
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
                await editor.tx(change); // newer fictional row metadata commits first
            } finally {
                proceed();
                await failed;
            }
        } else {
            // PGlite only has one connection: retain the old read across the intervening committed change.
            const old = await read(db, 'race');
            assert.equal(old.state, 'scheduled');
            await change();
            heldRead = async () => old;
            await posts.runScheduled('fixture');
        }
        const after = await read(db, 'race');
        assert.deepEqual([after.state, Number(after.updated_at)], ['published', 20], 'the stale failure reset cannot replace the newer state or timestamp');
        jobId = 'ordinary'; heldRead = id => read(db, id);
        await posts.runScheduled('fixture');
        const ordinary = await read(db, 'ordinary');
        assert.deepEqual([ordinary.state, Number(ordinary.updated_at)], ['draft', 30], 'an unchanged scheduled row still returns to draft');
        assert.equal(receipts, 2, 'each failed receipt is still recorded');
        console.log('schedule-failure-reset-race: ' + t.store + ' newer state preserved; unchanged scheduled row reset');
    } finally {
        if (editor !== db) await editor.close();
        await t.close();
    }
}
main().catch(err => { console.error(err); process.exitCode = 1; });
