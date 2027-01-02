'use strict';
/**
 * M7-2 audit (owner, 12-20) on openvibe.blog: home + a post measured live at 390+1280 dark/light.
 * The one Blog-owned, unheld finding is the post time's calendar glyph at 15px beside its date words
 * (the beside-words band is 18-24px). The rest of the audit's small boxes are by design (stretched
 * card links, the lone-link touch expansion, tag chips already 44px on coarse pointers) or owned by
 * openvibe-shared (devblog cover/tag styles, navbar, footer) or held files (public/css/blog.css by
 * #582/#588): recorded in the PR, not touched here.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'post-time.css'), 'utf8');

assert.ok(/\.ov-ts-ic \{ align-self: center; width: 18px; height: 18px;/.test(css), 'the calendar glyph is 18px beside its date');
assert.ok(!/\.ov-ts-ic \{ width: 15px/.test(css), 'no 15px glyph left');

console.log('blog-audit-fixes: post-time glyph 18px (the rest of the blog audit is Shared/held, recorded in the PR)');
