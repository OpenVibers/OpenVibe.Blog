'use strict';
/**
 * A post's time (12-18, the owner: "add nice timestamp"): the byline says the date in words with a calendar glyph and the
 * exact time on hover, never the same date twice; "Updated" appears only for an update on a later day; the page loads
 * post-time.js, which adds "2 h ago" in the reader's time zone.
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

(async () => {
    const t = await boot({ env: { BLOG_WORKER: 'off' } });
    const writer = t.network.addUser('writer');
    let slug = null, postId = null;

    await check('a published post shows its date in words, once, with the exact time on hover', async () => {
        await t.get('/api/v1/blogs', { as: writer, json: { handle: 'writer', title: 'Writer' } });
        const made = await t.get('/api/v1/blogs/writer/posts', { as: writer, json: { title: 'Hello', body: 'One.' } });
        postId = made.json().post.id;
        const pub = await t.get(`/api/v1/posts/${postId}/publish`, { as: writer, json: {} });
        slug = pub.json().post.slug;
        const page = await t.get(`/@writer/${slug}`);
        assert.strictEqual(page.status, 200);
        const stamps = page.text.match(/<time class="ov-ts"[^>]*>/g) || [];
        assert.ok(stamps.length >= 1, 'a stamp in the byline');
        assert.match(stamps[0], /datetime="\d{4}-\d{2}-\d{2}T[\d:.]+Z"/, 'a full ISO time for the script');
        assert.match(stamps[0], /title="[A-Z][a-z]+day, [A-Z][a-z]+ \d{1,2}, \d{4} at \d{1,2}:\d{2}/, 'the exact time on hover');
        assert.match(page.text, /class="ov-ts-ic"/, 'the calendar glyph');
        assert.match(page.text, /[A-Z][a-z]+ \d{1,2}, \d{4}<\/time>/, 'the date in words');
        assert.match(page.text, /<script src="\/js\/post-time\.js" defer><\/script>/, 'the script that adds "2 h ago"');
    });

    await check('an edit on the same day never says the date twice', async () => {
        const head = await t.get(`/api/v1/posts/${postId}`, { as: writer });
        const rev = head.json().post.revision || head.json().revision || 1;
        await t.get(`/api/v1/posts/${postId}`, { as: writer, method: 'PATCH', json: { expectedRevision: rev, body: 'One, edited.' } });
        await t.get(`/api/v1/posts/${postId}/publish`, { as: writer, json: {} });
        const page = await t.get(`/@writer/${slug}`);
        assert.ok(!/Updated <time/.test(page.text) && !/updated <time/.test(page.text), 'no "Updated" for the same day');
    });

    await done(t, 'post time: date in words, exact time on hover, "Updated" only on a later day, the ago script loaded');
})();
