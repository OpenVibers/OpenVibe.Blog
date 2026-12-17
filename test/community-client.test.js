'use strict';
/**
 * Blog's comments through openvibe-sdk/community (plan 10r step 2, 12-17): against a stand-in Community
 * and Network, the client reads a thread anonymously (no token), comments and reacts as the member with
 * Blog's write token (X-OV-Subject, the visitor's address forwarded), reads section reactions, and hides
 * a thread with the moderate token; a refusal keeps its status, code and words.
 *
 *   node test/community-client.test.js
 */
const assert = require('assert');
const http = require('http');
const { createCommunity } = require('../server/clients/community');

const seen = [];
const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
        seen.push({ method: req.method, url: req.url, auth: req.headers.authorization || null, subject: req.headers['x-ov-subject'] || null, forwardedFor: req.headers['x-forwarded-for'] || null, body });
        const json = (status, o) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
        if (req.url === '/oauth/token') {
            const scope = new URLSearchParams(body).get('scope') || '';
            return json(200, { access_token: scope.includes('moderate') ? 'tokm1' : 'tokw1', token_type: 'Bearer', expires_in: 3600 });
        }
        if (req.method === 'GET' && req.url.startsWith('/api/v1/comments/threads/cth_X?')) return json(200, { thread: { id: 'cth_X' }, comments: [{ id: 1, message: 'hi' }], next_cursor: null });
        if (req.method === 'POST' && req.url === '/api/v1/comments/threads/cth_X/comments') {
            if (JSON.parse(body).message === 'spam') return json(422, { code: 'comments.refused', detail: 'That looks like spam' });
            return json(201, { comment: { id: 2, message: JSON.parse(body).message } });
        }
        if (req.method === 'PATCH' && req.url === '/api/v1/comments/55') return json(200, { comment: { id: 55, message: JSON.parse(body).message } });
        if (req.method === 'DELETE' && req.url === '/api/v1/comments/55') return json(200, { ok: true });
        if (req.method === 'GET' && req.url === '/api/v1/comments/threads/cth_X/section-reactions') return json(200, { sections: { intro: { up: 3, down: 1 }, odd: { up: 'x' } } });
        if (req.method === 'POST' && req.url === '/api/v1/comments/threads/cth_X/section-reactions') return json(200, { ok: true, ...JSON.parse(body) });
        if (req.method === 'PUT' && req.url === '/api/v1/comments/threads/cth_X/visibility') return json(200, { thread: { id: 'cth_X', visibility: JSON.parse(body).visibility } });
        json(404, { code: 'not_found' });
    });
});

(async () => {
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${server.address().port}`;
    const store = { discussion: { get: async (id) => (id === 'p1' ? { threadId: 'cth_X' } : null) } };
    const config = { community: { internalUrl: url, publicUrl: 'https://openvibe.community' }, oauth: { clientId: 'blog', clientSecret: 'secret' }, networkInternalUrl: url };
    const community = createCommunity({ store, config });
    const subject = 'usr_01M9PEV4SRA6K394AM27781Q4X';
    try {
        assert.strictEqual(community.enabled, true);
        const page = await community.readThread('cth_X', { after: 'c1', ctx: { forwardedFor: '203.0.113.9' } });
        assert.strictEqual(page.comments[0].message, 'hi');
        const read = seen.find((r) => r.method === 'GET' && r.url.includes('after='));
        assert.strictEqual(read.url, '/api/v1/comments/threads/cth_X?after=c1');
        assert.strictEqual(read.auth, null, 'a public read carries no token');
        assert.strictEqual(read.forwardedFor, '203.0.113.9', 'the visitor’s address is forwarded');

        const out = await community.comment('cth_X', subject, { message: 'nice post', parentId: 7 }, { forwardedFor: '203.0.113.9' });
        assert.strictEqual(out.comment.message, 'nice post');
        const post = seen.find((r) => r.method === 'POST' && r.url.endsWith('/comments'));
        assert.strictEqual(post.auth, 'Bearer tokw1', 'Blog’s write token');
        assert.strictEqual(post.subject, subject, 'as the member');
        assert.strictEqual(post.forwardedFor, '203.0.113.9');
        assert.deepStrictEqual(JSON.parse(post.body), { message: 'nice post', parent_id: 7 });

        const edited = await community.editComment('55', subject, { message: 'fixed' });
        assert.strictEqual(edited.comment.message, 'fixed');
        assert.strictEqual(seen.find((r) => r.method === 'PATCH').subject, subject);
        await community.deleteComment('55', subject);
        assert.ok(seen.some((r) => r.method === 'DELETE' && r.url === '/api/v1/comments/55'), 'delete as the member');

        const counts = await community.sectionReactions({ id: 'p1', visibility: 'public' });
        assert.deepStrictEqual(counts, { intro: { up: 3, down: 1 }, odd: { up: 0, down: 0 } }, 'section counts, sanitized');
        assert.deepStrictEqual(await community.sectionReactions({ id: 'p1', visibility: 'members' }), {}, 'no thread, no counts, for a non-public post');
        const reaction = await community.reactToSection({ id: 'p1' }, null, subject, 'intro', 1);
        assert.strictEqual(reaction.ok, true);
        const reactPost = seen.find((r) => r.method === 'POST' && r.url.endsWith('/section-reactions'));
        assert.deepStrictEqual(JSON.parse(reactPost.body), { section_id: 'intro', value: 1 });
        assert.strictEqual(reactPost.subject, subject);
        await assert.rejects(community.reactToSection({ id: 'p2' }, null, subject, 'intro', 1), (e) => e.status === 409, 'a post with no thread cannot be reacted to');

        await assert.rejects(community.comment('cth_X', subject, { message: 'spam' }),
            (e) => e.status === 422 && e.code === 'comments.refused' && /spam/.test(e.message), 'a refusal keeps its status, code and words');

        assert.strictEqual(await community.setThreadVisibility({ id: 'p1' }, 'hidden'), true);
        const put = seen.find((r) => r.method === 'PUT');
        assert.strictEqual(put.auth, 'Bearer tokm1', 'the moderate token');
        assert.deepStrictEqual(JSON.parse(put.body), { visibility: 'hidden' });
        assert.strictEqual(await community.setThreadVisibility({ id: 'p2' }, 'hidden'), false, 'no stored thread: nothing to hide');

        // Unreachable Community is a 503, never an invented empty thread.
        const dead = createCommunity({ store, config: { ...config, community: { ...config.community, internalUrl: 'http://127.0.0.1:1' } } });
        await assert.rejects(dead.readThread('cth_X'), (e) => e.status === 503, 'unreachable reads as 503');
        console.log('community-client: an anonymous read, a member comment with the write token, edits, section reactions, a moderator hide, refusals kept');
    } finally { server.close(); }
})().catch((e) => { console.error(e); process.exit(1); });
