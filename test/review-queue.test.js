'use strict';
/**
 * GET /api/v1/review-queue: the posts whose AI-written head revision nobody has reviewed yet,
 * editorial staff only, oldest first, with the gate's reasons and both actions (the service's
 * own review route, and publish for a draft). Reviewing and publishing clears the queue.
 */
const assert = require('assert');
const { approve } = require('./helpers/automatic-check');
const { boot, check, done } = require('./helpers/boot');

const LONG = Array.from({ length: 100 }, (_, i) => `w${i}`).join(' ');
const WORKFLOW = { id: 'blog.draft_post', version: 1, runId: 'run_01J8Z3K4M5N6P7Q8R9S0T1V2W3' };

(async () => {
    const t = await boot();
    const lead = t.official;                              // the official blog's owner (BLOG_OFFICIAL_OWNERS)
    const admin = t.network.addUser('admin', { role: 'admin' });
    const person = t.network.addUser('person');
    const ai = t.network.serviceToken('ai', ['blog.post.create', 'blog.post.read', 'blog.post.publish']);
    let draft;
    try {
        await check('an AI draft is never listed in the review queue', async () => {
            const r = await t.get('/api/v1/blogs/openvibe/posts', { as: ai, headers: { 'X-OV-Origin': 'ai', 'X-OV-Subject': lead.subject }, json: { title: 'An AI draft', body: LONG, authorship: { workflow: WORKFLOW } } });
            assert.strictEqual(r.status, 201, r.text);
            draft = r.json().post;
            const q = await t.get('/api/v1/review-queue', { as: admin });
            assert.strictEqual(q.status, 200, q.text);
            assert.ok(!q.json().items.some((i) => i.id === draft.id), 'a draft is never in the review queue');
        });

        await check('a non-staff person gets 403', async () => {
            const r = await t.get('/api/v1/review-queue', { as: person });
            assert.strictEqual(r.status, 403);
            assert.strictEqual(r.json().code, 'review.forbidden');
        });

        await check('approve through the post\'s own review, then publish, clears it and the page is indexable', async () => {
            const review = await t.get(`/api/v1/posts/${draft.id}/reviews`, { as: admin, json: { revision: 1, decision: 'approved', note: 'Checked' } });
            assert.strictEqual(review.status, 201, review.text);
            await approve(t, draft.id, 1);
            const pub = await t.get(`/api/v1/posts/${draft.id}/publish`, { as: admin, json: { revision: 1 } });
            assert.strictEqual(pub.status, 200, pub.text);
            assert.strictEqual(pub.json().post.state, 'published');
            const after = await t.get('/api/v1/review-queue', { as: admin });
            assert.ok(!after.json().items.some((i) => i.id === draft.id), 'a reviewed published post leaves the queue');
            const page = await t.get(new URL(pub.json().post.url).pathname);
            assert.strictEqual(page.status, 200);
            assert.match(page.text, /<meta name="robots" content="index, follow">/);
            assert.ok((await t.ctx.store.reviews.history(draft.id)).length >= 1, 'the review log is the audit');
        });

        await check('a rejected draft stays hidden and never enters the queue', async () => {
            const r = await t.get('/api/v1/blogs/openvibe/posts', { as: ai, headers: { 'X-OV-Origin': 'ai', 'X-OV-Subject': lead.subject }, json: { title: 'Another AI draft', body: LONG, authorship: { workflow: WORKFLOW } } });
            assert.strictEqual(r.status, 201, r.text);
            const post = r.json().post;
            const q = await t.get('/api/v1/review-queue', { as: admin });
            assert.ok(!q.json().items.some((i) => i.id === post.id), 'a draft is never listed');
            const rej = await t.get(`/api/v1/posts/${post.id}/reviews`, { as: admin, json: { revision: 1, decision: 'rejected', note: 'Needs a person' } });
            assert.strictEqual(rej.status, 201, rej.text);
            const after = await t.get('/api/v1/review-queue', { as: admin });
            assert.ok(!after.json().items.some((i) => i.id === post.id), 'a rejected draft stays out of the queue');
        });
    } finally {
        await t.close();
        done();
    }
})().catch((e) => { console.error(e); process.exit(1); });
