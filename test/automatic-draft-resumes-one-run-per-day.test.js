'use strict';
const assert = require('node:assert/strict');
const { dailyDraftDispatch } = require('../server/domain/draft-dispatch');
(async () => {
    const testdb = await require('./helpers/db').testDb();
    try {
        const db = testdb.db;
        let now = Date.parse('2026-12-26T12:00:00Z'), reservations = 0;
        await db.prepare("INSERT INTO blogs (id, kind, handle, title, created_at, updated_at) VALUES ('blog-test', 'official', 'official', 'Blog', ?, ?)").run(now, now);
        const requests = [];
        const opts = { store: { db, now: () => now }, blogId: 'blog-test', workKey: 'release-day', beforeDispatch: async () => { reservations++; },
            fetchImpl: async (_url, options) => { requests.push(options.body); return { ok: true }; } };
        const request = { method: 'POST', body: JSON.stringify({ workflow: 'blog.draft_post', input: { topic: 'Release' } }) };
        await dailyDraftDispatch(opts)('https://ai.example/runs', request);
        await dailyDraftDispatch(opts)('https://ai.example/runs', request);
        assert.equal(reservations, 1, 'restart reuses the admitted daily attempt');
        assert.equal(requests[0], requests[1], 'the exact body and idempotency key resume the same run');
        assert.equal(JSON.parse(requests[0]).idempotency_key, 'blog:auto:blog-test:2026-12-26');
        await assert.rejects(dailyDraftDispatch({ ...opts, workKey: 'another-release' })('https://ai.example/runs', request), { code: 'ai_draft.waiting' });
        await assert.rejects(dailyDraftDispatch(opts)('https://ai.example/runs', { ...request, body: JSON.stringify({ workflow: 'blog.draft_post', input: { topic: 'New release' } }) }), { code: 'ai_draft.waiting' });
        assert.equal(requests.length, 2, 'another automatic draft cannot create a second failure today');
        now += 86400000;
        await dailyDraftDispatch(opts)('https://ai.example/runs', request);
        assert.equal(reservations, 2);
        assert.notEqual(requests[2], requests[0]);
        console.log('automatic drafts resume one retained run per day across restarts');
    } finally { await testdb.close(); }
})().catch((err) => { console.error(err); process.exitCode = 1; });
