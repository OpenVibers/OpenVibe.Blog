'use strict';
// A public post ends with Elsewhere on OpenVibe (plan 10r(c), 12-12; Shared ov-related.js, 4.419.0), in both layouts; an
// unlisted, members-only or private post shows none, so its title never goes to a search.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { relatedPlace } = require('../server/render/pages');
assert.strictEqual(relatedPlace({ visibility: 'public', title: 'A <b> post' }, null), '<section class="bl-related" data-ov-related data-q="A &lt;b&gt; post" data-site="openvibe.blog" data-limit="6"></section>');
assert.ok(relatedPlace({ visibility: 'public', title: 'old' }, { title: 'New title' }).includes('data-q="New title"'), 'the revision title first');
for (const v of ['unlisted', 'members', 'private']) assert.strictEqual(relatedPlace({ visibility: v, title: 'x' }, null), '', v);
const src = fs.readFileSync(path.join(__dirname, '..', 'server', 'render', 'pages.js'), 'utf8');
assert.strictEqual((src.match(/\$\{raw\(relatedPlace\(post, rev\)\)\}/g) || []).length, 2, 'both layouts');
console.log('post-related: a public post asks for the same elsewhere on OpenVibe, in both layouts');
