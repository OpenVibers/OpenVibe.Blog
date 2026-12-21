'use strict';

const assert = require('node:assert/strict');
const { scan } = require('../server/patch-notes/slop');
const { changeListOf } = require('../server/patch-notes/draft');
const { boot, check, done } = require('./helpers/boot');

const cleanCopy = {
    title: 'Keep the conversation in view',
    dek: 'We kept chat next to the clip so you can watch the moment and see what everyone was saying.',
    body_markdown: '## Your chat stays with the clip\n\nWe kept the conversation in view while you watch a clip. It’s one small step toward making the moments you save feel like they did live.',
};

(async () => {
    await check('the old patch notes sentences block on any blog', () => {
        for (const body of ['Each is in the full list below.', 'To see it, open Live and Run.', '2 changes on Live and Run.',
            'One change on Chat.', 'Worth a look this round.', 'The short version, then the details.']) {
            assert.ok(scan({ body }).blocking.length, body);
        }
        assert.ok(scan({ body: '- Live: 2\n- Run: 1' }).blocking.length);
        assert.deepEqual(scan({ body: 'We kept chat in view while you browse clips.\n\n<details>2 changes on Live</details>' }).blocking, []);
    });

    let calls = 0;
    let result = 'throw';
    const log = [];
    const writer = {
        enabled: false,
        rawDraft: async () => {
            calls++;
            if (result === 'throw') throw new Error('transient');
            return { workflow: { id: 'blog.draft_post', runId: 'test-patch-prose' }, output: result };
        },
    };
    const t = await boot({ aiDrafts: writer, env: { BLOG_AUTO_PUBLISH: 'on', BLOG_COVERS: '0' }, log: {
        log() {}, error() {}, warn: (line) => log.push(line),
    } });
    const db = t.ctx.store.db;
    const sha = 'c'.repeat(40);
    const subject = 'Keep chat visible on the clip page';
    const commits = `## The full list\n\n<details>\n<summary>The commits behind these stories</summary>\n\n- [${subject}](https://github.com/OpenVibers/OpenVibe.Live/commit/${sha})\n</details>`;
    const addEntry = (hash, at) => db.prepare(`INSERT INTO changelog_entries
        (service, repo, sha, subject, author, committed_at, deployed_at, release, release_lines, major, message_body, files)
        VALUES ('live', 'OpenVibers/OpenVibe.Live', ?, ?, 'OpenVibers', ?, ?, 'r1', 1, 0, ?, '[]')`)
        .run(hash, subject, at, at, subject);
    try {
        const owner = { kind: 'user', subject: t.official.subject };
        const pipeline = { kind: 'service', service: 'svc:patch-notes', origin: 'patch-notes', subject: t.official.subject };
        const blog = await t.ctx.blogs.ensureOfficial();
        const file = () => t.ctx.patchNotes.draftPending({ bounded: true });
        await check('writer failures leave the day pending with a bounded persistent retry budget', async () => {
            await addEntry(sha, '2026-09-21T02:00:00.000Z');
            assert.equal((await file()).created, false, 'no fallback post');
            assert.equal((await file()).reason, 'writer_retry_wait');
            writer.enabled = true;
            t.clock.advance(3600001);
            assert.equal((await file()).reason, 'writer_failed');
            result = { ...cleanCopy, body_markdown: 'To see it, open Live and Run.' };
            t.clock.advance(3600001);
            assert.equal((await file()).reason, 'writer_rejected');
            result = { ...cleanCopy, body_markdown: '## A heading with no body\n\n<details>Filler</details>' };
            t.clock.advance(3600001);
            assert.equal((await file()).reason, 'writer_missing_prose');
            t.clock.advance(3600001);
            await t.restart();
            assert.equal((await file()).reason, 'writer_retry_wait');
            assert.equal(calls, 3);
            assert.ok(log.some((line) => line.includes('4/4')));
            assert.equal((await t.ctx.changelog.pendingEntries()).length, 1);
            assert.deepEqual(await t.ctx.patchNotes.autoPublish(), []);
            assert.equal(Number((await db.prepare('SELECT COUNT(*) AS n FROM blog_patch_note_drafts').get()).n), 0);
            result = cleanCopy;
            const accepted = await t.ctx.patchNotes.draftPending();
            assert.equal(accepted.created, true, 'a manual retry can recover');
            assert.ok(accepted.doc.body.startsWith(cleanCopy.body_markdown));
            assert.ok(changeListOf(accepted.doc.body)?.includes(sha));
            assert.equal((await t.ctx.changelog.pendingEntries()).length, 0);
        });

        await check('the publish gate blocks the template on a member blog for everyone', async () => {
            const member = t.network.addUser('patchnotesmember');
            const other = t.network.addUser('notesreader');
            const { blog: memberBlog } = await t.ctx.blogs.ensureMemberBlog({ subject: member.subject, handle: 'patchnotesmember', title: 'A member blog' });
            const { post } = await t.ctx.posts.create({ kind: 'user', subject: member.subject }, memberBlog, {
                title: 'An ordinary member draft', body: 'To see it, open Live and Run.', visibility: 'private',
            });
            const publish = (as) => t.get(`/api/v1/posts/${post.id}/publish`, { as, json: {} });
            assert.ok([401, 403].includes((await publish()).status));
            assert.ok([403, 404].includes((await publish(other)).status));
            const denied = await publish(t.network.serviceToken('without-publish', []));
            assert.ok([401, 403, 404].includes(denied.status));
            const blocked = await publish(member);
            assert.equal(blocked.status, 409);
            assert.equal(blocked.json().code, 'post.patch_template');
            assert.equal((await t.get(`/@${memberBlog.handle}/${post.slug}`)).status, 404);
        });

        await check('a published template is revised at the same URL with the exact original list after approval', async () => {
            const authorship = { mode: 'imported', importedFrom: { label: 'Fixture' } };
            const { post, revision } = await t.ctx.posts.create(pipeline, blog, {
                title: 'An older post with a list', body: `We kept chat in view.\n\n${commits}`,
                series: 'Patch notes', authorship,
            });
            const publishedAt = t.clock.now() - 86400000;
            await t.ctx.posts.publish(owner, post, { revision: revision.number, at: publishedAt });
            const livePost = await t.ctx.posts.get(post.id);
            const old = await t.ctx.posts.update(pipeline, livePost, {
                body: `2 changes on Live; each is in the full list below.\n\n${commits}`,
                authorship, expectedRevision: revision.number,
            });
            await db.prepare(`INSERT INTO blog_patch_note_drafts (post_id, blog_id, stories, entries, checks, created_at, updated_at)
                VALUES (?, ?, '[]', '[]', '{}', ?, ?)`).run(post.id, blog.id, t.clock.now(), t.clock.now());
            // Point the public fixture at the old copy as it did before the gate existed.
            await db.prepare('UPDATE blog_posts SET published_revision = ? WHERE id = ?').run(old.revision.number, post.id);
            await addEntry('b'.repeat(40), '2026-09-20T03:00:00.000Z');
            await t.ctx.changelog.markEntries(await t.ctx.changelog.pendingEntries(), post.id);
            const url = t.ctx.publication.postUrl(blog, post);
            const path = new URL(url).pathname;
            const listed = await t.ctx.patchNotes.templateArchive();
            assert.deepEqual(listed.posts.map((item) => item.url), [url]);
            const publicCopy = await t.get(path);
            assert.equal(publicCopy.status, 200);
            assert.ok(publicCopy.text.includes('each is in the full list below'), 'the legacy body still serves from this URL');
            const prepared = await t.ctx.patchNotes.rewrite(post.id);
            assert.ok(prepared.rewritten, JSON.stringify(prepared));
            assert.equal(prepared.url, url);
            assert.ok((await t.get(path)).text.includes('each is in the full list below'), 'the pending rewrite stays out of the public body');
            assert.equal(await t.ctx.patchNotes.publishRewrite(post.id, prepared.revision), false);
            const current = await t.ctx.posts.get(post.id);
            await t.ctx.posts.review(owner, current, { revision: prepared.revision, decision: 'approved', note: 'Checked against the changes' });
            assert.equal(await t.ctx.patchNotes.publishRewrite(post.id, prepared.revision), true);
            const live = await t.ctx.posts.get(post.id);
            assert.equal(t.ctx.publication.postUrl(blog, live), url);
            assert.equal(Number(live.published_at), publishedAt);
            assert.equal(changeListOf((await t.ctx.posts.revision(live, live.published_revision)).content), commits);
            const page = await t.get(path);
            assert.equal(page.status, 200);
            assert.match(page.text, /conversation in view/);
            assert.doesNotMatch(page.text, /each is in the full list below/);
            assert.deepEqual((await t.ctx.patchNotes.templateArchive()).posts, []);
        });
    } finally {
        await t.close();
    }
    done();
})().catch((err) => { console.error(err); process.exit(1); });
