'use strict';
// The phone's bottom bar (12-09, UI note #382: Blog was one of four sites without it). Every page hands the navbar the
// main places, each with a glyph.
const assert = require('node:assert/strict');
const test = require('node:test');
const seo = require('openvibe-publishing/seo');
const { renderPage } = require('../server/render/layout');

test('every page gives the phone app bar Blog, AI desks and Write, each with a glyph', () => {
    const decision = seo.evaluate({ state: 'published', visibility: 'public', canonicalUrl: 'https://openvibe.blog/', wordCount: 0, noindex: false }, { policy: { minWords: 0 }, now: Date.now() });
    const html = renderPage({ config: { baseUrl: 'https://openvibe.blog' }, path: '/', decision, title: 'OpenVibe.Blog', body: '<p>x</p>' });
    const m = html.match(/"appBar":(\[[^\]]*\])/);
    assert.ok(m, 'the navbar is given an app bar');
    const bar = JSON.parse(m[1]);
    assert.deepEqual(bar.map((t) => t.href), ['/', '/desks', '/auth/login?next=%2Fwrite']);
    assert.ok(bar.every((t) => /^[a-z][a-z0-9-]*$/.test(t.icon)), 'each place has a glyph');
});
