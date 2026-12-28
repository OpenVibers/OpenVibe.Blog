'use strict';
// 12-11 (the owner: "the blog ones should have the image … and formatting where it shows … the first section"): Blog
// publishes its public posts for the one feed with their own ids, summaries, authors and covers (openvibe-shared/
// feed-source); Network read the RSS feed, which had no picture and keyed a post by its address.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'server', 'app.js'), 'utf8');
assert.ok(/app\.get\(FEED_PATH, [^\n]*createFeedSource\(\{ site: 'blog'/.test(src), 'the feed is served');
// Public eligibility is asserted on the mounted feed in feed-topics.test.js.
const reading = fs.readFileSync(path.join(__dirname, '..', 'server', 'domain', 'reading.js'), 'utf8');
assert.ok(/blog_post_attachments WHERE state <> 'broken'/.test(reading) && /r\.role === 'cover' && !covers\.has/.test(reading), 'the shared list read models the first unbroken cover');
assert.ok(/picture: \(i\.art && i\.art\.url\)/.test(src), 'the feed reuses the list picture, not a second attachment query');
assert.ok(!/FROM blog_post_attachments/.test(src), 'the feed does not independently re-read attachments');
const { normaliseItem } = require('openvibe-shared/feed-source');
const it = normaliseItem({ id: 'pst_01M9GQJCZ6DB1JM1PHRCBN01AY', type: 'post', kind: 'update', title: 'The search field shows its edge', text: 'A focus ring you can see.',
    url: 'https://openvibe.blog/@openvibe/the-search-field', picture: 'https://openvibe.media/o/med_x', actor: { name: 'Alex' }, at: '2026-12-10T23:59:00Z' }, { origin: 'https://openvibe.blog/' });
assert.ok(it && it.picture && it.id.startsWith('pst_'), 'a post is a feed item with its picture and its own id');
console.log('blog-feed-source: posts with their covers and their own ids in the one feed');
