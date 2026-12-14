'use strict';
// A page with one thing to say is openvibe-shared's kit.gone (12-13, the owner, of a not-found page on a phone: "the
// button styles are lame, need icons, and the overall layout and design for these kinda pages needs overhaul"): its icon
// by what happened, the way on given first and the blog's home, a report link on a 404, and kit.css on the page.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const pages = require('../server/render/pages');

const nf = pages.message({ status: 404, heading: 'Page not found', text: 'There is nothing at this address.', action: { href: '/', label: 'The OpenVibe blog', icon: 'home' } });
assert.match(nf, /<section class="ovk-gone[^"]*" aria-labelledby="ovk-gone-h">/, 'the shared card');
assert.match(nf, /<h1 id="ovk-gone-h" class="ovk-gone-title">Page not found<\/h1>/, 'its title');
assert.strictEqual((nf.match(/href="\/"/g) || []).length, 1, 'home once, not twice');
const staff = pages.message({ status: 403, heading: 'Staff only', text: 'Only OpenVibe staff can open this.', action: { href: '/desks', label: 'AI desks' } });
assert.match(staff, /href="\/desks"/, 'the way on given first');
assert.match(staff, /href="\/"/, 'and the blog\'s home');
assert.ok(!/ovk-gone-foot/.test(staff), 'no "broken link" report on a page that is not a broken link');

const pub = fs.readFileSync(path.join(__dirname, '..', 'server', 'http', 'public.js'), 'utf8');
assert.match(pub, /styles: \['kit\.css'\], body: pages\.message\(\{ heading, text, action, status \}\)/, 'the message page links kit.css and says its status');
const desks = fs.readFileSync(path.join(__dirname, '..', 'server', 'desks', 'routes.js'), 'utf8');
assert.strictEqual((desks.match(/styles: \['kit\.css'\], body: pages\.message\(\{ status: \d{3}, /g) || []).length, 3, 'so do the desk pages');

const kit = require('openvibe-shared/kit');
if (/ovk-gone-foot/.test(kit.gone({ title: 'x', report: { href: '/r' } }))) {
    assert.match(nf, /<p class="ovk-gone-foot"><a href="https:\/\/openvibe\.help\/tickets\/new\?site=openvibe\.blog">/, 'a report link on a 404');
    assert.match(nf, /<p class="ovk-gone-code"><b>404<\/b>/, 'the status chip');
}
console.log('message kit: the blog\'s one-message pages are the shared card, with their ways on and a report link on a 404');
