'use strict';
const { ApiError } = require('../http/errors');

// Reserve after OAuth succeeds, before sending the request. Reopening the service
// resends the same body and key, so Publishing resumes the existing AI run.
function dailyDraftDispatch({ store, blogId, workKey, beforeDispatch, fetchImpl }) {
    let body;
    return async (url, options) => {
        if (options.method !== 'POST') return fetchImpl(url, options);
        if (!body) body = await store.db.tx(async () => {
            const day = new Date(store.now()).toISOString().slice(0, 10);
            const key = `blog:auto:${blogId}:${day}`;
            const request = JSON.stringify({ ...JSON.parse(options.body), idempotency_key: key });
            const added = await store.db.prepare(`INSERT INTO blog_ai_draft_days (blog_id, day, work_key, request_body)
                VALUES (?, ?, ?, ?) ON CONFLICT (blog_id, day) DO NOTHING RETURNING request_body`).get(blogId, day, workKey, request);
            if (added) {
                if (beforeDispatch) await beforeDispatch();
                return added.request_body;
            }
            const existing = await store.db.prepare('SELECT work_key, request_body FROM blog_ai_draft_days WHERE blog_id = ? AND day = ?').get(blogId, day);
            if (existing.work_key !== workKey || JSON.stringify(JSON.parse(existing.request_body).input) !== JSON.stringify(JSON.parse(request).input)) throw new ApiError(429, 'ai_draft.waiting', 'The next automatic draft will be tried tomorrow');
            return existing.request_body;
        });
        return fetchImpl(url, { ...options, body });
    };
}
module.exports = { dailyDraftDispatch };
