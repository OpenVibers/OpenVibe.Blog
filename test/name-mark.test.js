'use strict';
// 12-16, the owner: names wear their inventory items everywhere. Blog's rendered names carry data-ov-subject when a
// valid Network subject is known, else data-ov-user; AI, anonymous and invalid names stay unmarked.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { nameAttr, markAttr } = require('../server/render/name-mark');
const pages = require('../server/render/pages');
const S = 'usr_01JZ0000000000000000000AAA';
const U = ' alice';

assert.strictEqual(nameAttr({ subject: S, username: 'alice' }), ` data-ov-subject="${S}"`);
assert.strictEqual(nameAttr({ author_subject: S }), ` data-ov-subject="${S}"`);
assert.strictEqual(nameAttr({ username: 'alice' }), ' data-ov-user="alice"');
assert.strictEqual(nameAttr({ subject: 'usr_bad', username: 'alice' }), ' data-ov-user="alice"');
assert.strictEqual(nameAttr({ username: 'not a name' }), '');
assert.strictEqual(nameAttr({ subject: S, username: 'alice', is_ai: true }), '');
assert.strictEqual(nameAttr({ subject: S, username: 'alice', origin: 'ai' }), '');
assert.strictEqual(nameAttr({ username: 'alice', is_anon: true }), '');
assert.strictEqual(nameAttr(null), '');
assert.strictEqual(String(markAttr({ username: 'alice' })), ' data-ov-user="alice"');

const when = '2026-01-02T03:04:00Z';
const list = String(pages.postList([{
    post: { published_at: Date.parse(when) }, rev: { number: 1, fields: { title: 'T', summary: 'S' }, content: '' },
    url: '/@a/t', author: { name: 'Alice', url: '/@a/authors/alice', subject: S, username: 'alice' },
}]));
assert.ok(list.includes(`<a href="/@a/authors/alice" data-ov-subject="${S}">Alice</a>`), 'post list byline marked');
assert.ok(!list.includes('data-ov-subject="usr_bad"'), 'invalid subject never marked');

const base = {
    blog: { kind: 'member', title: 'A blog' }, blogUrl: '/@a',
    post: { id: 1, published_at: when, first_published_at: when, state: 'published' },
    rev: { number: 1, fields: { title: 'A post', summary: 's' }, content: 'Hello.', createdAt: when },
    author: { name: 'Alice', url: '/@a/authors/alice', subject: S, username: 'alice' },
    tags: [], categories: [], attachments: [], citations: [], disclosure: null, decisionNote: null, canEdit: false,
    urlFor: () => '', shareUrl: 'https://openvibe.blog/@a/post', breadcrumbs: [], jsonUrl: '/@a/post.json',
    postPath: '/@a/post', csrf: '', signedIn: false, viewerSubject: null, loginUrl: '/auth/login',
    series: null, bodyOptions: {},
};
const comments = {
    state: 'ok', thread: { id: 'cth_1', visibility: 'public' }, nextCursor: null,
    comments: [
        { id: 1, deleted: false, origin: 'user', author: { subject: S, username: 'alice' }, display_name: 'Alice', message: 'hi', created_at: when, replies: [] },
        { id: 2, deleted: false, origin: 'user', author: null, display_name: 'Anonymous', message: 'yo', created_at: when, replies: [] },
        { id: 3, deleted: false, origin: 'ai', author: { subject: S, username: 'alice' }, display_name: 'Alice', message: 'ai', created_at: when, replies: [] },
    ],
};
const page = String(pages.postPage({ ...base, comments }));
assert.ok(page.includes(`By <a href="/@a/authors/alice" rel="author" data-ov-subject="${S}">Alice</a>`), 'post byline marked');
assert.ok(page.includes(`<strong data-ov-subject="${S}">Alice</strong>`), 'comment author marked');
assert.ok(page.includes('<strong>Anonymous</strong>'), 'anonymous comment unmarked');
assert.ok(page.includes('<strong>Alice</strong> <span class="badge">AI</span>'), 'AI comment unmarked');

const teaser = String(pages.membersTeaser({
    teaser: { id: 1, title: 'Members', summary: 's', blog: { url: '/@b', title: 'B' }, owner: { name: 'Owner', username: 'owner', subject: S }, join_url: null },
    signedIn: false, loginUrl: '/login',
}));
assert.ok(teaser.includes(`members of <span data-ov-subject="${S}">Owner</span> on OpenVibe.VIP`), 'members teaser owner marked');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
assert.ok(read('server/http/public.js').includes('headingPerson: person'), 'author page heading carries the person');
assert.ok(read('server/render/pages.js').includes('<h1${markAttr(headingPerson)}>${heading}</h1>'), 'collection h1 marks the author');
assert.ok(read('server/render/home.js').includes('<span${markAttr(author)}>${author.name}</span>'), 'home post card author marked');
assert.ok(read('server/http/public.js').includes('subject: person.subject || post.author_subject || null'), 'post page author carries the subject');
assert.ok(read('server/render/editor.js').includes('Signed in as <strong${markAttr({ subject: viewer.subject, username: viewer.user && viewer.user.username })}>'), 'write home signed-in name marked');
assert.ok(read('server/render/editor.js').includes('<li><span${markAttr({ subject: m.subject, username: p && p.username })}>'), 'members list name marked');
console.log('name-mark passed');


const archive = String(pages.postList([{
    post: { published_at: Date.parse(when) }, rev: { number: 1, fields: { title: 'OpenRestream launch', summary: 'S' }, content: '' },
    url: '/@a/t', author: { name: 'Alice', url: '/@a/authors/alice', subject: S, username: 'alice' },
}]));
assert.ok(archive.includes('OpenRe.Stream launch'), 'archive displays modern name');
assert.ok(!archive.includes('OpenRestream'), 'historical spelling normalized');
assert.ok(archive.includes('href="/@a/t"'), 'renamed archive title still links to the same post');
const article = String(pages.postPage({ ...base, rev: { ...base.rev, fields: { ...base.rev.fields, title: 'OpenRestream launch' } } }));
assert.ok(article.includes('OpenRestream launch'), 'article heading keeps the historical title');
assert.ok(!article.includes('OpenRe.Stream launch'), 'article heading is not rewritten');
