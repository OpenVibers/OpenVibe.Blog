'use strict';
// 12-11 (the owner: "the blog ones should have the image … and formatting where it shows … the first section"): Blog
// publishes its public posts for the one feed with their own ids, summaries, authors and covers (openvibe-shared/
// feed-source); Network read the RSS feed, which had no picture and keyed a post by its address.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'server', 'app.js'), 'utf8');
assert.ok(/app\.get\(FEED_PATH, createFeedSource\(\{ site: 'blog'/.test(src), 'the feed is served');
assert.ok(/posts\.listPublished\(\{ limit, offset: 0 \}\)/.test(src), 'public, published posts only (listPublished with no scope)');
assert.ok(/role = 'cover' AND state <> 'broken'/.test(src), 'the cover, never a broken one');
assert.ok(/picture: covers\.get\(i\.post\.id\) \|\| \(i\.art && i\.art\.url\)/.test(src), 'the cover first, else the hero art');
const { normaliseItem } = require('openvibe-shared/feed-source');
const it = normaliseItem({ id: 'pst_01M9GQJCZ6DB1JM1PHRCBN01AY', type: 'post', kind: 'update', title: 'The search field shows its edge', text: 'A focus ring you can see.',
    url: 'https://openvibe.blog/@openvibe/the-search-field', picture: 'https://openvibe.media/o/med_x', actor: { name: 'Alex' }, at: '2026-12-10T23:59:00Z' }, { origin: 'https://openvibe.blog/' });
assert.ok(it && it.picture && it.id.startsWith('pst_'), 'a post is a feed item with its picture and its own id');
console.log('blog-feed-source: posts with their covers and their own ids in the one feed');
