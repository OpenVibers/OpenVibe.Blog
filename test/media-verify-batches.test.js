'use strict';
const assert = require('node:assert/strict');
const { testDb } = require('./helpers/db');
const { createStore } = require('../server/db');
const { createWorker } = require('../server/worker');

const MINUTE = 60_000;
const objectId = (i) => `med_${String(i).padStart(26, '0')}`;

(async () => {
    const fixture = await testDb();
    try {
        let now = Date.parse('2026-12-26T00:00:00Z');
        const start = now;
        const store = createStore(fixture.db, { now: () => now });
        const db = fixture.db;
        await db.prepare('INSERT INTO blogs (id, kind, handle, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('b', 'member', 'fixture', 'Fixture', now, now);
        for (const [id, state] of [['p', 'published'], ['d', 'draft']]) {
            await db.prepare('INSERT INTO blog_posts (id, blog_id, slug, state, author_subject, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, 'b', id, state, 'fixture', now, now);
        }
        const insert = db.prepare('INSERT INTO blog_post_attachments (entity_id, media_id, state, broken_reason, checked_at, created_at) VALUES (?, ?, ?, ?, ?, ?)');
        for (let i = 0; i < 280; i++) {
            await insert.run('p', objectId(i), i === 0 ? 'broken' : 'available', i === 0 ? 'deleted' : null, now - 60 * MINUTE + i, now);
        }
        await insert.run('p', objectId(1), 'available', null, now - 60 * MINUTE + 1, now);
        await insert.run('d', objectId(999), 'available', null, now - 60 * MINUTE, now);
        const calls = [], raw = [];
        let refused = 0;
        const media = { enabled: true, async resolve(id) {
            // Worst case is two object reads for one resolve. All calls are inert, clocked fixtures.
            for (let n = 0; n < 2; n++) {
                if (raw.filter((at) => at > now - MINUTE).length >= 120) { refused++; throw Error('429'); }
                raw.push(now);
            }
            calls.push({ id, at: now });
            if (id === objectId(0) && calls.filter((x) => x.id === id).length === 1) throw Error('503');
            return { exists: true };
        } };
        const worker = createWorker({ config: {}, store, media });
        const before = await db.prepare('SELECT state, broken_reason, checked_at FROM blog_post_attachments WHERE media_id = ?').get(objectId(0));
        const [first, simultaneous] = await Promise.all([worker.verifyMedia(), worker.verifyMedia()]);
        assert.equal(first[0].results.length, 30);
        assert.deepEqual(simultaneous, []);
        assert.equal(first[0].results[0].outcome, 'check_failed');
        assert.deepEqual(await db.prepare('SELECT state, broken_reason, checked_at FROM blog_post_attachments WHERE media_id = ?').get(objectId(0)), before, 'a failed check preserves the last verdict and checked time');
        assert.equal(calls[0].id, objectId(0), 'oldest first');
        assert.deepEqual(await worker.verifyMedia(), [], 'no second budget in the same minute');
        assert.equal(raw.length, 60);
        now += MINUTE;
        await worker.verifyMedia();
        assert.equal(calls[30].id, objectId(0), 'the failed oldest item stays eligible for retry');
        assert.equal((await db.prepare('SELECT state FROM blog_post_attachments WHERE media_id = ?').get(objectId(0))).state, 'available');
        while (new Set(calls.map((x) => x.id)).size < 280 && now - start < 60 * MINUTE) {
            now += MINUTE;
            await worker.verifyMedia();
        }
        assert.equal(refused, 0);
        assert.equal(new Set(calls.map((x) => x.id)).size, 280);
        assert.ok(now - start < 60 * MINUTE);
        assert.ok(raw.every((at) => raw.filter((other) => other <= at && other > at - MINUTE).length <= 60), 'at most 60 reads in a rolling minute');
        const firstComplete = calls.findIndex((_, i) => new Set(calls.slice(0, i + 1).map((x) => x.id)).size === 280);
        assert.equal(firstComplete, 280, 'no successful object is repeated before its turn (only the failed retry)');
        assert.ok(!calls.some((x) => x.id === objectId(999)), 'draft-only attachments are not checked');
        const checked = await db.prepare('SELECT checked_at, state FROM blog_post_attachments WHERE entity_id = ?').all('p');
        assert.equal(checked.length, 281);
        assert.ok(checked.every((x) => Number(x.checked_at) >= start && x.state === 'available'));
        // A whole oldest batch stays failed. Other attachments must still advance, even if Media
        // keeps refusing those particular objects. Their original checked_at remains unchanged.
        now += MINUTE;
        await db.prepare("UPDATE blog_post_attachments SET checked_at = ? WHERE entity_id = ? AND media_id < ?").run(start - 2 * 60 * MINUTE, 'p', objectId(60));
        const broad = new Set();
        const failingWorker = createWorker({ config: {}, store, media: { enabled: true, async resolve(id) {
            broad.add(id);
            if (id < objectId(60)) throw Error('503');
            return { exists: true };
        } } });
        for (let i = 0; i < 30 && broad.size < 280; i++) { await failingWorker.verifyMedia(); now += MINUTE; }
        assert.equal(broad.size, 280, 'repeatedly failing oldest items cannot starve the rest');
        assert.equal(Number((await db.prepare('SELECT checked_at FROM blog_post_attachments WHERE media_id = ?').get(objectId(0))).checked_at), start - 2 * 60 * MINUTE);
        console.log('media verify batches: 280 distinct objects, 60 reads/min, no refusals, retry preserves state');
    } finally { await fixture.close(); }
})().catch((err) => { console.error(err); process.exit(1); });
