'use strict';
/**
 * A post reads as written (12-10: the dev blog's "Every stream comes back now" broke every wrapped sentence mid-line,
 * and its results table came out as raw pipes). Post prose renders with openvibe-publishing 1.8.0's softBreaks (a
 * newline is a space; two trailing spaces or a backslash still break the line) and draws tables.
 *
 *   node test/post-soft-breaks-tables.test.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { renderProse } = require('../server/render/blocks');
const { renderMarkdownWithDetails } = require('../server/render/pages');

const wrapped = 'Last night started with two messages. A viewer kept getting\nChrome\'s "Page Unresponsive" on a live channel.';
const table = ['| | Old player | New player |', '|---|---|---|', '| HLS | never recovered | back in 1.2 s |'].join('\n');

for (const [name, render] of [['renderProse', renderProse], ['renderMarkdownWithDetails', renderMarkdownWithDetails]]) {
    const html = String(render(`${wrapped}\n\n${table}\n\nA forced  \nbreak`, {}));
    assert.ok(html.includes('A viewer kept getting Chrome&#39;s'), `${name}: a wrapped line is one sentence: ${html.slice(0, 200)}`);
    assert.ok(!/getting<br>/.test(html), `${name}: no break in the middle of a sentence`);
    assert.ok(html.includes('<div class="md-table"><table><thead><tr><th></th><th>Old player</th><th>New player</th></tr></thead>'), `${name}: the table draws`);
    assert.ok(html.includes('<td>HLS</td><td>never recovered</td><td>back in 1.2 s</td>'), `${name}: its rows`);
    assert.ok(/A forced<br>\s?break/.test(html), `${name}: two trailing spaces still break the line`);
}
const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'blocks.css'), 'utf8');
assert.ok(css.includes(':is(.post-body, .ovdb-sec-panel) .md-table { overflow-x: auto;'), 'a wide table scrolls inside the post, not the page, in both layouts');
console.log('post-soft-breaks-tables: wrapped prose reads as one paragraph, tables draw, forced breaks hold: passed');
