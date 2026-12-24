'use strict';
// The titles of the automatic posts say what a visitor can do now (the owner, 12-23). The three below are what the blog
// really put out; each is refused on its own, without the commit it came from, by the patch notes writer, by the gate a
// draft filed before this check meets at publish, and by the weekly devblog writer.
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');
const { titleIssue, TITLE_MAX } = require('../server/patch-notes/text');
const { evaluate } = require('../server/patch-notes/review');
const { meaningful, visitorTitle } = require('../server/devblog');

const BAD = [
    'Layout fallback serves the shared summary, tagline-first title',
    'One shared home summary within 160 chars, searched-words-first title',
    'Dev Blog: Security Regression Suites for the Four Classes That Apply to the Wiki',
];
// What the writer's own cut (headline(): the first clause) and sentence case would leave of them.
const CUT = ['Layout fallback serves the shared summary', 'One shared home summary within 160 chars', 'Security regression suites for the four classes', 'Dev blog: the wiki is safer now'];
const GOOD = ['Your player stays put', 'Find a channel from its page', 'Chat follows you to the clip', 'Search Party', 'Help, rewritten by a person', 'Experts get their own address, openvibe.expert', 'Now on OpenVibe.Live', 'Faster sign in, e.g. on phones'];
// Code is read at its dot too: a file, a name in code, a version.
const DOTTED = ['Shared summary in layout.js', 'Server.js no longer crashes', 'Read the README.md first', 'posts.create checks the address', 'Wiki pages open in index.html', 'Player 2.4.1 is out'];
const body = '## Your chat stays with the clip\n\nWe kept the conversation in view while you watch a clip. It’s one small step toward making the moments you save feel like they did live.';
const entry = (service, sha, subject) => ({ service, repo: `OpenVibers/OpenVibe.${service}`, sha, subject, committed_at: '2026-12-20T02:00:00.000Z', deployed_at: '2026-12-20T02:00:00.000Z', release: 'r1', major: 0 });

(async () => {
    await check('the three published titles and what a cut leaves of them are refused; a person’s words are not', () => {
        for (const t of [...BAD, ...CUT]) assert.ok(titleIssue(t), t);
        for (const t of BAD) assert.ok(t.length > TITLE_MAX || titleIssue(t) !== 'title.long');
        for (const t of GOOD) assert.strictEqual(titleIssue(t), null, t);
        assert.strictEqual(titleIssue('x'.repeat(61)), 'title.long');
        assert.strictEqual(titleIssue('Add POST /v1/audio/transcribe'), 'title.code');
        assert.strictEqual(titleIssue('Chat stays put', [entry('chat', 'a'.repeat(40), 'Chat stays put (#12)')]), 'title.commit');
    });

    await check('a file, a name in code or a version is code at its dot', () => {
        for (const t of DOTTED) assert.strictEqual(titleIssue(t), 'title.code', t);
    });

    await check('a regression suite is no post: the weekly devblog skips it whatever its prefix', () => {
        assert.strictEqual(meaningful({ subject: 'feat: Security regression suites for the four classes that apply to the wiki' }), false);
        assert.strictEqual(meaningful({ subject: 'Security Regression Suites for the Four Classes That Apply to the Wiki' }), false);
        assert.strictEqual(meaningful({ subject: 'feat: Add video chapters' }), true);
        // "Log in" is something a visitor does, not a log (USER_FACING names it).
        for (const subject of ['feat: Log in with a passkey', 'Log in with a passkey', 'feat: log-in remembers your site']) assert.strictEqual(meaningful({ subject }), true, subject);
        assert.strictEqual(meaningful({ subject: 'feat: Logs say which stream stalled' }), false);
    });

    await check('a draft filed before this check cannot be published under such a title', async () => {
        for (const title of [...BAD, ...CUT, ...DOTTED]) {
            const r = await evaluate({ title, dek: 'A plain dek about the page and what it does for you, for members on a phone today.', body, authorship: { mode: 'human' } });
            assert.ok(r.blocking.some((b) => b.code === 'title.not_for_visitors'), title);
        }
        const ok = await evaluate({ title: 'Chat follows you to the clip', dek: 'A plain dek about the page and what it does for you, for members on a phone today.', body, authorship: { mode: 'human' } });
        assert.ok(!ok.blocking.some((b) => b.code === 'title.not_for_visitors'));
    });

    let writerTitle = BAD[0];
    let devblogOut = null;
    const t = await boot({ env: { BLOG_COVERS: '0' }, aiDrafts: {
        enabled: true,
        rawDraft: async () => ({ workflow: { id: 'blog.draft_post', runId: 'run-titles' }, output: { title: writerTitle, dek: 'We kept chat next to the clip so you can watch the moment and see what everyone was saying.', body_markdown: body } }),
        devblog: async () => ({ workflow: { id: 'content.devblog', runId: 'run-devblog', model: 'test-writer' }, synthetic: false, output: devblogOut }),
    } });
    const blog = await t.ctx.blogs.official();
    const entries = [entry('chat', 'c'.repeat(40), 'Chat: keep the clip conversation beside the player (#40)')];

    await check('the patch notes writer’s commit-like title is refused, a visitor’s is kept', async () => {
        for (const title of [...BAD, ...DOTTED]) {
            writerTitle = title;
            const p = await t.ctx.patchNotes.plan({ entries, blog });
            assert.ok(!p.doc, title);
            // Over nine words, the writer's own cut already leaves no title (writer_missing_prose); the others meet the check.
            assert.ok(['writer_title', 'writer_missing_prose'].includes(p.reason), `${title}: ${p.reason}`);
            if (title.length <= 70) assert.strictEqual(p.reason, 'writer_title', title);
        }
        writerTitle = 'Chat follows you to the clip';
        const p = await t.ctx.patchNotes.plan({ entries, blog });
        assert.strictEqual(p.doc && p.doc.title, 'Chat follows you to the clip', JSON.stringify(p.reason));
    });

    const db = t.ctx.store.db;
    const seed = async (service, subject, sha) => db.prepare(`INSERT INTO changelog_entries (service, repo, sha, subject, deployed_at, committed_at, release, release_lines, major) VALUES (?, ?, ?, ?, ?, ?, 'r1', 100, 0)`)
        .run(service, `OpenVibers/OpenVibe.${service}`, sha, subject, new Date(t.clock.now()).toISOString(), new Date(t.clock.now()).toISOString());
    const writer = (title, names) => ({ title, summary: 'Wiki pages are safer to share.', names, checks: [], blocks: { type: 'root', children: [
        { type: 'hero', attrs: { kicker: 'Devblog' }, children: [{ type: 'text', value: `# ${title}\n\nWiki pages are safer to share.` }] },
        { type: 'section', attrs: { id: 'share' }, children: [{ type: 'text', value: `## Sharing\n\n${'We changed how a shared wiki page opens so people see the page they were sent. '.repeat(8)}` }] },
    ] } });

    await check('the weekly devblog takes the first name a visitor would say, and its hero says it too', async () => {
        await seed('wiki', 'Wiki: a shared page opens where you were sent', 'w1');
        devblogOut = writer(BAD[2], [BAD[2], 'Regression Suites', 'Tagline-first Titles', 'Shared Pages Open', 'Safer Wiki Links']);
        const r = await t.get('/api/v1/blogs/openvibe/posts/devblog', { as: t.official, json: { service: 'wiki' } });
        assert.strictEqual(r.status, 201, r.text);
        const post = r.json().post;
        const rev = await t.ctx.posts.head(await t.ctx.posts.get(post.id));
        assert.strictEqual(rev.fields.title, 'Shared pages open');
        assert.ok(!titleIssue(rev.fields.title));
        assert.ok(JSON.stringify(rev).includes('# Shared pages open'), 'the hero heading follows the title');
        assert.ok(!JSON.stringify(rev).includes('Dev Blog:'));
    });

    await check('when no name would do, no devblog draft is made and the owner may retry', async () => {
        await seed('maps', 'Maps: your saved spots open on a phone', 'm1');
        devblogOut = writer(BAD[2], [BAD[2], 'Regression Suites', 'Fallback Layouts', 'Schema Payloads', 'Commit Fixtures']);
        assert.strictEqual(visitorTitle(devblogOut, []), null);
        const before = (await db.prepare('SELECT COUNT(*) AS n FROM blog_posts').get()).n;
        const r = await t.get('/api/v1/blogs/openvibe/posts/devblog', { as: t.official, json: { service: 'maps' } });
        assert.strictEqual(r.status, 422, r.text);
        assert.strictEqual(r.json().code, 'devblog.title', r.text);
        assert.strictEqual((await db.prepare('SELECT COUNT(*) AS n FROM blog_posts').get()).n, before);
        assert.strictEqual((await db.prepare("SELECT status FROM blog_devblog_slots WHERE service = 'maps'").get()).status, 'failed');
    });

    await t.close();
    done();
})();
