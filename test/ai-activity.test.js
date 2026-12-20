'use strict';
// Item 172 (Blog producer): publishing an AI-authored post to the public queues one anonymous
// public ai.activity (kind, site, minute-rounded time, counts — never an author, blog, post or
// title). Drafts, private/unlisted/members posts, human posts and other transitions queue none,
// so private activity never enters Network's public aggregates through Blog.
const assert = require('node:assert/strict');
const { activityOf, emitActivity } = require('../server/domain/ai-activity');

const NOW = Date.parse('2026-12-20T10:00:37.123Z');

assert.deepStrictEqual(
    activityOf({ action: 'published', visibility: 'public', authorshipMode: 'ai', nowMs: NOW }),
    { kind: 'blog.published', site: 'blog', at: '2026-12-20T10:00:00.000Z', counts: { posts: 1 }, actor: null },
    'a public AI publish is anonymous, minute-rounded counts only');

for (const [why, input] of [
    ['a draft/create names nothing', { action: 'created', visibility: 'public', authorshipMode: 'ai', nowMs: NOW }],
    ['an update names nothing', { action: 'updated', visibility: 'public', authorshipMode: 'ai', nowMs: NOW }],
    ['an unpublish names nothing', { action: 'unpublished', visibility: 'public', authorshipMode: 'ai', nowMs: NOW }],
    ['a private post never counts', { action: 'published', visibility: 'private', authorshipMode: 'ai', nowMs: NOW }],
    ['an unlisted post never counts', { action: 'published', visibility: 'unlisted', authorshipMode: 'ai', nowMs: NOW }],
    ['a members post never counts', { action: 'published', visibility: 'members', authorshipMode: 'ai', nowMs: NOW }],
    ['a human post is not AI activity', { action: 'published', visibility: 'public', authorshipMode: 'human', nowMs: NOW }],
    ['no authorship record names nothing', { action: 'published', visibility: 'public', authorshipMode: null, nowMs: NOW }],
]) assert.equal(activityOf(input), null, why);

(async () => {
    const sent = [];
    const outbox = { emit: async (env, opts) => { sent.push([env, opts]); return env; } };
    const env = await emitActivity(outbox, { action: 'published', visibility: 'public', authorshipMode: 'ai', nowMs: NOW, postId: 'post_secret', traceparent: 'tp-1' });
    assert.equal(sent.length, 1);
    assert.equal(env.event_type, 'ai.activity');
    assert.equal(env.visibility, 'public');
    assert.deepStrictEqual(env.actor, { type: 'service', id: 'blog' });
    assert.ok(!JSON.stringify(env.payload).includes('post_secret'), 'no post id in the public payload');
    assert.equal(await emitActivity(outbox, { action: 'published', visibility: 'private', authorshipMode: 'ai', nowMs: NOW, postId: 'post_secret' }), null);
    assert.equal(sent.length, 1, 'the private publish queued nothing');
    console.log('ai-activity (blog): public AI publish counts once, anonymously; private work never counts');
})().catch((e) => { console.error(e); process.exit(1); });
