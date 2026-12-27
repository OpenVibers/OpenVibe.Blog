'use strict';
/**
 * GET /api/v1/changelog is public and cached for every site, so its Patch notes posts are only posts everyone may
 * read, each under the title it was published with: a newer title saved but not published stays in the editor,
 * and a post made private or unlisted, or on a closed blog, is not listed (nor linked from its entries).
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

const LONG = Array.from({ length: 100 }, (_, i) => `w${i}`).join(' ');

(async () => {
    const t = await boot();
    const lead = t.official;
    const ann = t.network.addUser('ann');
    await t.get('/api/v1/blogs', { as: ann, json: {} });
    const db = t.ctx.store.db;
    let n = 0;
    const patchNotes = async (as, handle, title) => {
        const made = await t.get(`/api/v1/blogs/${handle}/posts`, { as, json: { title, body: LONG } });
        assert.strictEqual(made.status, 201, made.text);
        const post = made.json().post;
        assert.strictEqual((await t.get(`/api/v1/posts/${post.id}/publish`, { as, json: {} })).status, 200);
        n += 1;
        await db.query(`INSERT INTO changelog_posts (post_id, blog_id, entries, reason, created_at)
            SELECT id, blog_id, 3, 'batch', $2 FROM blog_posts WHERE id = $1`, [post.id, n]);
        await db.query(`INSERT INTO changelog_entries (service, repo, sha, subject, committed_at, deployed_at, release, post_id)
            VALUES ('live', 'OpenVibers/OpenVibe.Live', $1, 'Fix the chat', '2026-12-01T00:00:00Z', $2, 'r1', $3)`, [String(n).padStart(40, 'c'), `2026-12-0${n}T00:00:00Z`, post.id]);
        return post;
    };
    const changelog = async () => {
        const r = await t.get('/api/v1/changelog');
        assert.strictEqual(r.status, 200, r.text);
        return r.json();
    };
    try {
        let shown = null;
        await check('a published Patch notes post is listed under its title', async () => {
            shown = await patchNotes(lead, 'openvibe', 'Patch notes for December');
            const item = (await changelog()).posts.find((p) => p.id === shown.id);
            assert.deepStrictEqual(item && [item.title, item.url], ['Patch notes for December', 'https://openvibe.blog/@openvibe/patch-notes-for-december']);
        });

        await check('a published post keeps its published title while a newer title is only saved', async () => {
            const edit = await t.get(`/api/v1/posts/${shown.id}`, { as: lead, method: 'PATCH', json: { expectedRevision: 1, title: 'Unpublished new title' } });
            assert.strictEqual(edit.status, 200, edit.text);
            const body = await changelog();
            const item = body.posts.find((p) => p.id === shown.id);
            assert.ok(item, 'listed');
            assert.strictEqual(item.title, 'Patch notes for December');
            assert.ok(!JSON.stringify(body).includes('Unpublished new title'));
            assert.strictEqual(body.latest_post.id, shown.id);
        });

        await check('a post made private or unlisted is not listed, nor linked from its entries', async () => {
            for (const visibility of ['private', 'unlisted']) {
                const p = await patchNotes(lead, 'openvibe', `Patch notes kept ${visibility}`);
                await db.query('UPDATE blog_posts SET visibility = $1 WHERE id = $2', [visibility, p.id]);
                const body = await changelog();
                assert.ok(!body.posts.some((x) => x.id === p.id), `${visibility}: not listed`);
                assert.ok(!JSON.stringify(body).includes(`Patch notes kept ${visibility}`), `${visibility}: no title`);
                assert.ok(!body.entries.some((e) => e.post_id === p.id), `${visibility}: no entry links it`);
                assert.notStrictEqual(body.latest_post && body.latest_post.id, p.id);
            }
        });

        await check('a post on a blog that is no longer active is not listed', async () => {
            const p = await patchNotes(ann, 'ann', 'Notes on a closed blog');
            assert.ok((await changelog()).posts.some((x) => x.id === p.id), 'listed while the blog is open');
            await db.query("UPDATE blogs SET status = 'suspended' WHERE handle = 'ann'");
            assert.ok(!(await changelog()).posts.some((x) => x.id === p.id));
        });
    } finally {
        await t.close();
        done();
    }
})().catch((e) => { console.error(e); process.exit(1); });
