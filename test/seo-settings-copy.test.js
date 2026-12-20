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

assert.ok(discovery.includes('each member blog that switches feeds on has'), 'llms member-feed note is settings-qualified');
assert.ok(discovery.includes('Public Community comments appear only on public posts whose author leaves comments on'), 'llms details qualify public comments by post settings');

console.log('seo-settings-copy: ok');
