'use strict';
/**
 * Follow-up to #596: member feeds and public Community comments are
 * setting-dependent (per-blog feed formats in blog_feed_settings; per-post
 * allow_comments, public posts only), so the site copy must not present
 * either as unconditional.
 */
delete process.env.NODE_USE_ENV_PROXY;
process.env.NO_PROXY = '127.0.0.1,localhost';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { SITE_SUMMARY } = require('../server/render/layout');

const discovery = fs.readFileSync(path.join(__dirname, '..', 'server', 'http', 'discovery.js'), 'utf8');

assert.ok(SITE_SUMMARY.includes('feeds each blog switches on'), 'site summary qualifies feeds by blog settings');
assert.ok(SITE_SUMMARY.length <= 160, `site summary too long (${SITE_SUMMARY.length})`);
assert.ok(!SITE_SUMMARY.includes('RSS, Atom and JSON feeds, sitemaps'), 'old unconditional feeds claim gone');

assert.ok(discovery.includes('each member blog has the feed formats it switches on'), 'llms member-feed note is settings-qualified');
assert.ok(discovery.includes('Public Community comments appear only on public posts whose author leaves comments on'), 'llms details qualify public comments by post settings');

// Round 2: the layout fallback, the home feature/step copy and the discovery Start here note must
// qualify feeds the same way, and none may advertise series/category feeds (no such routes exist).
const { renderPage } = require('../server/render/layout');
const home = fs.readFileSync(path.join(__dirname, '..', 'server', 'render', 'home.js'), 'utf8');
const layout = fs.readFileSync(path.join(__dirname, '..', 'server', 'render', 'layout.js'), 'utf8');

const fallbackHtml = String(renderPage({ decision: { indexable: true }, viewer: { kind: 'anonymous' }, config: { baseUrl: 'https://openvibe.blog' }, path: '/', body: '<p>x</p>' }));
const desc = (fallbackHtml.match(/<meta name="description" content="([^"]*)"/) || [])[1] || '';
assert.strictEqual(desc, SITE_SUMMARY, 'layout fallback description is the settings-qualified shared summary');
assert.ok(!layout.includes('member blogs with RSS, Atom and JSON feeds'), 'no unqualified feeds promise in the layout fallback');

assert.ok(!home.includes('for every blog, series and category'), 'home feature card no longer advertises series/category feeds');
assert.ok(!home.includes('each series and each category'), 'home steps no longer advertise series/category feeds');
assert.ok(home.includes('in the formats you switch on'), 'home feature card qualifies feeds by the blog settings');
assert.ok(home.includes('Feeds in the formats your blog switches on'), 'home steps qualify feeds by the blog settings');

assert.ok(!discovery.includes('every member blog with RSS, Atom and JSON feeds'), 'discovery Start here note no longer promises all three formats for every member blog');
assert.ok(discovery.includes('feeds in the formats each blog switches on'), 'discovery Start here note qualifies feeds by blog settings');

console.log('seo-settings-copy: ok');
