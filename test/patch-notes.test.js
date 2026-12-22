'use strict';
/**
 * Patch notes v2: the story map is right on the real 10-29/10-30 batch, the post follows §3.1, and a draft
 * never publishes without a person and passing checks.
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');
const { build } = require('../server/patch-notes/stories');
const { compose, briefFor, mergeAi, nextItems } = require('../server/patch-notes/draft');
const { seedCard, OFFICIAL_TEXT } = require('../server/patch-notes/voice');
const { scan } = require('../server/patch-notes/slop');
const { evaluate } = require('../server/patch-notes/review');
const { isExplicit } = require('../server/patch-notes/explicit');
const { intentOf } = require('../server/patch-notes/text');
const { slugify } = require('openvibe-publishing/taxonomy');
const fixture = require('./fixtures/changelog-2026-10-30.json');

const entry = (service, sha, subject, body = null) => ({
    service, repo: `OpenVibers/OpenVibe.${service}`, sha, subject, message_body: body,
    committed_at: '2026-10-30T02:00:00.000Z', deployed_at: '2026-10-30T02:00:00.000Z', release: 'r1', major: 0, id: null,
});

(async () => {
    // ── the story map, on the real feed ─────────────────────
    await check('the real 29–30 October batch: each rollout is one story, headlined by its own change', async () => {
        const map = build(fixture.entries);
        const byTitle = Object.fromEntries(map.stories.map((s) => [s.title, s]));
        assert.ok(byTitle['Touch targets on phones'] && byTitle['Touch targets on phones'].sites.length >= 30, Object.keys(byTitle).join(' | '));
        assert.ok(byTitle['One sign-in module'] && byTitle['One sign-in module'].sites.length >= 10, 'the sign-in module rollout');
        assert.ok(map.stories.every((s) => s.kind === 'fix' || s.kind === 'feature'));
        assert.ok(map.stories.every((s) => !/\(|fleet audit/.test(s.title)), 'no parentheses or audit names in a headline');
    });

    // The owner, 11-29: "shows like old news … these features have been a part of the site for a long time". v2 sent
    // any commit that said "sign-in" or "MCP" into October's stories, with October's headlines, every day.
    await check('a day that only touches sign-in or MCP is not headlined as the October rollout', async () => {
        const day = [
            entry('actor', '1'.repeat(40), 'openvibe.expert: the Experts gallery on its own domain, with its own sign-in (#673)'),
            entry('network', '2'.repeat(40), "OAuth: openvibe.expert's first-party client (#1180)"),
            entry('ai', '3'.repeat(40), 'Auth: a refused token says why in the log, never the token (#696)'),
            entry('tools', '4'.repeat(40), 'Agent twins: /make has one; the MCP server is linked as the endpoint it is (#436)'),
            entry('actor', '5'.repeat(40), "Harnesses: Antigravity, Google's agent on your own account (#681)"),
            entry('codes', '6'.repeat(40), "Runner 0.17.0: Antigravity CLI, Google's agent on your own account (#591)"),
        ];
        const map = build(day);
        const titles = map.stories.map((s) => s.title);
        assert.ok(!titles.some((x) => /One sign-in, |design system, now as tools/i.test(x)), titles.join(' | '));
        assert.ok(titles.some((x) => /Antigravity/.test(x)), 'the new harness is a story');
        assert.ok(map.internal.some((e) => /refused token/.test(e.subject)), 'a log line is internal');
        const doc = compose({ map, voice: { card: seedCard() }, pulls: [] });
        assert.ok(!/Every site used to carry its own copy of the sign-in code|42 product home pages/.test(doc.body), 'no canned October prose');
        const brief = briefFor({ map, voice: seedCard(), blog: { handle: 'openvibe' } });
        assert.ok(/never present one of them as new/.test(brief), 'the brief says an existing feature is not news');
        assert.ok(brief.includes("Antigravity, Google's agent on your own account"), 'each story carries its own changes');
        assert.ok(brief.includes('Voice card:'), 'the voice card always fits');
        // 12-13 (the owner: "titles … never sound human like and are so overly technical … title is long af"): a short
        // headline about what people get, one idea, never a list; whatever the writer sends is cut to its first clause.
        assert.ok(/a headline a person wants to click, 3 to 7 words, at most 48 characters/.test(brief), 'the title rule');
        assert.ok(/never a list, no commas/.test(brief) && /No technical words/.test(brief));
        const { headline } = require('../server/patch-notes/text');
        assert.strictEqual(headline('Covers that hold their text, badges at full size, exports that start before they finish'), 'Covers that hold their text');
        assert.strictEqual(headline('The search field shows its edge and Stage holds more'), 'The search field shows its edge');
        assert.strictEqual(headline('Pictures send in one tap'), 'Pictures send in one tap');
    });

    await check('a headline that re-announces an October rollout blocks unless this round says it', async () => {
        const entries = [entry('actor', '7'.repeat(40), 'openvibe.expert: the Experts gallery on its own domain, with its own sign-in (#673)')];
        const old = await evaluate({ title: 'One sign-in across three sites, and the design system as tools', dek: 'A plain dek about the page and what it does for you, for members on a phone today.', body: '## The design system, now as tools\n\nText.', entries, authorship: { mode: 'human' } });
        assert.ok(old.blocking.filter((b) => b.code === 'story.old_news').length === 2, JSON.stringify(old.blocking));
        assert.ok(old.checklist.find((c) => c.code === 'news').ok === false);
        const fresh = await evaluate({ title: 'Experts get their own address, openvibe.expert', dek: 'A plain dek about the page and what it does for you, for members on a phone today.', body: '## The Experts gallery on its own domain\n\nText.\n\n## Quantum widgets everywhere\n\nText.', entries, authorship: { mode: 'human' } });
        assert.ok(!fresh.blocking.some((b) => b.code === 'story.old_news'));
        assert.ok(fresh.warnings.some((w) => w.code === 'story.unsupported' && /Quantum widgets/.test(w.detail)), 'a heading no commit supports is flagged');
        const rollout = await evaluate({ title: 'One sign-in module on ten more sites', dek: 'A plain dek about the page and what it does for you, for members on a phone today.', body: 'Text.', entries: [entry('design', '8'.repeat(40), 'One sign-in module: openvibe-sdk/sso 0.73.0 (#24)')], authorship: { mode: 'human' } });
        assert.ok(!rollout.blocking.some((b) => b.code === 'story.old_news'), 'the day the rollout really happens, it is news');
    });

    await check('something new outranks a sweep of one small change on many sites', async () => {
        const sweep = Array.from({ length: 30 }, (_, i) => entry(`site${i}`, `a${String(i).padStart(39, '0')}`, `Text at the 12px floor: tags, units, chart days, chips (#${300 + i})`));
        const fresh = [
            entry('actor', 'b'.repeat(40), "Harnesses: Antigravity, Google's agent on your own account (#681)"),
            entry('codes', 'c'.repeat(40), "Runner 0.17.0: Antigravity CLI, Google's agent on your own account (#591)"),
        ];
        const map = build([...sweep, ...fresh]);
        assert.ok(/Antigravity/.test(map.stories[0].title), map.stories.map((s) => `${s.score} ${s.title}`).join(' | '));
        assert.ok(map.stories.some((s) => /12px floor/.test(s.title)), 'the sweep is still a story');
        const brief = briefFor({ map, voice: seedCard(), blog: { handle: 'openvibe' } });
        assert.ok(/for EVERY story below, in the order given/.test(brief) && /true to the changes/.test(brief));
    });

    await check('a Title Case headline becomes sentence case; names the commits capitalise stay', async () => {
        const { sentenceCase } = require('../server/patch-notes/text');
        const entries = [entry('exchange', 'e'.repeat(40), 'Home: the Exchange number is measured, not claimed (#376)'), entry('codes', 'f'.repeat(40), "Runner 0.17.0: Antigravity CLI, Google's agent (#591)")];
        assert.strictEqual(sentenceCase('The Exchange Home Shows a Measured Number', entries), 'The Exchange home shows a measured number');
        assert.strictEqual(sentenceCase('Antigravity Arrives as a Harness on Your Own Account', entries), 'Antigravity arrives as a harness on your own account');
        assert.strictEqual(sentenceCase('Agents Get Owner-Scoped Sheets and MCP File Grants', []), 'Agents get owner-scoped sheets and MCP file grants', 'acronyms stay');
        assert.strictEqual(sentenceCase('Robot lines put the owner\'s followers first', []), 'Robot lines put the owner\'s followers first', 'sentence case is left alone');
        assert.strictEqual(sentenceCase('Chat reaches the share sheet on OpenVibe.Video', []), 'Chat reaches the share sheet on OpenVibe.Video', 'mostly lower case: untouched');
    });

    await check('a commit line the phrase check would stop is never quoted to readers', async () => {
        const day = [
            { ...entry('help', '1'.repeat(40), 'Answers: every answer says when it last changed (#201)'), body: 'We leverage the new freshness stamp to tell readers how old an answer is.\nEvery answer now shows the day it last changed, in the reader\'s own time.' },
            { ...entry('help', '2'.repeat(40), 'Answers: the date links to what changed (#202)'), body: 'The date under each answer links to the list of its changes since it was written.' },
        ];
        const doc = compose({ map: build(day), voice: { card: seedCard() }, pulls: [] });
        const story = doc.body.split('<details>')[0];
        assert.ok(!/leverage/i.test(story), story);
        assert.ok(/shows the day it last changed/.test(story), 'the clean line is still quoted');
        assert.ok(!scan({ title: doc.title, dek: doc.dek, body: doc.body }).blocking.length, 'the plain post passes the phrase check');
    });

    await check('every heading the post has is credited to the story it is about, even two headings of one story', async () => {
        const { sectionsOf } = require('../server/patch-notes/credits');
        const map = build([
            entry('network', '1'.repeat(40), 'Feed: every page is a stretch of time, newest first (#1190)'),
            entry('network', '2'.repeat(40), 'Feed: a run of deals or jobs stays inside its page (#1191)'),
            entry('bot', '3'.repeat(40), "Robot lines: a fast lane for the owner's followers (#540)"),
            entry('network', '4'.repeat(40), 'Grants: OpenVibe.Bot reads follows for robot lines (#1192)'),
        ]);
        const body = "Intro.\n\n## The short version\n\n- a\n\n## Robot lines put followers first\n\nx\n\n## Feed pages are stretches of time\n\ny\n\n## A run of deals stays on its page\n\nz\n\n## Also shipped\n\n- w";
        const s = sectionsOf(body, map.stories.length ? map.stories : []);
        assert.deepStrictEqual(s.map((x) => x.heading), ['Robot lines put followers first', 'Feed pages are stretches of time', 'A run of deals stays on its page'], 'the fixed sections are not credited');
        assert.ok(s.every((x) => x.author && x.author.name), 'every heading has a credit');
        assert.strictEqual(s[2].author.name, s[1].author.name, 'the second heading of the Feed story is the Feed story\'s, not the owner\'s');
    });

    await check('the brief keeps the voice card on a long day: stories take only the room left', async () => {
        const many = Array.from({ length: 80 }, (_, i) => entry(`site${i % 20}`, String(i).padStart(40, '0'), `Feature ${i}: a new page with its own gallery for members number${i} widget${i % 7}`));
        const brief = briefFor({ map: build(many, { maxStories: 8 }), voice: seedCard(), blog: { handle: 'openvibe' } });
        assert.ok(brief.length <= 4000 && brief.includes(OFFICIAL_TEXT.slice(0, 60)), `length ${brief.length}`);
    });

    await check('a one-off change is user-facing only when it names something a reader uses', async () => {
        assert.strictEqual(intentOf({ service: 'network', repo: 'OpenVibers/OpenVibe.Network', subject: 'The site switcher follows the account (#430)' }).kind, 'feature');
        assert.strictEqual(intentOf({ service: 'bench', repo: 'OpenVibers/OpenVibe.Bench', subject: 'Generation: a token cap per showcase kind (#17)' }).kind, 'internal');
        assert.strictEqual(intentOf({ service: 'codes', repo: 'OpenVibers/OpenVibe.Codes', subject: 'engine/: the agent engine, ported from the portal (C1) (#159)' }).kind, 'internal');
        assert.strictEqual(intentOf({ service: 'blog', repo: 'OpenVibers/OpenVibe.Blog', subject: 'Patch notes v2: commits become stories, and a person publishes them (#131)', major: 1 }).kind, 'internal', 'a large diff is not a feature');
        assert.strictEqual(intentOf({ service: 'blog', repo: 'OpenVibers/OpenVibe.Blog', subject: 'patch notes: one-off changes get a line, and the full list is not prose (#134)', major: 1 }).kind, 'internal');
    });

    await check('a product name in a sourced line is not the writer\'s slop; the story still is', async () => {
        const sourced = scan({ body: "## What's next\n\n- **Next:** Showcase S2: seed rounds for the ten showcase tasks ([#19](https://github.com/OpenVibers/OpenVibe.Bench/pull/19)).\n\n## Also shipped\n\n- **Bench:** showcase: real outputs from two models.\n" });
        assert.strictEqual(sourced.blocking.length, 0);
        const story = scan({ body: '## A section\n\nWe showcase the new button.' });
        assert.ok(story.blocking.some((b) => b.phrase === 'showcase'));
    });

    await check('a one-off change is an Also shipped line, never a section shared with unrelated changes', async () => {
        const map = build([
            { ...entry('network', '9'.repeat(40), 'The site switcher follows the account') },
            { ...entry('codes', '8'.repeat(40), 'Settings: the agent engine picker lists every engine') },
        ]);
        assert.strictEqual(map.stories.length, 0);
        assert.strictEqual(map.also.length, 2);
        const doc = compose({ map, voice: { card: seedCard() }, pulls: [] });
        assert.ok(!/^## The site switcher/m.test(doc.body));
        assert.ok(doc.body.includes('## Also shipped'));
        assert.ok(/agent engine/i.test(doc.body));
    });

    await check('the lockfile round folds into the chores, not into a story', async () => {
        const map = build(fixture.entries);
        assert.strictEqual(map.chores.filter((e) => /openvibe-shared v4\./.test(e.subject)).length, 24);
        assert.strictEqual(map.chores.filter((e) => /in the docs/.test(e.subject)).length, 4);
        assert.ok(!map.stories.some((s) => /openvibe-shared v4\.45\.0/.test(s.title)), 'no version in a headline');
    });

    await check('an explicit Workstream trailer wins over the words, and a 72-hour gap starts a new round', async () => {
        const a = { ...entry('play', 'a'.repeat(40), 'Tidy the launcher'), body: 'Workstream: launcher\nPlayer-facing: yes' };
        const b = { ...entry('tools', 'b'.repeat(40), 'Tidy the launcher'), body: 'Workstream: launcher\nPlayer-facing: yes' };
        const c = { ...entry('tools', 'c'.repeat(40), 'Tidy the launcher'), body: 'Workstream: launcher\nPlayer-facing: yes', deployed_at: '2026-11-04T02:00:00.000Z' };
        const map = build([a, b, c]);
        assert.ok(map.stories.some((s) => s.key === 'ws:launcher' || s.key.startsWith('ws:')), 'one workstream');
        assert.strictEqual(map.stories.length, 2, 'the third is three days later: a new round');
    });

    // ── the template ───────────────────────────────────────
    await check('the post has a title, a dek, three outcomes, one H2 per story, and the list only under details', async () => {
        const map = build(fixture.entries);
        const doc = compose({ map, voice: { card: seedCard() }, pulls: [] });
        const tw = doc.title.trim().split(/\s+/).length;
        assert.ok(tw >= 5 && tw <= 9, `title words: ${tw} (${doc.title})`);
        assert.ok(!/patch notes:/i.test(doc.title));
        assert.strictEqual((doc.body.match(/^## The short version$/gm) || []).length, 1);
        const short = doc.body.split('## The short version')[1].split(/^## /m)[0].trim().split('\n').filter((l) => /^- /.test(l));
        assert.strictEqual(short.length, 3);
        for (const s of map.stories) assert.ok(doc.body.includes(`## ${s.title}`), `section ${s.title}`);
        assert.ok(/## Under the hood/.test(doc.body), 'chores get one paragraph');
        assert.ok(doc.body.includes('<details>') && doc.body.includes('</details>'));
        assert.ok(doc.body.trim().endsWith('— the OpenVibe crew'));
        const story = doc.body.split('<details>')[0];
        assert.ok(!story.includes('Touch targets on phones (fleet audit)'), 'commit subjects stay in the list');
        assert.ok(!/OpenVibe\.[A-Za-z]+/.test(story), 'no repository names in the story');
    });

    await check('the AI brief carries the voice card and the story map; the AI body keeps our tail', async () => {
        const map = build(fixture.entries.slice(0, 60));
        const brief = briefFor({ map, voice: seedCard(), blog: { handle: 'openvibe' } });
        assert.ok(brief.includes(OFFICIAL_TEXT.slice(0, 60)));
        for (const s of map.stories.slice(0, 3)) assert.ok(brief.includes(s.title));
        const doc = compose({ map, voice: { card: seedCard() }, pulls: [] });
        const ai = `A short intro.\n\n## The short version\n\n- One thing.\n- Two things.\n- Three things.\n\n## A section\n\nBody.\n\n— the OpenVibe crew`;
        const merged = mergeAi(ai, doc, seedCard());
        assert.ok(merged.includes('## A section'));
        assert.ok(merged.includes('## The full list'));
        assert.strictEqual((merged.match(/— the OpenVibe crew/g) || []).length, 1, 'one sign-off');
    });

    await check('What\'s next takes user-facing PRs only, at most three, never a version bump', async () => {
        const pulls = [
            { number: 1, title: 'openvibe-shared v4.47.2 (was v4.43.0)', url: 'https://github.com/OpenVibers/OpenVibe.Play/pull/1' },
            { number: 2, title: 'Phones: a drag carries on into the page', url: 'https://github.com/OpenVibers/OpenVibe.Chat/pull/2' },
            { number: 3, title: 'One sign-in module', url: 'https://github.com/OpenVibers/OpenVibe.Actor/pull/3' },
            { number: 4, title: 'Sign in with OpenVibe for developer apps', url: 'https://github.com/OpenVibers/OpenVibe.SDK/pull/4' },
            { number: 5, title: 'A fourth thing', url: 'https://github.com/OpenVibers/OpenVibe.Tools/pull/5' },
        ];
        const picked = nextItems(pulls);
        assert.strictEqual(picked.length, 3);
        assert.ok(!picked.some((p) => p.number === 1));
        assert.ok(!picked.some((p) => p.number === 5));
    });

    // ── slop and looks ─────────────────────────────────────
    await check('the slop check blocks the banned phrases and warns on the structures', async () => {
        const r = scan({ body: 'We leverage a robust, seamless experience.\n\nIt\'s not just a fix, it\'s a transform.\n\nIn conclusion, this is overall a major thing.' });
        const phrases = r.blocking.map((b) => b.phrase);
        for (const p of ['leverage', 'robust', 'seamless', 'transform', 'major', 'overall', 'in conclusion']) assert.ok(phrases.includes(p), `blocked ${p}`);
        assert.ok(r.warnings.some((w) => w.code === 'structure.not_just'));
        assert.ok(r.warnings.some((w) => w.code === 'structure.restating_conclusion'));
        assert.strictEqual(scan({ body: 'A plain sentence about a button.\n\nAnother one about a link.' }).blocking.length, 0);
    });

    await check('the full list is exempt from the phrase check (commit subjects are exact names)', async () => {
        const body = `## Story\n\nA change.\n\n<details>\n<summary>All</summary>\n\n- Touch targets on phones (fleet audit) (#1)\n\n</details>`;
        assert.strictEqual(scan({ body }).blocking.length, 0);
    });

    await check('describing people is fine; sex acts and porn still block, nudity does not', async () => {
        assert.strictEqual(isExplicit('The draft says explicit adult content follows.'), true);
        assert.strictEqual(isExplicit('A nude figure study hangs on the wall.'), false);
        const r = await evaluate({ title: 'A fix', dek: 'A plain dek about the page and what it does for you.', body: 'A shirtless man sits at a desk.', review: null, authorship: { mode: 'human' } });
        assert.ok(!r.blocking.some((b) => b.code === 'explicit.sex'), 'describing a person is fine');
        const sex = await evaluate({ title: 'A fix', dek: 'A plain dek about the page and what it does for you.', body: 'The clip shows sex acts.', review: null, authorship: { mode: 'human' } });
        assert.ok(sex.blocking.some((b) => b.code === 'explicit.sex'));
    });

    // ── the service: a draft, the gates, a person ───────────
    // Covers off: this file never asserts them (they have their own tests), and each draft otherwise
    // spends ~2 s generating art and uploading it to the mock media, which answers 404.
    const t = await boot({ env: { BLOG_COVERS: '0' } });
    const owner = { kind: 'user', subject: t.official.subject, staff: false };
    const entries = [
        entry('design', 'd'.repeat(40), 'One sign-in module: openvibe-sdk/sso 0.73.0 (#24)'),
        entry('codes', 'c'.repeat(40), 'One sign-in module: openvibe-sdk/sso 0.73.0 (#157)'),
        entry('play', 'e'.repeat(40), 'Touch targets on phones (fleet audit) (#87)'),
        entry('help', 'f'.repeat(40), 'Touch targets on phones (fleet audit) (#135)'),
        entry('coupons', 'g'.repeat(40), 'The home page is wider than a phone (Coupons) (#144)'),
    ];

    await check('the official voice card is seeded with the exact text and a person can edit their own', async () => {
        const official = await t.ctx.patchNotes.voice.official();
        assert.strictEqual(official.card.text, OFFICIAL_TEXT);
        // A person with no card starts from the way OpenVibe writes, never its name, role or sign-off (UI note #289).
        const starter = await t.ctx.patchNotes.voice.get('usr_01JNOCARDYETAAAAAAAAAAAAAA');
        assert.strictEqual(starter.starter, true);
        assert.deepStrictEqual([starter.card.name, starter.card.role, starter.card.signoff], ['', '', '']);
        assert.strictEqual(starter.card.text, OFFICIAL_TEXT, 'the way of writing to start from');
        const saved = await t.ctx.patchNotes.voice.set('usr_01JNOCARDYETAAAAAAAAAAAAAA', { text: 'Me, briefly.' });
        assert.notStrictEqual(saved.card.signoff, '— the OpenVibe crew', 'a person never gets the crew sign-off by default');
        await t.ctx.patchNotes.voice.set(t.official.subject, { text: 'I. First person. I own the bug.', signoff: '— @lead' });
        const mine = await t.ctx.patchNotes.voice.get(t.official.subject);
        assert.strictEqual(mine.card.text, 'I. First person. I own the bug.');
        assert.strictEqual((await t.ctx.patchNotes.voice.official()).card.text, OFFICIAL_TEXT, 'the official card is unchanged');
    });

    // The commits live in the changelog table (as collect() writes them), so the feed and the marking are real.
    const db = t.ctx.store.db;
    let n = 0;
    for (const e of entries) {
        await db.prepare(`INSERT INTO changelog_entries (service, repo, sha, subject, author, committed_at, deployed_at, release, release_lines, major, post_id, message_body)
            VALUES (?, ?, ?, ?, 'OpenVibers', ?, ?, 'r1', 5, 0, NULL, ?)`).run(e.service, e.repo, e.sha, e.subject, e.committed_at, e.deployed_at, e.subject);
        n++;
    }
    assert.strictEqual(n, entries.length);

    let draft = null;
    await check('a batch becomes a draft, never a published post, and the feed does not point at it', async () => {
        const rows = await t.ctx.changelog.pendingEntries();
        const out = await t.ctx.patchNotes.draftPending({ entries: rows, pullRequests: [], useAi: false, reason: 'test' });
        assert.ok(out.created, JSON.stringify(out));
        draft = out;
        const post = await t.ctx.posts.get(out.post.id);
        assert.strictEqual(post.state, 'draft');
        const head = await t.ctx.posts.head(post);
        assert.strictEqual(head.meta.authorship.mode, 'imported');
        assert.match(head.fields.title, /sign-in module|touch targets/i, 'the title names this batch\'s own changes');
        assert.ok(head.content.includes('## The short version'));
        assert.ok(head.content.includes('## The full list'));
        const feed = await t.ctx.changelog.entries({ limit: 50 });
        assert.ok(feed.every((e) => e.post_id === null), 'a draft is not a feed link');
        const again = await t.ctx.patchNotes.draftPending({ pullRequests: [], useAi: false, reason: 'test' });
        assert.strictEqual(again.created, false, 'the same commits are not drafted twice');
    });

    await check('publishing needs a person: no review, no publish', async () => {
        const post = await t.ctx.posts.get(draft.post.id);
        await assert.rejects(async () => t.ctx.posts.publish(owner, post, {}), (e) => /review|blocked/i.test(e.message));
        assert.strictEqual((await t.ctx.posts.get(post.id)).state, 'draft');
    });

    await check('a banned phrase blocks; its override is recorded and a sex act still blocks', async () => {
        let post = await t.ctx.posts.get(draft.post.id);
        let head = await t.ctx.posts.head(post);
        await t.ctx.posts.update(owner, post, { body: `${head.content}\n\nWe leverage the new module. The clip shows sex acts.`, expectedRevision: head.number });
        const c1 = await t.ctx.patchNotes.check(post.id);
        assert.ok(c1.result.blocking.some((b) => b.code === 'slop.phrase' && b.phrase === 'leverage'));
        assert.ok(c1.result.blocking.some((b) => b.code === 'explicit.sex'));
        await t.ctx.patchNotes.setOverride(post.id, { reason: 'the word is the feature name here', phrases: ['leverage'], by: t.official.subject });
        const c2 = await t.ctx.patchNotes.check(post.id);
        assert.ok(!c2.result.blocking.some((b) => b.code === 'slop.phrase'), 'the phrase is overridden');
        assert.ok(c2.result.warnings.some((w) => w.code === 'slop.overridden'));
        assert.ok(c2.result.blocking.some((b) => b.code === 'explicit.sex'), 'sex acts cannot be overridden');
        await assert.rejects(async () => t.ctx.posts.publish(owner, await t.ctx.posts.get(post.id), {}), /blocking/i);
    });

    await check('after the sex-act sentence goes and a person approves the revision, it publishes', async () => {
        let post = await t.ctx.posts.get(draft.post.id);
        let head = await t.ctx.posts.head(post);
        await t.ctx.posts.update(owner, post, { body: head.content.replace(' The clip shows sex acts.', ''), expectedRevision: head.number });
        post = await t.ctx.posts.get(post.id);
        head = await t.ctx.posts.head(post);
        await t.ctx.posts.review(owner, post, { revision: head.number, decision: 'approved', note: 'checked' });
        const out = await t.ctx.posts.publish(owner, post, {});
        assert.ok(out.changed);
        assert.strictEqual((await t.ctx.posts.get(post.id)).state, 'published');
        const feed = await t.ctx.changelog.entries({ limit: 50 });
        assert.ok(feed.some((e) => e.post_id === post.id), 'a published post links its commits');
        const page = await t.get(`/@openvibe/${post.slug}`);
        assert.strictEqual(page.status, 200);
        assert.ok(page.text.includes('<details class="ov-details">'), 'the full list is a real collapsible block');
        assert.ok(!page.text.includes('&lt;details&gt;'), 'the block is not escaped text');
    });

    await check('the editor shows the story map and the checks', async () => {
        const page = await t.get(`/write/posts/${draft.post.id}`, { as: t.official });
        assert.strictEqual(page.status, 200, page.text.slice(0, 200));
        assert.ok(page.text.includes('Patch notes review'));
        assert.ok(page.text.includes('Story map'));
        assert.ok(page.text.includes('Checklist'));
    });

    // ── one waiting draft per day (11-02) ─────────────────────
    let seq = 0;
    const put = async (day, subject) => {
        seq++;
        const sha = String(seq).padStart(40, '0');
        await db.prepare(`INSERT INTO changelog_entries (service, repo, sha, subject, author, committed_at, deployed_at, release, release_lines, major, post_id, message_body)
            VALUES ('help', 'OpenVibers/OpenVibe.Help', ?, ?, 'OpenVibers', ?, ?, 'r2', 5, 0, NULL, ?)`).run(sha, subject, `${day}T0${seq % 9}:00:00.000Z`, `${day}T0${seq % 9}:30:00.000Z`, subject);
    };
    const pend = async () => await t.ctx.changelog.pendingEntries();
    const draftNow = async (o = {}) => await t.ctx.patchNotes.draftPending({ entries: await pend(), pullRequests: [], useAi: false, reason: 'test', ...o });

    await check('a later batch of the same day folds into its waiting draft: one draft, every commit, the old one gone', async () => {
        await put('2026-11-01', 'Help: every answer says when it last changed (#201)');
        const first = await draftNow();
        assert.ok(first.created);
        await put('2026-11-01', 'Help: the ticket form keeps a draft (#202)');
        const second = await draftNow();
        assert.ok(second.created, JSON.stringify(second).slice(0, 200));
        assert.deepStrictEqual(second.folded, [first.post.id], 'the first draft was folded');
        assert.strictEqual((await t.ctx.posts.get(first.post.id)).state, 'deleted', 'soft-deleted, not removed');
        const owned = await t.ctx.changelog.entriesOf(second.post.id);
        assert.strictEqual(owned.length, 2, 'the new draft owns both batches');
        assert.strictEqual((await t.ctx.patchNotes.waitingDrafts(await t.ctx.blogs.byHandle(t.ctx.config.changelog.blogHandle))).filter((d) => d.day === '2026-11-01').length, 1);
    });

    await check('another day is another draft; a draft a person edited is never folded', async () => {
        await put('2026-11-02', 'Help: phones keep the search box in view (#203)');
        const nextDay = await draftNow();
        assert.ok(nextDay.created && !nextDay.folded, 'a new day starts its own draft');
        // A person edits the 11-02 draft: it is theirs now.
        const post = await t.ctx.posts.get(nextDay.post.id);
        const head = await t.ctx.posts.head(post);
        await t.ctx.posts.update(owner, post, { title: 'Help, rewritten by a person', expectedRevision: head.number });
        await put('2026-11-02', 'Help: answers link their sources (#204)');
        const after = await draftNow();
        assert.ok(after.created && !after.folded, 'not folded into an edited draft');
        assert.strictEqual((await t.ctx.posts.get(nextDay.post.id)).state, 'draft', 'the edited draft stays');
    });

    await check('the backlog: compact() makes each day one draft, and leaves the edited one', async () => {
        await put('2026-10-31', 'Help: one (#205)');
        const a1 = await draftNow({ noFold: true });
        await put('2026-10-31', 'Help: two (#206)');
        const a2 = await draftNow({ noFold: true });
        await put('2026-10-31', 'Help: three (#207)');
        const a3 = await draftNow({ noFold: true });
        assert.ok(a1.created && a2.created && a3.created);
        const days = await t.ctx.patchNotes.compact();
        assert.deepStrictEqual(days, ['2026-10-31']);
        for (const d of [a1, a2, a3]) assert.strictEqual((await t.ctx.posts.get(d.post.id)).state, 'deleted');
        const waiting = await t.ctx.patchNotes.waitingDrafts(await t.ctx.blogs.byHandle(t.ctx.config.changelog.blogHandle));
        const oct31 = waiting.filter((d) => d.day === '2026-10-31');
        assert.strictEqual(oct31.length, 1, 'one draft for the day');
        assert.strictEqual(oct31[0].entries.length, 3, 'with all three commits');
        assert.deepStrictEqual(await t.ctx.patchNotes.compact(), [], 'nothing left to fold');
    });

    // v3 (11-29): the posts v2 wrote announced October's rollouts as each day's news; rewrite() redoes the pipeline's
    // own posts from their commits, keeps their day, and never touches one a person edited.
    await check('rewrite: a person\'s post is left alone; a published pipeline post is rewritten, keeps its day and redirects', async () => {
        const edited = await t.ctx.patchNotes.rewrite(draft.post.id, { useAi: false });
        assert.strictEqual(edited.rewritten, false);
        assert.match(edited.reason, /person edited/);
        const blog = await t.ctx.blogs.byHandle(t.ctx.config.changelog.blogHandle);
        const d = (await t.ctx.patchNotes.waitingDrafts(blog)).find((x) => x.day === '2026-10-31');
        assert.ok(d, 'the 10-31 pipeline draft');
        t.clock.set(Date.parse('2026-11-05T12:00:00Z'));   // 10-31 is a finished day
        const ran = await t.ctx.patchNotes.autoPublish({ force: true, days: 60 });
        assert.ok(ran.some((r) => r.post === d.post.id && r.published), JSON.stringify(ran));
        let post = await t.ctx.posts.get(d.post.id);
        const publishedAt = post.published_at;
        // As v2 left it: an October headline on the pipeline's own revision.
        const pipeline = { kind: 'service', service: 'svc:patch-notes', origin: 'patch-notes', subject: t.official.subject };
        let head = await t.ctx.posts.head(post);
        await t.ctx.posts.update(pipeline, post, { title: 'Sign-in lands on every site', slug: 'sign-in-lands-on-every-site', expectedRevision: head.number });
        const out = await t.ctx.patchNotes.rewrite(d.post.id, { useAi: false });
        assert.ok(out.rewritten && out.published, JSON.stringify(out));
        post = await t.ctx.posts.get(d.post.id);
        head = await t.ctx.posts.head(post);
        assert.strictEqual(post.state, 'published');
        assert.strictEqual(Number(post.published_revision), head.number, 'the rewrite is the live revision');
        assert.ok(!/sign-in lands/i.test(head.fields.title), head.fields.title);
        assert.ok(Number(post.published_at) <= Number(publishedAt), 'it keeps its day');
        assert.notStrictEqual(post.slug, 'sign-in-lands-on-every-site');
        const old = await t.get('/@openvibe/sign-in-lands-on-every-site');
        assert.ok([301, 308].includes(old.status), `the old address redirects (${old.status})`);
        // A rewrite the gate holds keeps the old address with the old live words.
        await t.ctx.posts.update(pipeline, await t.ctx.posts.get(d.post.id), { slug: 'an-old-address' });
        const slugBefore = (await t.ctx.posts.get(d.post.id)).slug;
        assert.strictEqual(slugBefore, 'an-old-address');
        const realGate = t.ctx.patchNotes.gate;
        t.ctx.patchNotes.gate = async () => ({ blocking: [{ code: 'slop.phrase' }] });
        const held = await t.ctx.patchNotes.rewrite(d.post.id, { useAi: false }).finally(() => { t.ctx.patchNotes.gate = realGate; });
        assert.ok(held.rewritten && !held.published, JSON.stringify(held));
        assert.strictEqual((await t.ctx.posts.get(d.post.id)).slug, slugBefore, 'a held rewrite does not move the address');
        const all = await t.ctx.patchNotes.rewriteRecent({ days: 3650, useAi: false });
        assert.ok(all.some((r) => r.post === d.post.id && r.rewritten), 'rewriteRecent goes through the published ones');
    });

    // An address a person chose is never silently changed (a clash is a 409), but the pipeline's address is made from
    // its title: after publishing, a rewrite whose title address a person's post already holds takes the next free one.
    await check('rewrite: a published post whose title address a person took gets a free suffix, not a 409 after publishing', async () => {
        const blog = await t.ctx.blogs.byHandle(t.ctx.config.changelog.blogHandle);
        const row = await db.prepare(`SELECT d.post_id FROM blog_patch_note_drafts d JOIN blog_posts p ON p.id = d.post_id
            WHERE p.state = 'published' ORDER BY p.published_at DESC LIMIT 1`).get();
        assert.ok(row, 'a published pipeline post');
        const pipeline = { kind: 'service', service: 'svc:patch-notes', origin: 'patch-notes', subject: t.official.subject };
        let post = await t.ctx.posts.get(row.post_id);
        const titleSlug = slugify((await t.ctx.posts.head(post)).fields.title);
        await t.ctx.posts.update(pipeline, post, { slug: 'moved-before-the-clash' });
        const manual = await t.ctx.posts.create(owner, blog, { title: 'A person chose this address', body: 'Their own words.', slug: titleSlug });
        assert.strictEqual(manual.post.slug, titleSlug);
        const out = await t.ctx.patchNotes.rewrite(row.post_id, { useAi: false });
        assert.ok(out.rewritten && out.published, JSON.stringify(out));
        post = await t.ctx.posts.get(row.post_id);
        assert.strictEqual(post.state, 'published');
        assert.strictEqual(post.slug, `${titleSlug}-2`);
        assert.strictEqual((await t.ctx.posts.get(manual.post.id)).slug, titleSlug, 'the person\'s address is untouched');
        // A person's explicit address is still refused, never suffixed.
        await assert.rejects(t.ctx.posts.update(owner, await t.ctx.posts.get(manual.post.id), { slug: `${titleSlug}-2` }), (err) => err.status === 409);
    });

    await t.close();
    done();
})();
