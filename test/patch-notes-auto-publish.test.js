'use strict';
/**
 * Auto-publish (2026-11-28, the owner: updates should show up as posts people read; 146 drafts were waiting for a
 * person). With BLOG_AUTO_PUBLISH=on, a finished day's waiting draft that passes every check but a person's approval is
 * approved by OpenVibe's AI editor (an ai_editor review under svc:blog-editor, never a person's) and published by the
 * blog's owner. Off, nothing changes. A draft something else blocks (a banned phrase here) stays a draft. Today's draft
 * waits: it is still being folded.
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

const entry = (service, sha, subject, day) => ({
    service, repo: `OpenVibers/OpenVibe.${service}`, sha, subject, message_body: subject,
    committed_at: `${day}T02:00:00.000Z`, deployed_at: `${day}T02:00:00.000Z`, release: 'r1', major: 0, id: null,
});

(async () => {
    const t = await boot({ aiDrafts: {
        enabled: true,
        rawDraft: async (_viewer, _blog, { sources }, { beforeDispatch }) => {
            await beforeDispatch?.();
            const signIn = sources.some((s) => /sign-in module/.test(s.title));
            return {
                workflow: { id: 'blog.draft_post', runId: 'test-auto-publish' },
                output: {
                    title: signIn ? 'A familiar sign-in screen' : 'The page stays readable',
                    dek: 'We worked on a detail that makes the page easier to use when you open it on your phone.',
                    body_markdown: signIn
                        ? 'We brought the same sign-in controls to more pages. You can get back to what you opened the site to do.\n\n## The sign-in screen\n\nIt looks familiar on each page.'
                        : 'We kept the content readable on this page. Try it when you next open the site on your phone.',
                },
            };
        },
    } });
    const db = t.ctx.store.db;
    const cfg = t.ctx.config.patchNotes;
    const insert = async (list) => {
        for (const e of list) {
            await db.prepare(`INSERT INTO changelog_entries (service, repo, sha, subject, author, committed_at, deployed_at, release, release_lines, major, post_id, message_body)
                VALUES (?, ?, ?, ?, 'OpenVibers', ?, ?, 'r1', 5, 0, NULL, ?)`).run(e.service, e.repo, e.sha, e.subject, e.committed_at, e.deployed_at, e.subject);
        }
    };
    const day = (ago) => new Date(t.ctx.store.now() - ago * 86400000).toISOString().slice(0, 10);
    let clean = null;

    await check('off: a finished day\'s draft waits for a person', async () => {
        await insert([entry('design', 'd'.repeat(40), 'One sign-in module: openvibe-sdk/sso 0.73.0 (#24)', day(1)), entry('codes', 'c'.repeat(40), 'One sign-in module: openvibe-sdk/sso 0.73.0 (#157)', day(1))]);
        clean = await t.ctx.patchNotes.draftPending({ entries: await t.ctx.changelog.pendingEntries(), pullRequests: [], reason: 'test' });
        assert.ok(clean.created, JSON.stringify(clean));
        // Each part is credited to its sites (the devblog look's author chip), not the blog's owner.
        const head = await t.ctx.posts.head(await t.ctx.posts.get(clean.post.id));
        assert.ok(Array.isArray(head.fields.sections) && head.fields.sections.some((s) => /Design and Codes|Codes and Design/.test(s.author.name)), JSON.stringify(head.fields.sections));
        cfg.autoPublish = false;
        assert.deepStrictEqual(await t.ctx.patchNotes.autoPublish(), []);
        assert.strictEqual((await t.ctx.posts.get(clean.post.id)).state, 'draft');
    });

    await check('on: OpenVibe\'s AI editor approves it and the owner publishes it', async () => {
        cfg.autoPublish = true;
        const out = await t.ctx.patchNotes.autoPublish({ days: 3 });
        const mine = out.find((x) => x.post === clean.post.id);
        assert.ok(mine && mine.published, JSON.stringify(out));
        const post = await t.ctx.posts.get(clean.post.id);
        assert.strictEqual(post.state, 'published');
        const review = await db.prepare('SELECT reviewer, reviewer_kind, decision FROM blog_post_reviews WHERE entity_id = ? ORDER BY 1').get(post.id);
        assert.deepStrictEqual([review.reviewer, review.reviewer_kind, review.decision], ['svc:blog-editor', 'ai_editor', 'approved'], 'labelled as the AI editor, never a person');
        assert.deepStrictEqual(await t.ctx.patchNotes.autoPublish({ days: 3 }), [], 'published once');
        // Dated to the end of its own day (11-29), never in the future; a day-old update is news: its event goes out.
        const dayEnd = Date.parse(`${day(1)}T23:59:00.000Z`);
        assert.strictEqual(Number(post.published_at), Math.min(dayEnd, t.ctx.store.now()), 'published at its day');
        assert.ok(Number(post.published_at) <= t.ctx.store.now(), 'never in the future');
        assert.ok(await db.prepare("SELECT 1 AS ok FROM event_outbox WHERE envelope::text LIKE ? AND envelope::text LIKE '%post.published%'").get(`%${post.id}%`), 'its published event went out');
        // Every site it covers leads its "What's new" card with it (no devblog of its own).
        const lead = await t.ctx.changelog.newestDevblog('design');
        assert.ok(lead && lead.title === (await t.ctx.posts.head(post)).fields.title && /^https?:\/\//.test(lead.url), JSON.stringify(lead));
        assert.strictEqual(await t.ctx.changelog.newestDevblog('wiki'), null, 'a site it does not cover has none');
        // The list the network's "What's new" card reads answers the same lead for a site with no devblog of its own.
        const list = await t.get('/api/v1/devblogs?service=design&limit=1');
        assert.strictEqual(list.status, 200, list.text);
        assert.strictEqual(list.json().posts[0] && list.json().posts[0].title, lead.title, JSON.stringify(list.json()));
        assert.deepStrictEqual((await t.get('/api/v1/devblogs?service=wiki&limit=1')).json().posts, [], 'none for a site it does not cover');
        // The Devblog tab lists the update posts (11-29: it said "Nothing published here yet" under a page of Devblog cards).
        const blogHome = (await t.ctx.blogs.byHandle(t.ctx.config.changelog.blogHandle));
        const listed = await t.ctx.posts.listPublished({ blogId: blogHome.id, categorySlug: 'devblog' });
        assert.ok(listed.posts.some((p) => p.id === post.id), 'the update is in Devblog');
        // Network-wide (11-29): no site named, the newest published update leads (Network's own card and /updates).
        const all = await t.get('/api/v1/devblogs?limit=1');
        assert.strictEqual(all.json().posts[0] && all.json().posts[0].title, lead.title, JSON.stringify(all.json()));
        assert.strictEqual((await t.ctx.changelog.newestDevblog(null)).title, lead.title, 'newestDevblog without a site');
        assert.ok((await t.ctx.posts.head(post)) && true);
    });

    await check('a publish that failed after the AI editor approved is tried again, approved once', async () => {
        await insert([entry('chat', 'b'.repeat(40), 'One sign-in module: openvibe-sdk/sso 0.73.0 (#80)', day(2))]);
        const rows = await t.ctx.changelog.pendingEntries();
        const d = await t.ctx.patchNotes.draftPending({ entries: rows.filter((r) => r.sha === 'b'.repeat(40)), pullRequests: [], reason: 'test', noFold: true });
        const real = t.ctx.posts.publish;
        t.ctx.posts.publish = async () => { throw Object.assign(new Error('at most 50 provenance references'), { code: 'request.invalid' }); };
        let out;
        try { out = await t.ctx.patchNotes.autoPublish({ days: 3 }); } finally { t.ctx.posts.publish = real; }
        assert.ok(out.find((x) => x.post === d.post.id && x.published === false && x.error), JSON.stringify(out));
        assert.strictEqual((await t.ctx.posts.get(d.post.id)).state, 'draft');
        const again = await t.ctx.patchNotes.autoPublish({ days: 3 });
        assert.ok(again.find((x) => x.post === d.post.id && x.published), `tried again: ${JSON.stringify(again)}`);
        const reviews = await db.prepare('SELECT COUNT(*) AS n FROM blog_post_reviews WHERE entity_id = ?').get(d.post.id);
        assert.strictEqual(Number(reviews.n), 1, 'approved once');
    });

    await check('a draft something else blocks stays a draft; today\'s waits', async () => {
        await insert([entry('play', 'e'.repeat(40), 'Uploads: delve into the tapestry of file pickers (#87)', day(2)), entry('help', 'f'.repeat(40), 'Touch targets on phones (#135)', day(0))]);
        const rows = await t.ctx.changelog.pendingEntries();
        const old = await t.ctx.patchNotes.draftPending({ entries: rows.filter((r) => r.sha === 'e'.repeat(40)), pullRequests: [], reason: 'test', noFold: true });
        const now = await t.ctx.patchNotes.draftPending({ entries: rows.filter((r) => r.sha === 'f'.repeat(40)), pullRequests: [], reason: 'test', noFold: true });
        // AI prose can trip a check the deterministic writer never does: a banned phrase in the story.
        const real = t.ctx.patchNotes.gate;
        t.ctx.patchNotes.gate = async (post, rev) => {
            const r = await real(post, rev);
            return post.id === old.post.id ? { ...r, blocking: [...r.blocking, { code: 'slop.banned', phrase: 'delve' }] } : r;
        };
        const out = await t.ctx.patchNotes.autoPublish({ days: 3 });
        t.ctx.patchNotes.gate = real;
        assert.ok(!out.some((x) => x.post === now.post.id), 'today\'s draft is not touched');
        assert.strictEqual((await t.ctx.posts.get(now.post.id)).state, 'draft');
        const blocked = out.find((x) => x.post === old.post.id);
        assert.ok(blocked && blocked.published === false, JSON.stringify(out));
        assert.ok(blocked.blocking.length && blocked.blocking.every((c) => !/^review\./.test(c)), `blocked by a check, not by the approval: ${blocked.blocking}`);
        assert.strictEqual((await t.ctx.posts.get(old.post.id)).state, 'draft');
    });

    await check('the writer\'s brief lists the recent titles so a new one does not repeat them (11-29)', async () => {
        const { briefFor } = require('../server/patch-notes/draft');
        const map = { stories: [], chores: [] };
        const brief = briefFor({ map, voice: { text: '' }, blog: { handle: 'openvibe' }, recent: ['Sign-in lands and the design system opens up', 'A home that fits your phone'] });
        assert.match(brief, /Recent titles: "Sign-in lands and the design system opens up"; "A home that fits your phone"\./);
        assert.doesNotMatch(briefFor({ map, voice: { text: '' }, blog: { handle: 'openvibe' } }), /Recent titles/, 'none without recent posts');
    });

    await check('the backlog (11-29): an old day\'s waiting draft is published at its day, quietly', async () => {
        cfg.autoPublish = true;
        await insert([entry('wiki', 'f'.repeat(40), 'Wiki pages keep their headings (#88)', day(12))]);
        const old = await t.ctx.patchNotes.draftPending({ entries: await t.ctx.changelog.pendingEntries(), pullRequests: [], reason: 'test' });
        assert.ok(old.created, JSON.stringify(old));
        assert.deepStrictEqual((await t.ctx.patchNotes.autoPublish({ days: 3 })).filter((x) => x.post === old.post.id), [], 'outside the usual three days');
        const out = await t.ctx.patchNotes.autoPublish({ days: 30, force: true });
        assert.ok(out.some((x) => x.post === old.post.id && x.published), JSON.stringify(out));
        const post = await t.ctx.posts.get(old.post.id);
        assert.strictEqual(Number(post.published_at), Date.parse(`${day(12)}T23:59:00.000Z`), 'dated to its own day');
        assert.strictEqual(await db.prepare("SELECT 1 AS ok FROM event_outbox WHERE envelope::text LIKE ? AND envelope::text LIKE '%post.published%'").get(`%${post.id}%`), undefined, 'no published event: feeds and followers do not get it as new');
    });

    await done(t);
})();
