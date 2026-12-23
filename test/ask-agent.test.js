'use strict';
/**
 * Ask your agent on a post (plan 122, openvibe-shared kit.askAgent): every readable post carries exactly one chip beside
 * Share. Its prefilled question names the post's title and its public address; the navbar opens the reader's Vibe with
 * it in the box and never sends it. A title with quotes or tags stays escaped. A private post carries no chip.
 */
const assert = require('assert');
const { boot } = require('./helpers/boot');

const BODY = 'The post body is long enough to publish.\n\n## One\n\nText.\n\n## Two\n\nMore.\n\n## Three\n\nEnd.';
const asks = (html) => html.match(/<button[^>]*data-ov-ask[^>]*>/g) || [];

(async () => {
    const t = await boot();
    try {
        const make = async (as, blog, title, visibility = 'public') => {
            const created = await t.get(`/api/v1/blogs/${blog}/posts`, { as, json: { title, summary: 'One line.', body: BODY, visibility } });
            assert.ok([200, 201].includes(created.status), created.text);
            const post = created.json().post;
            const published = await t.get(`/api/v1/posts/${post.id}/publish`, { as, json: {} });
            assert.strictEqual(published.status, 200, published.text);
            return post;
        };

        // The official blog: one chip, beside Share, with the title and the post's public address.
        const post = await make(t.official, 'openvibe', 'A post to ask about');
        const r = await t.get(`/@openvibe/${post.slug}`);
        assert.strictEqual(r.status, 200, r.text.slice(0, 200));
        const chips = asks(r.text);
        assert.strictEqual(chips.length, 1, 'exactly one Ask your agent chip: ' + chips.join(' | '));
        assert.ok(chips[0].includes(`data-ov-ask="About the post “A post to ask about” (https://openvibe.blog/@openvibe/${post.slug}): "`), chips[0]);
        assert.ok(chips[0].includes('class="ovk-ask ovk-btn'), 'the shared kit chip');
        assert.match(r.text, /<p class="post-share">[^]*data-ov-share-sheet[^]*data-ov-ask[^]*<\/p>/, 'beside Share');
        assert.ok(r.text.includes('<span>Ask your agent</span>'), 'its label');

        // A member's blog, a title with quotes and tags: escaped in the chip, still one.
        const carol = t.network.addUser('carol');
        await t.get('/api/v1/blogs', { as: carol, json: {} });
        const odd = await make(carol, 'carol', 'Quotes "and" <b>tags</b> & more');
        const page = await t.get(`/@carol/${odd.slug}`);
        assert.strictEqual(page.status, 200, page.text.slice(0, 200));
        const oddChips = asks(page.text);
        assert.strictEqual(oddChips.length, 1, oddChips.join(' | '));
        assert.ok(oddChips[0].includes('About the post “Quotes &quot;and&quot; &lt;b&gt;tags&lt;/b&gt; &amp; more” (https://openvibe.blog/@carol/'), oddChips[0]);
        assert.ok(!oddChips[0].includes('<b>'), 'the title is escaped');

        // A private post: its author reads it, with Share, and no chip.
        const priv = await make(carol, 'carol', 'A private note', 'private');
        const own = await t.get(`/@carol/${priv.slug}`, { as: carol });
        assert.strictEqual(own.status, 200, own.text.slice(0, 200));
        assert.ok(own.text.includes('data-ov-share-sheet'), 'the private page rendered its share line');
        assert.strictEqual(asks(own.text).length, 0, 'no Ask your agent chip on a private post');
        console.log('blog ask your agent ok');
    } finally {
        await t.close();
    }
})().catch((e) => { console.error(e); process.exit(1); });
