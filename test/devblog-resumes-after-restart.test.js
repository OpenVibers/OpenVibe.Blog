'use strict';
/**
 * A week's devblog is written even when the process stopped while the writer ran (12-24): a reservation left behind by
 * a restart or a deploy is taken over by the next tick or the owner's retry once it is older than the lease, while a
 * live one still answers 409; and a run that comes back late, after another attempt took the week over, makes no
 * second post. The backfill plan makes the same call.
 */
const assert = require('assert');
const http = require('http');
const { boot, check, done, makeClock } = require('./helpers/boot');
const { RESERVATION_LEASE, slotTaken } = require('../server/devblog');

const RUN = 'run_01JAB2C3D4E5F6G7H8J9K0MNPQ';
const long = 'We added search to the channel page so readers can find a channel from the page. '.repeat(12);

(async () => {
    const requests = [];
    const held = [];   // resolvers of runs the test holds back
    let hold = false;
    const server = http.createServer(async (req, res) => {
        let raw = ''; for await (const c of req) raw += c;
        const send = (body) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
        if (req.method === 'GET') return send({ citations: [] });
        const body = JSON.parse(raw); requests.push(body);
        if (hold) await new Promise((r) => held.push(r));
        send({ run: { id: RUN, status: 'succeeded', workflow: { key: 'content.devblog', version: 1 }, provenance: { model: 'local-test-writer' }, synthetic: false,
            output: { title: 'Search Party', summary: 'Channel search is ready.', checks: [], blocks: { type: 'root', children: [
                { type: 'hero', attrs: { kicker: 'Devblog' }, children: [{ type: 'text', value: '# Search Party\n\nChannel search is ready.' }] },
                { type: 'section', attrs: { id: 'channel-search' }, children: [{ type: 'text', value: `## Channel search\n\n${long}` }] },
            ] } } } });
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const warned = [];
    const clock = makeClock();
    const t = await boot({ clock, limitsNow: clock.now, log: { log() {}, error() {}, warn: (m) => warned.push(String(m)) },
        env: { OV_AI_INTERNAL_URL: `http://127.0.0.1:${server.address().port}`, BLOG_DEVBLOG_ENABLED: 'on' } });
    const db = t.ctx.store.db;
    const blog = await t.ctx.blogs.official();
    if (!await db.prepare("SELECT 1 AS x FROM blog_memberships WHERE blog_id = ? AND role = 'owner'").get(blog.id)) await t.ctx.blogs.setMember(blog, t.official.subject, 'owner', null);
    t.ctx.media.listShots = async () => [];
    const seed = async (service, at, sha) => await db.prepare(`INSERT INTO changelog_entries (service, repo, sha, subject, deployed_at, committed_at, release, release_lines, major)
        VALUES (?, ?, ?, 'feat: Add channel search', ?, ?, 'r1', 100, 0)`).run(service, `OpenVibers/OpenVibe.${service}`, sha, at, at);
    const slot = async (service, week) => await db.prepare('SELECT * FROM blog_devblog_slots WHERE service = ? AND week_start = ?').get(service, week);
    const devblogPosts = async (service) => Number((await db.prepare('SELECT COUNT(*) AS n FROM blog_devblog_slots s JOIN blog_posts p ON p.id = s.post_id WHERE s.service = ?').get(service)).n);
    const postCount = async () => Number((await db.prepare('SELECT COUNT(*) AS n FROM blog_posts').get()).n);
    const waitHeld = async (n) => { const until = Date.now() + 10000; while (held.length < n) { if (Date.now() > until) throw new Error(`${n} runs never started`); await new Promise((r) => setTimeout(r, 10)); } };
    const lastWeek = '2026-09-14';   // the clock starts on Tuesday 2026-09-22; the tick drafts the week before

    await check('a reservation a stopped process left is written by the tick once the lease is over', async () => {
        await seed('live', '2026-09-16T10:00:00.000Z', 'aaa');
        // What a restart during the writer leaves behind: the week reserved, neither drafted nor failed.
        await db.prepare("INSERT INTO blog_devblog_slots (service, week_start, blog_id, status, attempt, created_at, updated_at) VALUES ('live', ?, ?, 'reserved', 1, ?, ?)")
            .run(lastWeek, blog.id, clock.now(), clock.now());
        await t.ctx.devblog.tick();
        assert.equal(requests.length, 0, 'a live reservation is not written twice');
        await assert.rejects(() => t.ctx.devblog.draft({ kind: 'user', subject: t.official.subject }, blog, { service: 'live', week: lastWeek, retry: true }), (e) => e.code === 'devblog.running');
        clock.advance(RESERVATION_LEASE + 1000);
        await t.ctx.devblog.tick();
        assert.equal(requests.length, 1, 'the tick wrote the week');
        const s = await slot('live', lastWeek);
        assert.equal(s.status, 'drafted');
        assert.equal(Number(s.attempt), 2, 'a new attempt, with its own run');
        assert.match(requests[0].idempotency_key, /:2$/);
        const post = await t.ctx.posts.get(s.post_id);
        assert.equal(post.state, 'draft', 'still a draft for a person to review');
        assert.deepEqual(warned, []);
    });

    await check('the owner’s retry takes over a left reservation of this week', async () => {
        await seed('media', new Date(clock.now()).toISOString(), 'bbb');
        const week = '2026-09-21';
        await db.prepare("INSERT INTO blog_devblog_slots (service, week_start, blog_id, status, attempt, created_at, updated_at) VALUES ('media', ?, ?, 'reserved', 1, ?, ?)")
            .run(week, blog.id, clock.now(), clock.now());
        assert.equal((await t.get('/api/v1/blogs/openvibe/posts/devblog', { as: t.official, json: { service: 'media' } })).status, 409);
        clock.advance(RESERVATION_LEASE + 1000);
        const r = await t.get('/api/v1/blogs/openvibe/posts/devblog', { as: t.official, json: { service: 'media' } });
        assert.equal(r.status, 201, r.text);
        assert.equal((await slot('media', week)).status, 'drafted');
        assert.equal(await devblogPosts('media'), 1);
    });

    await check('a run that comes back after another attempt took the week over makes no second post', async () => {
        await seed('chat', new Date(clock.now()).toISOString(), 'ccc');
        const week = '2026-09-21';
        hold = true;
        const before = requests.length;
        const first = t.get('/api/v1/blogs/openvibe/posts/devblog', { as: t.official, json: { service: 'chat' } });
        await waitHeld(1);
        clock.advance(RESERVATION_LEASE + 1000);
        const second = t.get('/api/v1/blogs/openvibe/posts/devblog', { as: t.official, json: { service: 'chat' } });
        await waitHeld(2);
        assert.equal(requests.length - before, 2);
        held[1]();   // the second attempt finishes first
        const won = await second;
        assert.equal(won.status, 201, won.text);
        const count = await postCount();
        held[0]();   // then the first, late
        const late = await first;
        assert.equal(late.status, 409, late.text);
        hold = false;
        assert.equal(await postCount(), count, 'the late run left no post');
        const s = await slot('chat', week);
        assert.equal(s.status, 'drafted', 'the late run did not mark the week failed');
        assert.equal(s.post_id, won.json().post.id);
    });

    await check('the backfill plan counts a left reservation as free and a live one as taken', async () => {
        const now = Date.now();
        assert.equal(slotTaken({ status: 'reserved', updated_at: now }, now), true);
        assert.equal(slotTaken({ status: 'reserved', updated_at: now - RESERVATION_LEASE - 1 }, now), false);
        assert.equal(slotTaken({ status: 'drafted', updated_at: 0 }, now), true);
        assert.equal(slotTaken({ status: 'failed', updated_at: now }, now), false);
    });

    hold = false; for (const go of held.splice(0)) go();   // nothing left waiting when a step failed
    await t.close(); await new Promise((r) => server.close(r)); done();
})();
