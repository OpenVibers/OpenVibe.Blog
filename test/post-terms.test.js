'use strict';
// Blog's wiring of the shared term linker (openvibe-shared/ov-terms-linker; its own test covers the registry and
// the link rules): a public post links Network's terms once across hero and body and names them in its JSON-LD;
// the post's own address, an unlisted post and autolink: false stay plain.
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

(async () => {
    const t = await boot();
    try {
        t.network.setTerms([
            { id: 'connect', label: 'OpenVibe Connect', aliases: ['Connect'], url: 'https://connect.openvibe.link/', summary: 'Your computer, on the web' },
            { id: 'this-post', label: 'Terms here', url: '/@alice/terms-here', summary: 'This very post' },
        ]);
        await t.ctx.terms.refresh();
        const alice = t.network.addUser('alice', { display_name: 'Alice Writer' });
        await t.get('/api/v1/blogs', { as: alice, json: {} });
        // Over 80 words, so the post is indexed (a thin post is noindex, and a noindex page is never linked).
        const words = 'Plain words that fill the post so it reads as a real article. '.repeat(9);
        const body = `:::hero{kicker="Terms"}\n# Terms here\n\nWe use Connect in the hero.\n:::\n\n${words}We use Connect again in the body, and Terms here.\n`;
        const publish = async (slug, extra = {}) => {
            const r = await t.get('/api/v1/blogs/alice/posts', { as: alice, json: { title: 'Terms here', slug, layout: 'article', body, ...extra } });
            assert.strictEqual(r.status, 201, r.text);
            const post = r.json().post;
            assert.strictEqual((await t.get(`/api/v1/posts/${post.id}/publish`, { as: alice, json: {} })).status, 200);
            return post;
        };
        const links = (html) => (html.match(/class="ov-term"/g) || []).length;

        const post = await publish('terms-here');
        await check('a public post links a term once across hero and body, never itself, with mentions JSON-LD', async () => {
            const page = await t.get('/@alice/terms-here');
            assert.strictEqual(page.status, 200, page.text);
            assert.match(page.text.split('<div class="post-body">')[0], /class="ov-term"[^>]*>Connect<\/a>/, 'the hero links');
            assert.strictEqual(links(page.text), 1, 'one link: the body repeat and the post itself stay plain');
            assert.match(page.text, /"mentions":\[\{"@type":"DefinedTerm"[^\]]*connect\.openvibe\.link/);
        });
        await check('autolink: false (a revisioned edit) and an unlisted post stay plain; a non-boolean is refused', async () => {
            const bad = await t.get('/api/v1/blogs/alice/posts', { as: alice, json: { title: 'Bad', body: 'x', autolink: null } });
            assert.strictEqual(bad.status, 422, bad.text);
            const edit = await t.get(`/api/v1/posts/${post.id}`, { as: alice, method: 'PATCH', json: { expected_revision: 1, autolink: false } });
            assert.strictEqual(edit.status, 200, edit.text);
            assert.strictEqual((await t.get(`/api/v1/posts/${post.id}/publish`, { as: alice, json: {} })).status, 200);
            const off = await t.get('/@alice/terms-here');
            assert.strictEqual(links(off.text), 0, 'opted out');
            assert.ok(!off.text.includes('"mentions"'));
            await publish('unlisted-terms', { visibility: 'unlisted' });
            assert.strictEqual(links((await t.get('/@alice/unlisted-terms')).text), 0, 'unlisted');
        });
    } finally {
        await t.close();
    }
    done();
})();
