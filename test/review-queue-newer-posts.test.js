'use strict';
/**
 * GET /api/v1/review-queue finds a published post whose newest AI-written revision waits for a person, however
 * many older posts the network has published: the queue picks its candidates in SQL, not from the 1,000 oldest
 * posts. A person's review, or an approval by the AI editor, takes it out again.
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

const LONG = Array.from({ length: 100 }, (_, i) => `w${i}`).join(' ');
const WORKFLOW = { id: 'blog.draft_post', version: 1, runId: 'run_01J8Z3K4M5N6P7Q8R9S0T1V2W3' };

(async () => {
    const t = await boot();
    const lead = t.official;
    const admin = t.network.addUser('admin', { role: 'admin' });
    const ai = t.network.serviceToken('ai', ['blog.post.create', 'blog.post.read', 'blog.post.publish', 'blog.post.update']);
    const editor = t.network.signService({ sub: 'svc:orchestrator', aud: ['openvibe.blog'], cap: ['blog.review.ai_editor'] });
    const asAi = { as: ai, headers: { 'X-OV-Origin': 'ai', 'X-OV-Subject': lead.subject } };
    const queue = async () => {
        const r = await t.get('/api/v1/review-queue', { as: admin });
        assert.strictEqual(r.status, 200, r.text);
        return r.json().items;
    };
    // Published by a person, then edited by the AI: the newest revision waits for a review.
    const waiting = async (title) => {
        const made = await t.get('/api/v1/blogs/openvibe/posts', { ...asAi, json: { title, body: LONG, authorship: { workflow: WORKFLOW } } });
        assert.strictEqual(made.status, 201, made.text);
        const post = made.json().post;
        assert.strictEqual((await t.get(`/api/v1/posts/${post.id}/reviews`, { as: admin, json: { revision: 1, decision: 'approved' } })).status, 201);
        assert.strictEqual((await t.get(`/api/v1/posts/${post.id}/publish`, { as: admin, json: { revision: 1 } })).status, 200);
        const edit = await t.get(`/api/v1/posts/${post.id}`, { ...asAi, method: 'PATCH', json: { expectedRevision: 1, body: `${LONG} more`, authorship: { workflow: WORKFLOW } } });
        assert.strictEqual(edit.status, 200, edit.text);
        return post;
    };
    try {
        let post = null;
        await check('a newer AI revision that waits for a person is listed after more than 1,000 older posts', async () => {
            const blog = await t.ctx.blogs.byHandle('openvibe');
            // 1,200 older published posts, settled long ago (no AI revision waits on any of them).
            await t.ctx.store.db.query(`INSERT INTO blog_posts (id, blog_id, slug, state, visibility, author_subject, published_revision, created_at, updated_at)
                SELECT 'pst_old' || g, $1, 'old-' || g, 'published', 'public', $2, 1, g, g FROM generate_series(1, 1200) AS g`, [blog.id, lead.subject]);
            t.clock.advance(60000);
            post = await waiting('A newer AI edit');
            const items = await queue();
            const item = items.find((i) => i.id === post.id);
            assert.ok(item, `listed: ${JSON.stringify(items.map((i) => i.id))}`);
            assert.strictEqual(item.revision, 2);
            assert.strictEqual(item.state, 'published');
            assert.ok(item.reasons.some((r) => r.code === 'ai_generated_unreviewed'), JSON.stringify(item.reasons));
            assert.ok(!items.some((i) => i.id.startsWith('pst_old')), 'settled posts are not listed');
        });

        await check('the AI editor approving the waiting revision takes it out of the queue', async () => {
            const r = await t.get(`/api/v1/posts/${post.id}/reviews`, { as: editor, json: { revision: 2, decision: 'approved' } });
            assert.strictEqual(r.status, 201, r.text);
            assert.ok(!(await queue()).some((i) => i.id === post.id));
        });

        await check('an AI editor rejection keeps it listed, named; a person\'s review then takes it out', async () => {
            const other = await waiting('Another newer AI edit');
            assert.strictEqual((await t.get(`/api/v1/posts/${other.id}/reviews`, { as: editor, json: { revision: 2, decision: 'rejected', note: 'Check the dates' } })).status, 201);
            const item = (await queue()).find((i) => i.id === other.id);
            assert.ok(item, 'still waits for a person');
            assert.deepStrictEqual([item.reviewed.kind, item.reviewed.decision], ['ai_editor', 'rejected']);
            assert.strictEqual((await t.get(`/api/v1/posts/${other.id}/reviews`, { as: admin, json: { revision: 2, decision: 'rejected' } })).status, 201);
            assert.ok(!(await queue()).some((i) => i.id === other.id), 'a person decided');
        });
    } finally {
        await t.close();
        done();
    }
})().catch((e) => { console.error(e); process.exit(1); });
