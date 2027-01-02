'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createChangelog } = require('../server/changelog');
const { createAiDrafts } = require('../server/domain/ai-drafts');
const { scan } = require('../server/patch-notes/slop');
const { changeListOf } = require('../server/patch-notes/draft');
const { boot, check, done } = require('./helpers/boot');

const legacyCopy = '2 changes on Live; each is in the full list below.';
const alsoShipped = '## Also shipped\n\n- ' + legacyCopy;
const nextUp = '## What’s next\n\n- ' + legacyCopy;
const countsTable = '| Site | Changes |\n| --- | ---: |\n| Live | 2 |\n| Run | 1 |';
const sourceList = '## The full list\n\n<details>\n<summary>The commits behind these stories</summary>\n\n- Clips keep their conversation.\n</details>';
const nonNarrative = [
    ['leading counts', '- 2 Live changes\n- 1 Run fix'],
    ['parenthesized counts', '- Live (2 changes)\n- Run (1)'],
    ['mixed totals', '- Live: 2 changes, Run — 1 fix\n- 3 total'],
    ['caption before table', `Here's what shipped this week.\n\n${countsTable}`],
    ['caption before sources', `The full list is below.\n\n${sourceList}`],
    ['site count without punctuation', '- Live 2 changes\n- Run 1 fix'],
    ['count on each site', '- 2 on Live\n- 1 on Run'],
    ['release totals as a sentence', 'We shipped 2 fixes in Live and 1 update in Run.'],
    ['generic narrated table', 'Below is a list of this week’s changes.\n\n' + countsTable],
    ['generic narrated fold', 'Scroll down for the full list.\n\n' + sourceList],
    ['category counts', '- Live: 2 accessibility fixes\n- Run: 1 performance update'],
    ['time-led totals', 'This week: 2 fixes on Live and 1 update in Run.'],
    ['dated totals in front', 'Dec. 20, 2026: 2 accessibility fixes and 1 performance update.'],
    ['dated totals in parentheses', 'We shipped 3 updates (2026-12-20).'],
    ['inverted totals', 'Across Live and Run, we shipped 3 updates.'],
    ['site totals only', 'We changed 2 sites this week.'],
    ['only table directions', 'The changes are in the table below.\n\n' + countsTable],
    ['only source directions', 'You can see all the changes below.\n\n' + sourceList],
    ['multiword category labels', '- Playback quality: 2 fixes\n- Reader controls: 1 update'],
    ['multiword count category', 'Live: 2 user-facing response time fixes.'],
    ['reported grand total', 'We shipped a total of 3 updates across Live and Run.'],
    ['dated inverted total', 'On December 20, 2 updates shipped across Live and Run.'],
    ['scoped total', 'We shipped 3 fixes across these two sites.'],
    ['inverted multi-site label', 'Live and Run: 3 updates in all.'],
    ['counts with a source direction', 'We shipped 3 updates; see the full list below.'],
    ['generic direction to table', "See the table below for the full list.\n\n" + countsTable],
    ['generic release caption', 'Here’s what changed in this release.\n\n' + sourceList],
    ['generic highlights caption', "Release highlights are listed below.\n\n" + countsTable],
    ['generic breakdown caption', "See the breakdown below.\n\n" + countsTable],
    ['only a sourced commit', alsoShipped],
    ['only a sourced PR title', nextUp],
    ['quotes and fenced text alone', '> Clips keep the conversation nearby while you watch.\n\n~~~text\nThis is a code example.\n~~~'],
    ['qualified count across apps', '3 fixes across the mobile apps.'],
    ['generic table pointer', 'Check the table below.\n\n' + countsTable],
    ['generic pointers to everything', 'Everything is in the table. The table has the details.\n\n' + countsTable],
    ['audience-labelled counts', '- For signed-in members: 2 fixes\n- Mobile users (1 fix)'],
];
const readerProse = [
    ['numeric lead in a paragraph', '2 changes in Live let moderators keep chat beside the clip while the queue catches up.'],
    ['numeric lead for readers', '2 fixes for viewers stop comments disappearing when the clip starts again.'],
    ['short numeric prose with a modal', '2 people can update.'],
    ['short numeric prose describing a real change', '2 tabs show updates.'],
    ['documented changes in a list', '- 2 fixes for viewers keep clips playing while you scroll.\n- Live 2 changes'],
    ['numeric and dated reader result', 'Dec. 20, 2026: 2 fixes for viewers stop chat disappearing when a clip restarts.'],
    ['editorial inverse with scope', 'Across Live and Run, we changed 2 screens so keyboard focus stays with the player.'],
    ['table explains reader choice', 'The table now shows which clips keep their conversation while you watch.\n\n' + countsTable],
    ['total with a concrete result', 'We shipped a total of 3 updates so clips keep playing while you scroll.'],
    ['count and effect after a label', 'Playback quality: 2 fixes keep the captions in sync when a clip restarts.'],
    ['counts with reader benefit', 'We shipped 3 updates; clips now keep playing while you scroll.'],
    ['table direction with reader benefit', 'See the table below to find which clips keep their captions when you rewind.'],
    ['reader prose and quoted commit', 'Chat now stays beside the clip while you watch.\n\n' + alsoShipped],
    ['reader prose and quoted PR', 'Chat now stays beside the clip while you watch.\n\n' + nextUp],
    ['same-level editorial reset after quotes', "## What's next\n\n### Live\n\n- " + legacyCopy
        + '\n\n## Watching clips\n\nChat now stays beside the clip while you watch.'],
    ['real prose with examples and sources', 'Clips now keep the conversation nearby while you watch.'
        + '\n\n> ' + legacyCopy + '\n\n~~~text\n' + legacyCopy + '\n~~~\n\n' + countsTable + '\n\n' + sourceList],
    ['reader outcome labels a count', 'Captions stay in sync: 2 fixes'],
    ['reader outcomes label counts', '- Replays load faster — 2 fixes\n- Uploads resumed after a dropped connection (1 fix)'],
];
// The classifier alone, for more shapes than the mounted matrix can afford.
const qualifiedCounts = ['3 fixes across the mobile apps.', 'Three small fixes in the iOS app.',
    '5 fixes across the web and mobile apps.', '3 fixes for Android and iOS users.', 'We shipped 3 fixes across the mobile apps; check the table below.',
    'Check the table below.', 'The table has the details.', 'Everything is in the table.', 'The table below has everything.',
    'More in the table.', 'Have a look at the table.', 'Take a look at the table below.', 'See the table below for Live and Run.',
    'What we shipped: 3 fixes', 'Bugs fixed: 3', 'Live scheduled posts: 2 fixes', 'Saved posts: 2 fixes', 'Page loads: 2 fixes',
    'Video load times: 2 fixes', 'For signed-in members: 2 fixes', 'Viewers: 2 fixes', 'Live for members: 2 fixes', 'Mobile users (3 fixes)'];
const outcomeLabels = ['Captions stay in sync: 2 fixes', 'Captions stay in sync (2 fixes).', 'Replays load faster — 2 fixes',
    'Uploads resumed after a dropped connection: 3 fixes', 'Captions synced again: 2 fixes', 'People can rewind: 2 fixes',
    '3 fixes in Live help streamers.', 'Links open in a new tab.'];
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
            '- 2 clips can now play while you scroll through chat.',
            '- 2 fixes introduced playback without restarting the clip.',
            '2 fixes: messages now stay beside the clip while you watch.',
            '- Live (2 updates): Your chat now follows the clip.',
            `Here's what shipped this week. Clips now keep their chat.\n\n${countsTable}`,
            `We kept chat in view while you browse clips.\n\n<details><summary>Quoted sources</summary>${legacyCopy}</details>`,
            `We kept chat in view while you browse clips.\n\n> ${legacyCopy}\n\n~~~text\n${legacyCopy}\n~~~`]) {
            assert.deepEqual(scan({ body }).blocking, [], body);
        }
        for (const [, body] of readerProse) assert.deepEqual(scan({ body }).blocking, [], body);
        assert.ok(scan({ body: '- Live: 2\n- Run: 1' }).blocking.length);
    });

    await check('qualified counts and generic pointers are not prose; outcome labels are', () => {
        for (const body of qualifiedCounts) {
            assert.ok(scan({ body }).blocking.some((b) => b.code === 'slop.patch_counts'), body);
        }
        for (const body of outcomeLabels) assert.deepEqual(scan({ body }).blocking, [], body);
    });

    await check('legacy composer and prose exemptions match the reader’s rendered blocks', () => {
        const intro = 'We kept the conversation beside the clip while you watch.';
        for (const body of [
            `2 changes on **Live\nand Run**; each is in the full list below.`,
            `<blockquote>\n${legacyCopy}\n</blockquote>`,
            `\`\`\`text \`example\n${legacyCopy}\n~~~~`,      // a backtick after the three: no fence, so these are words people read
            `    > ${legacyCopy}`,
            `<details>${legacyCopy}</details>`,
        ]) assert.ok(scan({ body: intro + '\n\n' + body }).blocking.some((b) => b.code === 'slop.patch_template'), body);
        for (const body of [sourceList, countsTable, '- Live — 2 changes\n- Run - 1 change',
            'We shipped one patch on Live, 2 in Run, and 3 on Chat.',
            'There were 4 changes across OpenVibe Live and Run this week.',
            '2 fixes: Live, Run',
            '## Sources\n\n- [Read the complete changes](https://fixture.test/change)',
            'See the full list: [How clips keep their conversation](https://fixture.test/change)',
            `> ${legacyCopy}\n\n~~~text\n${legacyCopy}\n~~~`, ...nonNarrative.map(([, body]) => body)]) {
            assert.ok(scan({ body }).blocking.some((b) => b.code === 'slop.patch_counts'), body);
        }
        const copy = intro + '\n\n> > ' + legacyCopy + '\n\n~~~text\n' + legacyCopy + '\n~~~\n\n' + countsTable + '\n\n' + sourceList;
        assert.deepEqual(scan({ body: copy }).blocking, []);
        const after = intro + '\n\n' + alsoShipped + '\n\n## Reader changes\n\n' + legacyCopy;
        assert.ok(scan({ body: after }).blocking.some((b) => b.code === 'slop.patch_template'), 'the next editorial section is not exempt');
        assert.ok(scan({ title: legacyCopy, body: intro + '\n\n' + nextUp }).blocking.some((b) => b.where === 'title'), 'metadata is not exempt');
        assert.deepEqual(scan({ body: intro + '\n\n## What’s next\n\n### Clarifications\n\n- A new showcase for clips.\n- ' + legacyCopy }).blocking, [],
            'nested attributed Markdown exempts both the old template and the existing filler list');
    });

    await check('retired CLI does not load or start the application, even when combined with another mode', () => {
        const script = require.resolve('../scripts/patch-notes.js');
        const stub = `
            const Module = require('node:module');
            const load = Module._load;
            Module._load = function (request, ...rest) {
                if (request === '../server/app') throw new Error('unexpected application startup');
                return load.call(this, request, ...rest);
            };
            const script = ${JSON.stringify(script)};
            process.argv = [process.execPath, script, ...process.argv.slice(1)];
            require(script);
        `;
        for (const args of [['--rewrite-recent', '14'], ['--rewrite-recent=14'], ['--dry-run', '--rewrite-recent', '--no-ai']]) {
            const out = spawnSync(process.execPath, ['-e', stub, '--', ...args], { encoding: 'utf8', timeout: 5000 });
            assert.equal(out.status, 1, out.stderr);
            assert.match(out.stderr, /--rewrite-recent is retired/);
            assert.doesNotMatch(out.stderr, /unexpected application startup/);
        }
        const illegal = spawnSync(process.execPath, ['-e', stub, '--', '--publish-waiting', '--no-ai'], { encoding: 'utf8', timeout: 5000 });
        assert.equal(illegal.status, 1, illegal.stderr);
        assert.match(illegal.stderr, /--no-ai cannot be combined/);
        assert.doesNotMatch(illegal.stderr, /unexpected application startup/);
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
                // the Blog's own request, on nobody's allowance (12-22: as the owner's it ran on one free source, which was empty)
                assert.ok(!options.body.includes(t.official.subject) && !options.body.includes('on_behalf_of'), 'the patch notes are asked for by the Blog itself');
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
            // The template sentence alone has no prose (it only points at the list), so pair it with some.
            result = { ...cleanCopy, body_markdown: cleanCopy.body_markdown + '\n\n' + legacyCopy };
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
            // Prose handed in replaces the writer's waiting revision, is held to the same checks and still waits for a person.
            const given = { ...cleanCopy, title: 'Chat follows you to the clip', runId: 'given-1' };
            const refused = await t.ctx.patchNotes.rewrite(post.id, { given: { ...given, body_markdown: 'Ever noticed the chat going missing? We’re excited to bring it back.' } });
            assert.equal(refused.reason, 'writer_rejected');
            const handed = await t.ctx.patchNotes.rewrite(post.id, { given });
            assert.equal(calls, before + 1, 'handed-in prose asks no writer');
            assert.equal(handed.title, given.title, JSON.stringify(handed));
            assert.equal(await t.ctx.patchNotes.publishRewrite(post.id, handed.revision), false);
            assert.ok((await t.get(path)).text.includes('each is in the full list below'), 'it stays out of the public body until approved');
            prepared.revision = handed.revision;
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
        await check('all publication paths reject false prose and preserve actual quotes and fenced examples', async () => {
            // Exercise the real per-actor and per-address limiters without letting their unrelated
            // burst limits mask the editorial checks in this larger matrix: each writer has its own address.
            const writers = await Promise.all(Array.from({ length: 10 }, async (_, i) => {
                const handle = 'patchnotesmatrix' + i;
                const member = t.network.addUser(handle);
                const { blog: memberBlog } = await t.ctx.blogs.ensureMemberBlog({ subject: member.subject, handle, title: 'A matrix reader' });
                return { member, memberBlog, headers: { 'x-forwarded-for': `198.51.100.${i + 1}` } };
            }));
            const intro = 'We kept the conversation beside the clip while you watch.';
            const cases = [
                ['wrapped template', intro + '\n\n2 changes on Live\nand Run; each is in the full list below.', {}, false],
                ['displayed quote tags', `${intro}\n\n<blockquote>\n${legacyCopy}\n</blockquote>`, {}, false],
                ['displayed malformed fence', `${intro}\n\n\`\`\`text \`example\n${legacyCopy}\n~~~~`, {}, false],
                ['source-only', sourceList, { series: 'Patch notes' }, false],
                ['dash counts', '## The weekly list\n\n- Live — 2 changes\n- Run — 1 change', { tags: ['patch-notes'] }, false],
                ['table counts', countsTable, { series: 'Patch notes' }, false],
                ...[{ tags: ['patch-notes'] }, { series: 'Patch notes' }].flatMap((terms) => [
                    ...nonNarrative.map(([label, body]) => [label, body, terms, false]),
                    ...readerProse.map(([label, body]) => [label, body, terms, true]),
                ]),
                ['unlabelled ordinary table', countsTable, {}, true],
                ['unlabelled ordinary list', nonNarrative[0][1], {}, true],
                ['unlabelled release caption', 'See the table below for the full list.\n\n' + countsTable, {}, true],
                ['unlabelled qualified count', '3 fixes across the mobile apps.', {}, true],
                ['unlabelled table pointer', 'Check the table below.\n\n' + countsTable, {}, true],
            ];
            for (const [i, [label, body, terms, allow]] of cases.entries()) {
                const { member, memberBlog, headers } = writers[i % writers.length];
                const viewer = { kind: 'user', subject: member.subject };
                const create = async (route) => (await t.ctx.posts.create(viewer, memberBlog, {
                    title: `Reader copy for ${label} (${route})`, visibility: 'public', body, ...terms,
                })).post;
                const immediate = await create('publish');
                const schedule = await create('schedule');
                const oldJob = await create('due');
                const at = t.clock.now() + 60000;
                const responses = await Promise.all([
                    t.get(`/api/v1/posts/${immediate.id}/publish`, { as: member, headers, json: {} }),
                    t.get(`/api/v1/posts/${schedule.id}/schedule`, { as: member, headers, json: { at } }),
                ]);
                assert.deepEqual(responses.map((r) => r.status), allow ? [200, 201] : [409, 409], label);
                if (!allow) assert.deepEqual(responses.map((r) => r.json().code), ['post.patch_template', 'post.patch_template'], label);
                await t.ctx.store.scheduler.schedule({ entityId: oldJob.id, action: 'publish', runAt: at, revision: 1 });
                t.clock.advance(60000);
                await t.ctx.worker.scheduleTick();
                assert.equal((await t.ctx.posts.get(oldJob.id)).state, allow ? 'published' : 'draft', label);
                const page = await t.get(`/@${memberBlog.handle}/${immediate.slug}`);
                assert.equal(page.status, allow ? 200 : 404, label);
                if (allow && label === 'real prose with examples and sources') {
                    assert.match(page.text, /<blockquote>/);
                    assert.match(page.text, /<pre class="ovc-pre"/);
                    assert.match(page.text, /class="md-table"/);
                    assert.match(page.text, /<details/);
                }
            }
        });

        await check('the automatic writer cannot turn a count table or sources into a post', async () => {
            const date = '2026-09-19T02:00:00.000Z';
            for (const [i, body_markdown] of [countsTable, sourceList, '- Live — 2 changes\n- Run — 1 change'].entries()) {
                const hash = String(i + 1).repeat(40);
                await addEntry(hash, date);
                const entry = (await t.ctx.changelog.pendingEntries()).find((e) => e.sha === hash);
                result = { ...cleanCopy, body_markdown };
                const drafted = await t.ctx.patchNotes.draftPending({ entries: [entry], bounded: true });
                assert.equal(drafted.created, false);
                assert.ok((await t.ctx.changelog.pendingEntries()).some((e) => e.sha === hash));
                await db.prepare('DELETE FROM changelog_entries WHERE id = ?').run(entry.id);
                t.clock.advance(3600000);
            }
            assert.equal(Number((await db.prepare('SELECT attempts FROM blog_patch_prose_attempts WHERE day = ?').get('2026-09-19')).attempts), 3);
            const exact = '## The full list';
            const fence = '~~~text\n' + exact + '\n' + legacyCopy + '\n~~~';
            const hash = '4'.repeat(40);
            await addEntry(hash, date);
            result = { ...cleanCopy, body_markdown: cleanCopy.body_markdown + '\n\n' + fence };
            const entry = (await t.ctx.changelog.pendingEntries()).find((e) => e.sha === hash);
            const good = await t.ctx.patchNotes.draftPending({ entries: [entry], bounded: true });
            assert.equal(good.created, true, JSON.stringify(good));
            assert.ok(good.doc.body.includes(fence), 'the writer retains the actual fenced example');
            assert.ok(changeListOf(good.doc.body).includes(hash));
            result = cleanCopy;
        });

        await check('automatic drafts and publication distinguish counts and captions from reader-facing prose', async () => {
            const cases = [
                ...nonNarrative.map(([label, body]) => [label, body, false]),
                ...readerProse.map(([label, body]) => [label, body, true]),
            ];
            // Keep this matrix separate from earlier writer reservations and the next test's 26–31-day window.
            t.clock.advance(70 * 86400000);
            const ages = Array.from({ length: 60 }, (_, i) => i + 1).filter((age) => age < 26 || age > 31);
            assert.ok(cases.length <= ages.length, 'each writer case has a distinct day inside the publish window');
            for (const [i, [label, body_markdown, allow]] of cases.entries()) {
                const age = ages[i];
                const date = new Date(t.clock.now() - age * 86400000).toISOString();
                const hash = ('cabb' + i.toString(16)).padEnd(40, '0');
                await addEntry(hash, date);
                const entry = (await t.ctx.changelog.pendingEntries()).find((e) => e.sha === hash);
                result = { ...cleanCopy, body_markdown };
                try {
                    const before = calls;
                    const drafted = await t.ctx.patchNotes.draftPending({ entries: [entry], bounded: true });
                    assert.equal(drafted.created, allow, label);
                    assert.equal(calls, before + 1, label);
                    if (!allow) {
                        assert.equal(drafted.reason, 'writer_missing_prose', label);
                        assert.ok((await t.ctx.changelog.pendingEntries()).some((e) => e.sha === hash), label);
                    } else {
                        assert.equal((await t.ctx.posts.get(drafted.post.id)).state, 'draft', label);
                        if (/quoted commit|quoted PR|editorial reset/.test(label)) {
                            assert.match(drafted.doc.body, /Chat now stays beside the clip while you watch\./, label);
                            assert.ok(!drafted.doc.body.includes(legacyCopy), 'automatic prose keeps the editorial body and adds its own verified sources');
                        }
                        const published = await t.ctx.patchNotes.autoPublish({ days: 60 });
                        assert.ok(published.some((row) => row.post === drafted.post.id && row.published), label);
                        assert.equal((await t.ctx.posts.get(drafted.post.id)).state, 'published', label);
                    }
                } finally {
                    await db.prepare('DELETE FROM changelog_entries WHERE id = ?').run(entry.id);
                    result = cleanCopy;
                }
            }
        });

        await check('aging drains all release days without weakening the minimum gap or per-day attempt cap', async () => {
            const dayMs = 86400000;
            const at = t.clock.now();
            const aged = Array.from({ length: 5 }, (_, i) => ({
                hash: 'd'.repeat(38) + i + 'a', date: new Date(at - (30 - i) * dayMs).toISOString(),
            }));
            const blocked = { hash: 'f'.repeat(39) + '2', date: new Date(at - 31 * dayMs).toISOString() };
            const recent = { hash: 'e'.repeat(39) + '2', date: new Date(at).toISOString() };
            for (const { hash, date } of [blocked, ...aged, recent]) await addEntry(hash, date);
            const day = blocked.date.slice(0, 10);
            await db.prepare('INSERT INTO blog_patch_prose_attempts(day, attempts, retry_after) VALUES (?, 4, ?)').run(day, at - 1);
            const config = { ...t.ctx.config, changelog: {
                ...t.ctx.config.changelog, batchSize: 40, maxAgeMs: dayMs, minGapMs: 3600000,
            } };
            const cl = createChangelog({
                ...t.ctx, config, patchNotes: { draftPending: (opts) => t.ctx.patchNotes.draftPending(opts) },
                fetchImpl: async (url) => {
                    assert.ok(new URL(url).pathname.startsWith('/api/v1/registry/'), url);
                    return Response.json([]);
                },
            });
            result = cleanCopy;
            const before = calls;
            for (const { hash, date } of aged) {
                const out = await cl.tick();
                assert.ok(out?.created, JSON.stringify(out));
                assert.deepEqual((await t.ctx.changelog.entriesOf(out.post.id)).map((entry) => entry.sha), [hash]);
                assert.equal(Number((await db.prepare('SELECT attempts FROM blog_patch_prose_attempts WHERE day = ?').get(date.slice(0, 10))).attempts), 1);
                assert.equal(await cl.tick(), null, 'the next older day waits for the existing gap');
                t.clock.advance(3600000);
            }
            assert.equal(await cl.tick(), null, 'the recent tail is not old enough');
            assert.equal(calls - before, 5);
            assert.deepEqual((await t.ctx.changelog.pendingEntries()).map((e) => e.sha), [blocked.hash, recent.hash]);
            assert.equal(Number((await db.prepare('SELECT attempts FROM blog_patch_prose_attempts WHERE day = ?').get(day)).attempts), 4);
        });
    } finally {
        await t.close();
    }
    done();
})().catch((err) => { console.error(err); process.exit(1); });
