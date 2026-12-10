'use strict';
// Chips on a touch screen (12-09, UI note #379: an article's Devblog category chip measured 79 x 32 px, its topic chips
// the same 32 px; only the home kicker's chips were 44). Every .chip is a 44 px target on a touch screen.
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');

test('every chip is a 44 px target on a touch screen', () => {
    const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'blog.css'), 'utf8');
    const blocks = css.match(/@media \(pointer: coarse\) \{[\s\S]*?\n\}/g) || [];
    assert.ok(blocks.some((b) => /(^|[\s,{])\.chip\s*,/.test(b) && /min-height: 44px/.test(b)), 'a touch-screen rule sets every .chip to 44 px');
});
