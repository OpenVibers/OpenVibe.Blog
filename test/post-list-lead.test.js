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

test('the renderer marks a bold lead-in list item, not a mid-sentence bold', () => {
    const { renderProse } = require('../server/render/blocks');
    const html = renderProse('- **First point.** The detail follows here.\n- Run the **migrate** step.\n- Plain item without a lead.\n', {});
    assert.match(html, /<li class="ov-list-lead"><strong>First point\.<\/strong>/, `lead-in shape: ${html}`);
    assert.match(html, /<li>Run the <strong>migrate<\/strong> step\.<\/li>/, `mid-sentence bold stays inline and unmarked: ${html}`);
    assert.ok(!/<li class="ov-list-lead">[^<]*Run the/.test(html), 'mid-sentence bold is not marked as a lead-in');
});

test('on a phone only marked lead-in strongs are their own line with spacing after them', () => {
    assert.ok(
        mediaBlocks.some((b) => /\.post-devblog li\.ov-list-lead strong:first-child\s*\{[^}]*display:\s*block/.test(b)),
        'a max-width: 640px rule puts .post-devblog li.ov-list-lead strong:first-child on its own line');
    assert.ok(
        !/\.post-devblog li > strong:first-child/.test(mediaBlocks.join('\n')),
        'the old bare li > strong:first-child rule must not match mid-sentence bolds');
});
