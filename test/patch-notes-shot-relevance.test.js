'use strict';
// A patch notes picture shows the page its story is about (12-13, the owner's phone: "A community badge in stream chat"
// showed openvibe.ai's home, Exchange's front page, captioned "Ai's home": any page of any site a story named could be
// picked, the most-changed won). A page goes with a story only when that site's own entries in it are about the page;
// nothing relevant, no picture.
const assert = require('assert');
const { relevantPage, captionFor } = require('../server/patch-notes/shots');

const story = {
    title: 'A community badge in stream chat',
    sites: ['ai', 'live'],
    entries: [
        { service: 'live', subject: 'Stream chat: a community badge is Media\'s 96 px raster' },
        { service: 'ai', subject: 'Community offers lead with plain words and link to How OpenVibe works' },
    ],
};
assert.strictEqual(relevantPage(story, 'ai|/|desktop'), false, 'openvibe.ai\'s home is not what this story is about');
assert.strictEqual(relevantPage(story, 'live|/|desktop'), false, 'nor is Live\'s home: the badge is in stream chat');
assert.strictEqual(relevantPage(story, 'live|/chat|phone'), true, 'Live\'s chat page is');
assert.strictEqual(relevantPage(story, 'exchange|/|desktop'), false, 'a site the story has no entry for never');

const home = { sites: ['live'], entries: [{ service: 'live', subject: 'Home: Go live\'s white words readable in every theme' }] };
assert.strictEqual(relevantPage(home, 'live|/|phone'), true, 'a home page change shows the home');
const front = { sites: ['news'], entries: [{ service: 'news', subject: 'The front page leads with the day\'s top story' }] };
assert.strictEqual(relevantPage(front, 'news|/|desktop'), true, '"front page" is the home too');

const rundown = { sites: ['live'], entries: [{ service: 'live', subject: 'The Rundown: topic pages wait out a daily allowance' }] };
assert.strictEqual(relevantPage(rundown, 'live|/rundown|desktop'), true, 'a page named by its path');
assert.strictEqual(relevantPage(rundown, 'live|/content|desktop'), false, 'another page of the same site is not');
const clips = { sites: ['live'], entries: [{ service: 'live', subject: 'A clip card shows its length' }] };
assert.strictEqual(relevantPage(clips, 'live|/clips|phone'), true, 'a plural path matches the singular word');
assert.strictEqual(relevantPage(clips, 'live|/@alex|phone'), false, 'a person\'s page is never matched by its name');

// The caption names the site as it is called.
const cap = captionFor({ before: null, after: { metadata: { service: 'ai', path: '/' } }, viewport: 'desktop', date: '2026-12-11', whatChanged: 'X' });
assert.ok(/AI's home/.test(cap) && !/Ai's/.test(cap), `the caption says AI: ${cap}`);
console.log('patch notes shot relevance: a picture only of the page its story is about; AI named AI');
