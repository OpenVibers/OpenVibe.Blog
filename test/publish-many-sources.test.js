'use strict';
/**
 * A post citing more sources than a Search document carries still publishes (11-29: every Patch notes post cites each
 * of its 60-100 commits, and the publish threw "at most 50 provenance references" from openvibe-publishing's index
 * hooks, so neither a person nor the AI editor could publish one). The Search document takes the first 48; the page
 * lists every source.
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

const LONG = Array.from({ length: 120 }, (_, i) => `word${i}`).join(' ');

(async () => {
    const t = await boot();
    const ana = t.network.addUser('ana', { display_name: 'Ana' });
    await t.get('/api/v1/blogs', { as: ana, json: {} });
    let post;

    await check('a post with 60 sources is a draft like any other', async () => {
        const blog = await t.ctx.blogs.byHandle('ana');
        const citations = Array.from({ length: 60 }, (_, i) => ({ url: `https://github.com/OpenVibers/OpenVibe.Live/commit/${String(i).padStart(40, 'a')}`, title: `Commit ${i}` }));
        const made = await t.ctx.posts.create({ kind: 'user', subject: ana.subject || ana.id }, blog, { title: 'Sixty changes', body: `What shipped.\n\n${LONG}`, citations });
        post = made.post;
        assert.strictEqual(post.state, 'draft');
    });

    await check('it publishes; the page lists all 60 sources', async () => {
        const r = await t.get(`/api/v1/posts/${post.id}/publish`, { as: ana, json: {} });
        assert.strictEqual(r.status, 200, r.text);
        const page = await t.get(`/@ana/${r.json().post.slug}`);
        assert.strictEqual(page.status, 200);
        assert.strictEqual((page.text.match(/>Commit \d+</g) || []).length, 60, 'every source on the page');
    });

    await done(t);
})();
