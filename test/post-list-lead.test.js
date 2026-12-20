'use strict';
// Bold lead-in list items ("**Lead.** text", the owner's 2GP post, Open Plan Blog styling 12-18):
// on a phone the lead reads as its own line, with air under it, instead of crowding the first
// wrapped line. The renderer emits the lead as the item's first <strong>; the phone CSS below
// breaks after it. Desktop keeps the inline flow.
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');

const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'blog.css'), 'utf8');
const mediaBlocks = css.match(/@media \(max-width: 640px\) \{[\s\S]*?\n\}/g) || [];

test('the renderer emits a bold lead-in as the list item\'s first strong', () => {
    const { renderProse } = require('../server/render/blocks');
    const html = renderProse('- **First point.** The detail follows here.\n- Plain item without a lead.\n', {});
    assert.match(html, /<li><strong>First point\.<\/strong>/, `lead-in shape: ${html}`);
});

test('on a phone the lead-in strong is its own line with spacing after it', () => {
    assert.ok(
        mediaBlocks.some((b) => /\.post-devblog li > strong:first-child\s*\{[^}]*display:\s*block/.test(b)),
        'a max-width: 640px rule puts .post-devblog li > strong:first-child on its own line');
});
