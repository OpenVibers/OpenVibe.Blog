'use strict';
// A post's title is never a commit message said again (the owner, 12-21: "Don't put generic shit like that. Make sure no
// blog has that"). The first four are what the blog really published on 12-18 to 12-21, with the commits they came from.
const assert = require('assert');
const { echoesCommit } = require('../server/patch-notes/text');
const e = (subject, repo = 'OpenVibers/OpenVibe.Publishing') => ({ subject, repo, service: 'publishing' });
for (const [title, subject] of [
    ['Layout fallback serves the shared summary, tagline-first title', 'Download: layout fallback serves the shared summary, tagline-first title (#88)'],
    ['One shared home summary within 160 chars', 'One shared home summary within 160 chars, searched-words-first title'],
    ['Add a For AI agents and developers section to the Live footer', 'Add a "For AI agents and developers" section to the Live footer (#1611)'],
    ['Add POST v1 audio transcribe for media objects', 'Add POST /v1/audio/transcribe for Media objects'],
]) assert.ok(echoesCommit(title, [e('Pin Shared 4.480.0'), e(subject)]), title);
// short-verbatim-subject: three words are the whole message too
for (const subject of ['Chat stays put', 'chat: stays put', 'Chat stays put (#12)']) assert.ok(echoesCommit(subject.startsWith('chat:') ? 'Stays put' : 'Chat stays put', [{ ...e(subject, 'OpenVibers/OpenVibe.Chat'), service: 'chat' }]), subject);
for (const title of ['Your player stays put', 'Your post shows its cover', 'The search box shows its edge', 'Every site opens faster on a phone'])
    assert.ok(!echoesCommit(title, [e('Player: keep the frame while chat is popped out'), e('Post cover: og:image from the first picture'), e('Search pill gets a 2 px ring')]), title);
assert.ok(!echoesCommit('', [e('x')]) && !echoesCommit('Hello', []));
console.log('patch-notes-title: a commit message is not a title; what a reader can do is');
