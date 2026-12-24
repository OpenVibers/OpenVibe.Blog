'use strict';
/**
 * Prose gate × publication receipts (plan card 34, SRC-04). A synthetic draft that repeats the old patch notes template
 * is refused on every way it can be published: now (API, the no-script form, two at once), scheduled, and a job that
 * comes due (one queued before the gate existed, and one whose post became Patch notes while it waited). Each refusal
 * writes no receipt (GET /api/v1/posts/{id}/receipts), sends no published event and leaves the post non-public; a clean
 * draft on the same paths is receipted, so the checks cannot pass by nothing running. No real posts are made.
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

const MIN = 60 * 1000;
const PROSE = 'We kept the conversation beside the clip while you watch, so you can scroll back without losing your place.';
const TEMPLATE = `3 changes worth a look this round. The short version, then the details.\n\n${PROSE}\n\n2 changes on Live; each is in the full list below.`;
const COUNTS = '| Site | Changes |\n| --- | ---: |\n| Live | 2 |\n| Run | 1 |';

(async () => {
    const t = await boot();
    const ann = t.network.addUser('ann');
    await t.get('/api/v1/blogs', { as: ann, json: {} });
    const mk = async (title, body, extra = {}) => {
        const r = await t.get('/api/v1/blogs/ann/posts', { as: ann, json: { title, body, visibility: 'public', ...extra } });
        assert.strictEqual(r.status, 201, r.text);
        return r.json().post;
    };
    const publish = (id) => t.get(`/api/v1/posts/${id}/publish`, { as: ann, json: {} });
    const receipts = async (id) => {
        const r = await t.get(`/api/v1/posts/${id}/receipts`, { as: ann });
        assert.strictEqual(r.status, 200, r.text);
        return r.json().receipts;
    };
    const published = async (id) => (await t.events('blog.post.published')).filter((e) => e.subject.id === id);

    /** Refused and left behind: no receipt, no published event, no public page, not in the public list or feed. */
    const nonPublic = async (post, label) => {
        assert.deepStrictEqual(await receipts(post.id), [], `${label}: no receipt`);
        assert.deepStrictEqual(await published(post.id), [], `${label}: no published event`);
        const row = await t.ctx.posts.get(post.id);
        assert.notStrictEqual(row.state, 'published', label);
        assert.strictEqual(row.published_revision, null, label);
        assert.strictEqual(await t.ctx.posts.receipt(row), null, `${label}: no current receipt`);
        assert.strictEqual((await t.get(`/@ann/${post.slug}`)).status, 404, `${label}: no public page`);
        const listed = (await t.ctx.posts.listPublished({})).posts.map((p) => p.id);
        assert.ok(!listed.includes(post.id), `${label}: not listed`);
        const feed = await t.get('/@ann/feed.json');
        assert.strictEqual(feed.status, 200, `${label}: the feed answers`);
        assert.ok(!feed.text.includes(`/@ann/${post.slug}`), `${label}: not in the feed`);
    };

    await check('a template draft published now is refused, with no receipt, and stays non-public', async () => {
        const p = await mk('Template now', TEMPLATE);
        const r = await publish(p.id);
        assert.strictEqual(r.status, 409, r.text);
        assert.strictEqual(r.json().code, 'post.patch_template');
        await nonPublic(p, 'API publish');
        assert.strictEqual((await t.ctx.posts.get(p.id)).state, 'draft');
    });

    await check('the no-script form and two publishes at once are refused the same way', async () => {
        const p = await mk('Template form', TEMPLATE);
        const form = await t.get(`/write/posts/${p.id}/publish`, { as: ann, form: { _csrf: t.csrf(ann), revision: '1' } });
        assert.strictEqual(form.status, 409, form.text);
        await nonPublic(p, 'form publish');
        const both = await Promise.all([publish(p.id), publish(p.id)]);
        assert.deepStrictEqual(both.map((r) => r.status), [409, 409]);
        await nonPublic(p, 'two at once');
    });

    await check('scheduling a template draft is refused up front: no job, no receipt, still a draft', async () => {
        const p = await mk('Template scheduled', TEMPLATE);
        const s = await t.get(`/api/v1/posts/${p.id}/schedule`, { as: ann, json: { at: new Date(t.clock.now() + 10 * MIN).toISOString() } });
        assert.strictEqual(s.status, 409, s.text);
        assert.strictEqual(s.json().code, 'post.patch_template');
        assert.deepStrictEqual(await t.ctx.store.scheduler.jobs(p.id), []);
        t.clock.advance(11 * MIN);
        await t.ctx.worker.scheduleTick();
        await nonPublic(p, 'refused schedule');
        assert.strictEqual((await t.ctx.posts.get(p.id)).state, 'draft');
    });

    await check('a job queued before the gate comes due: every attempt is refused, no receipt, then it fails back to draft', async () => {
        const p = await mk('Template due', TEMPLATE);
        // What an earlier release left behind: a pending job and a post that says scheduled.
        const { job } = await t.ctx.store.scheduler.schedule({ entityId: p.id, action: 'publish', runAt: t.clock.now() + 10 * MIN, revision: 1 });
        await t.ctx.store.db.prepare("UPDATE blog_posts SET state = 'scheduled' WHERE id = ?").run(p.id);
        assert.deepStrictEqual(await receipts(p.id), [], 'nothing while it waits');
        // Every retry until the scheduler gives up, and two ticks after it: none of them publishes.
        const failed = [];
        for (let i = 0; i < 6; i++) {
            t.clock.advance(11 * MIN);
            const tick = await t.ctx.worker.scheduleTick();
            assert.ok(tick, 'the tick ran');
            assert.deepStrictEqual(tick.done, [], `tick ${i + 1} published nothing`);
            failed.push(...tick.failed.map((j) => j.id));
            await nonPublic(p, `tick ${i + 1}`);
        }
        assert.deepStrictEqual(failed, [job.id], 'the job ends failed, once');
        const [stored] = await t.ctx.store.scheduler.jobs(p.id);
        assert.strictEqual(stored.status, 'failed');
        assert.ok(stored.attempts > 1, 'it was retried, and refused each time');
        assert.match(stored.lastError, /old patch notes template/);
        assert.strictEqual((await t.ctx.posts.get(p.id)).state, 'draft', 'no longer says scheduled');
        assert.strictEqual((await t.events('blog.schedule.failed')).filter((e) => e.subject.id === p.id).length, 1);
        await nonPublic(p, 'after the job failed');
    });

    await check('a post that became Patch notes while its publish waited is refused when due, with no receipt', async () => {
        const p = await mk('Counts only', COUNTS);
        const s = await t.get(`/api/v1/posts/${p.id}/schedule`, { as: ann, json: { at: new Date(t.clock.now() + 10 * MIN).toISOString(), revision: 1 } });
        assert.strictEqual(s.status, 201, 'an ordinary table may be scheduled');
        const tag = await t.get(`/api/v1/posts/${p.id}`, { as: ann, method: 'PATCH', json: { expected_revision: 1, tags: ['patch-notes'] } });
        assert.strictEqual(tag.status, 200, tag.text);
        t.clock.advance(11 * MIN);
        const tick = await t.ctx.worker.scheduleTick();
        assert.deepStrictEqual(tick.done, [], JSON.stringify(tick));
        assert.match((await t.ctx.store.scheduler.jobs(p.id))[0].lastError || '', /Tell the reader what changed/);
        await nonPublic(p, 'tagged while it waited');
    });

    await check('the same paths with real prose publish and are receipted (the refusals are the gate, not a stall)', async () => {
        const now = await mk('Prose now', PROSE);
        const r = await publish(now.id);
        assert.strictEqual(r.status, 200, r.text);
        assert.deepStrictEqual(await receipts(now.id), [r.json().receipt]);
        assert.strictEqual(r.json().receipt.public, true);
        const due = await mk('Prose due', PROSE);
        await t.ctx.store.scheduler.schedule({ entityId: due.id, action: 'publish', runAt: t.clock.now() + 10 * MIN, revision: 1 });
        t.clock.advance(11 * MIN);
        assert.strictEqual((await t.ctx.worker.scheduleTick()).done.length, 1);
        const [rc] = await receipts(due.id);
        assert.ok(rc, 'the due publish is receipted');
        assert.strictEqual(rc.public, true);
        assert.strictEqual((await t.get(`/@ann/${due.slug}`)).status, 200);
        const feed = await t.get('/@ann/feed.json');
        assert.ok(feed.text.includes(`/@ann/${due.slug}`), 'the feed check can see a published post');
    });

    done();
})().catch((err) => { console.error(err); process.exit(1); });
