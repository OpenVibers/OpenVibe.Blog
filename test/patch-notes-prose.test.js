'use strict';

const assert = require('node:assert/strict');
const { createAiDrafts } = require('../server/domain/ai-drafts');
const { scan } = require('../server/patch-notes/slop');
const { changeListOf } = require('../server/patch-notes/draft');
const { boot, check, done } = require('./helpers/boot');

const legacyCopy = '2 changes on Live; each is in the full list below.';
const cleanCopy = {
    title: 'Keep the conversation in view',
    dek: 'We kept chat next to the clip so you can watch the moment and see what everyone was saying.',
    body_markdown: '## Your chat stays with the clip\n\nWe kept the conversation in view while you watch a clip. It’s one small step toward making the moments you save feel like they did live.',
};

(async () => {
    await check('the classifier distinguishes the old composer from editorial prose', () => {
        for (const body of [legacyCopy, 'One change worth a look this round. The short version, then the details.']) {
            assert.ok(scan({ body }).blocking.length, body);
        }
        for (const body of ['To see it, open Live and pick a clip.', 'Two changes on Chat let us keep the thread in view.',
            'The short version, then the details. We kept your conversation next to the clip.',
            `We kept chat in view while you browse clips.\n\n<details>${legacyCopy}</details>`,
            `We kept chat in view while you browse clips.\n\n> ${legacyCopy}\n\n~~~text\n${legacyCopy}\n~~~`]) {
            assert.deepEqual(scan({ body }).blocking, [], body);
        }
        assert.ok(scan({ body: '- Live: 2\n- Run: 1' }).blocking.length);
    });

    let calls = 0;
    let result = 'throw';
    let actualWriter;
    const log = [];
    const writer = {
        enabled: false,
        rawDraft: async (viewer, blog, input, options) => {
            if (actualWriter) return actualWriter.rawDraft(viewer, blog, input, options);
            await options.beforeDispatch?.();
            calls++;
            if (result === 'throw') throw new Error('transient');
            return { workflow: { id: 'blog.draft_post', runId: 'test-patch-prose' }, output: result };
        },
    };
    const t = await boot({ aiDrafts: writer, env: { BLOG_AUTO_PUBLISH: 'on', BLOG_COVERS: '0' }, log: {
        log() {}, error() {}, warn: (line) => log.push(line),
    } });
    const db = { prepare: (...args) => t.ctx.store.db.prepare(...args) };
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
        await check('OAuth failures do not spend the writer budget, and recovery survives a restart', async () => {
            const day = '2026-09-01';
            const hash = 'a'.repeat(40);
            let authorized = false;
            let sent = 0;
            const fetchImpl = async (url, options) => {
                if (new URL(url).pathname === '/oauth/token') {
                    return authorized ? Response.json({ access_token: 'fixture', expires_in: 300 }) : Response.json({}, { status: 503 });
                }
                assert.equal(new URL(url).hostname, 'writer.test');
                if (options.method === 'GET') return Response.json({ citations: [] });
                sent++;
                return Response.json({ run: { id: 'test-patch-oauth', status: 'succeeded', workflow: { key: 'blog.draft_post' }, output: cleanCopy } }, { status: 201 });
            };
            const initWriter = () => createAiDrafts({ ...t.ctx, config: { ...t.ctx.config, aiUrl: 'http://writer.test' }, fetchImpl });
            actualWriter = initWriter();
            writer.enabled = true;
            try {
                await addEntry(hash, `${day}T02:00:00.000Z`);
                const entry = (await t.ctx.changelog.pendingEntries()).find((e) => e.sha === hash);
                const run = () => t.ctx.patchNotes.draftPending({ entries: [entry], bounded: true });
                const attempts = () => db.prepare('SELECT attempts FROM blog_patch_prose_attempts WHERE day = ?').get(day);
                for (let i = 0; i < 4; i++) {
                    assert.equal((await run()).reason, 'writer_failed');
                    t.clock.advance(3600000);
                }
                assert.equal(sent, 0);
                assert.ok(!await attempts(), 'OAuth failures leave the ledger untouched');
                authorized = true;
                await t.restart();
                actualWriter = initWriter();
                assert.equal((await run()).created, true);
                assert.equal(sent, 1);
                assert.equal(Number((await attempts()).attempts), 1);
            } finally {
                actualWriter = null;
                writer.enabled = false;
            }
        });
        await check('writer failures leave the day pending with a bounded persistent retry budget', async () => {
            await addEntry(sha, '2026-09-21T02:00:00.000Z');
            for (let i = 0; i < 5; i++) {
                assert.equal((await file()).reason, 'writer_unavailable');
                t.clock.advance(3600000);
            }
            assert.equal(calls, 0);
            const ledger = () => db.prepare('SELECT attempts FROM blog_patch_prose_attempts WHERE day = ?').get('2026-09-21');
            assert.ok(!(await ledger()), 'unavailable writer leaves the attempt ledger untouched');
            writer.enabled = true;
            assert.equal((await file()).reason, 'writer_failed', 'enabling the writer resumes immediately');
            t.clock.advance(3599999);
            assert.equal((await file()).reason, 'writer_retry_wait', 'one millisecond before the interval');
            t.clock.advance(1);
            result = { ...cleanCopy, body_markdown: legacyCopy };
            assert.equal((await file()).reason, 'writer_rejected');
            result = { ...cleanCopy, body_markdown: '## A heading with no body\n\n<details>Filler</details>' };
            t.clock.advance(3600000);
            assert.equal((await file()).reason, 'writer_missing_prose');
            t.clock.advance(3600000);
            result = 'throw';
            assert.equal((await file()).reason, 'writer_failed');
            t.clock.advance(3600000);
            await t.restart();
            assert.equal((await file()).reason, 'writer_retry_wait');
            assert.equal(calls, 4);
            assert.equal(Number((await ledger()).attempts), 4);
            assert.equal((await t.ctx.changelog.pendingEntries()).length, 1);
            assert.deepEqual(await t.ctx.patchNotes.autoPublish(), []);
            assert.equal(Number((await db.prepare('SELECT COUNT(*) AS n FROM blog_patch_note_drafts').get()).n), 1, 'only the recovered OAuth fixture has a draft');
            result = cleanCopy;
            const accepted = await t.ctx.patchNotes.draftPending();
            assert.equal(accepted.created, true, 'a manual retry can recover');
            assert.ok(accepted.doc.body.startsWith(cleanCopy.body_markdown));
            assert.ok(changeListOf(accepted.doc.body)?.includes(sha));
            assert.equal((await t.ctx.changelog.pendingEntries()).length, 0);
        });

        await check('successful automatic draft and fold share the persisted day budget', async () => {
            const at = '2026-09-22T02:00:00.000Z';
            await addEntry('e'.repeat(40), at);
            const first = await file();
            assert.equal(first.created, true);
            const before = calls;
            await addEntry('f'.repeat(40), at);
            const otherEntry = (await t.ctx.changelog.pendingEntries()).find((entry) => entry.sha === 'f'.repeat(40));
            const fold = () => t.ctx.patchNotes.draftPending({ entries: [otherEntry], bounded: true });
            assert.equal((await fold()).reason, 'writer_retry_wait');
            await t.restart();
            assert.equal((await fold()).reason, 'writer_retry_wait');
            assert.equal(calls, before);
            t.clock.advance(3600000);
            assert.deepEqual((await fold()).folded, [first.post.id]);
            assert.equal(calls, before + 1);
            const row = await db.prepare('SELECT attempts FROM blog_patch_prose_attempts WHERE day = ?').get('2026-09-22');
            assert.equal(Number(row.attempts), 2);
        });

        await check('the publish gate blocks the template on a member blog for everyone', async () => {
            const member = t.network.addUser('patchnotesmember');
            const other = t.network.addUser('notesreader');
            const { blog: memberBlog } = await t.ctx.blogs.ensureMemberBlog({ subject: member.subject, handle: 'patchnotesmember', title: 'A member blog' });
            const { post } = await t.ctx.posts.create({ kind: 'user', subject: member.subject }, memberBlog, {
                title: 'An ordinary member draft', body: legacyCopy, visibility: 'private',
            });
            const publish = (as) => t.get(`/api/v1/posts/${post.id}/publish`, { as, json: {} });
            assert.ok([401, 403].includes((await publish()).status));
            assert.ok([403, 404].includes((await publish(other)).status));
            const denied = await publish(t.network.serviceToken('without-publish', []));
            assert.ok([401, 403, 404].includes(denied.status));
            const blocked = await publish(member);
            assert.equal(blocked.status, 409);
            assert.equal(blocked.json().code, 'post.patch_template');
            const at = t.clock.now() + 60000;
            const schedule = (as) => t.get(`/api/v1/posts/${post.id}/schedule`, { as, json: { at } });
            assert.ok([401, 403].includes((await schedule()).status));
            assert.ok([403, 404].includes((await schedule(other)).status));
            assert.ok([401, 403, 404].includes((await schedule(t.network.serviceToken('without-schedule', []))).status));
            const rejected = await schedule(member);
            assert.equal(rejected.status, 409);
            assert.equal(rejected.json().code, 'post.patch_template');

            // A job from an earlier deployment still goes through the publication check at execution.
            await t.ctx.store.scheduler.schedule({ entityId: post.id, action: 'publish', runAt: at, revision: 1 });
            t.clock.advance(60000);
            await t.ctx.worker.scheduleTick();
            assert.equal((await t.ctx.posts.get(post.id)).published_revision, null);
            assert.match((await t.ctx.store.scheduler.jobs(post.id))[0].lastError, /old patch notes template/);

            const genuine = await t.ctx.posts.create({ kind: 'user', subject: member.subject }, memberBlog, {
                title: 'Two changes on Chat we love',
                body: `To see it, open a clip and look for the conversation beside the video.\n\n> ${legacyCopy}\n\n~~~text\n${legacyCopy}\n~~~`,
                tags: ['patch-notes'],
            });
            const accepted = await t.get(`/api/v1/posts/${genuine.post.id}/schedule`, { as: member, json: { at: t.clock.now() + 60000 } });
            assert.equal(accepted.status, 201, accepted.text);
            t.clock.advance(60000);
            await t.ctx.worker.scheduleTick();
            assert.equal((await t.ctx.posts.get(genuine.post.id)).state, 'published');
            const counts = await t.ctx.posts.create({ kind: 'user', subject: member.subject }, memberBlog, {
                title: 'The weekly list', body: '- Live: 2\n- Run: 1', series: 'Patch notes',
            });
            assert.equal((await t.get(`/api/v1/posts/${counts.post.id}/publish`, { as: member, json: {} })).status, 409);
            const due = t.clock.now() + 60000;
            assert.equal((await t.get(`/api/v1/posts/${counts.post.id}/schedule`, { as: member, json: { at: due } })).status, 409);
            await t.ctx.store.scheduler.schedule({ entityId: counts.post.id, action: 'publish', runAt: due, revision: 1 });
            t.clock.advance(60000);
            await t.ctx.worker.scheduleTick();
            assert.equal((await t.ctx.posts.get(counts.post.id)).published_revision, null);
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
            await addEntry('b'.repeat(40), '2026-09-22T03:00:00.000Z');
            await t.ctx.changelog.markEntries(await t.ctx.changelog.pendingEntries(), post.id);
            const url = t.ctx.publication.postUrl(blog, post);
            const path = new URL(url).pathname;
            const listed = await t.ctx.patchNotes.templateArchive();
            assert.deepEqual(listed.posts.map((item) => item.url), [url]);
            const publicCopy = await t.get(path);
            assert.equal(publicCopy.status, 200);
            assert.ok(publicCopy.text.includes('each is in the full list below'), 'the legacy body still serves from this URL');
            const before = calls;
            assert.equal((await t.ctx.patchNotes.rewrite(post.id, { bounded: true })).reason, 'writer_retry_wait');
            assert.equal(calls, before, 'a rewrite shares the automatic fold cooldown');
            t.clock.advance(3600000);
            const prepared = await t.ctx.patchNotes.rewrite(post.id, { bounded: true });
            assert.equal(calls, before + 1);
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
