'use strict';
// Item 172 (Blog producer): publishing an AI-authored post to the public queues one anonymous
// INTERNAL raw ai.activity (pinned ai.activity@1: kind blog_draft, counts.actions — never an
// author, blog, post id, title or request trace). Raw events never publish publicly: Network's
// consumer rolls them into cohort-floored aggregates. Drafts, private/unlisted/members posts,
// human posts, quiet backdated publishes and other transitions queue none. Delivery is tested
// through the real publish paths (manual, scheduled, pipeline, no-JS editor, Share sheet) against
// the real outbox: off by default (BLOG_AI_ACTIVITY, until Events grants Blog the type), and when
// on, exactly one producer (this file's emitter replaces main's #585, so a publish never counts twice),
// only AI-mode revisions (#585: hybrid is not AI activity), the payload minute is the post's
// publication time (#585), committed with the change or rolled back with it, a refused event's
// receipt retried, and Network's scoped receipt lookup.
const assert = require('assert');
const http = require('http');
const { activityOf, emitActivity, minuteOf } = require('../server/domain/ai-activity');
const contracts = require('openvibe-contracts');
const { validate } = contracts;
const { boot, check, done } = require('./helpers/boot');

const NOW = Date.parse('2026-12-20T10:00:37.123Z');
const RUN = 'run_01JAB2C3D4E5F6G7H8J9K0MNPQ';
const LONG = Array.from({ length: 120 }, (_, i) => `word${i}`).join(' ');

(async () => {
    const enters = { before: { state: 'draft', visibility: 'public' }, after: { state: 'published', visibility: 'public' }, blogStatus: 'active', authorshipMode: 'ai', nowMs: NOW };
    const p = activityOf(enters);
    assert.deepStrictEqual(p,
        { kind: 'blog_draft', site: 'blog', at: '2026-12-20T10:00:00.000Z', counts: { actions: 1 }, actor: null },
        'entering published+public is anonymous, minute-rounded counts only');
    assert.ok(validate('ai.activity@1', p).valid, 'the pinned ai.activity@1 validator accepts the payload');
    // #585's rules: the payload minute is the post's publication time; only an AI-mode revision counts.
    const dated = activityOf({ ...enters, atMs: Date.UTC(2026, 11, 19, 15, 43, 27, 456) });
    assert.deepStrictEqual(dated, { kind: 'blog_draft', site: 'blog', at: '2026-12-19T15:43:00.000Z', counts: { actions: 1 }, actor: null },
        'the minute is the publication time, not the moment the change ran');
    assert.deepStrictEqual(contracts.validate('ai.activity@1', dated), { valid: true, errors: [] });
    assert.strictEqual(activityOf({ ...enters, atMs: null }).at, '2026-12-20T10:00:00.000Z', 'no publication time: the change time');
    assert.ok(activityOf({ ...enters, before: { state: 'published', visibility: 'unlisted' } }), 'making an unlisted published post public counts');

    for (const [why, input] of [
        ['already public names nothing again', { ...enters, before: { state: 'published', visibility: 'public' } }],
        ['a suspended blog never counts', { ...enters, blogStatus: 'suspended' }],
        ['quiet names nothing', { ...enters, quiet: true }],
        ['a private post never counts', { ...enters, after: { state: 'published', visibility: 'private' } }],
        ['an unlisted post never counts', { ...enters, after: { state: 'published', visibility: 'unlisted' } }],
        ['a members post never counts', { ...enters, after: { state: 'published', visibility: 'members' } }],
        ['a draft never counts', { ...enters, after: { state: 'draft', visibility: 'public' } }],
        ['a hybrid (person-edited AI) post is not AI activity (#585)', { ...enters, authorshipMode: 'hybrid' }],
        ['a human post is not AI activity', { ...enters, authorshipMode: 'human' }],
        ['an imported post is not AI activity', { ...enters, authorshipMode: 'imported' }],
        ['no authorship record names nothing', { ...enters, authorshipMode: null }],
    ]) assert.equal(activityOf(input), null, why);

    // Full-envelope privacy + durable receipt at the emitter: internal, service subject, its own
    // preset trace_id (the SDK would otherwise stamp the publication batch's trace onto this row),
    // no post id anywhere, and a second emission for the same post is receipt-blocked.
    const sent = [];
    let claimedRow = { post_id: 'post_secret' };
    const fakeStore = {
        tx: async (fn) => fn(),
        db: { prepare: () => ({ get: () => claimedRow, run: () => ({}) }) },
    };
    const outbox = { emit: async (env, opts) => { sent.push([env, opts]); return { ...env, event_id: 'evt_test123' }; } };
    const env = await emitActivity(outbox, fakeStore, { ...enters, postId: 'post_secret', traceparent: 'tp-secret-1' });
    assert.equal(sent.length, 1);
    assert.equal(env.event_type, 'ai.activity');
    assert.equal(env.visibility, 'internal', 'raw events never publish publicly');
    assert.deepStrictEqual(env.actor, { type: 'service', id: 'blog' });
    assert.deepStrictEqual(env.subject, { type: 'service', id: 'blog' }, 'no post id in the subject');
    assert.match(env.trace_id, /^[0-9a-f]{32}$/, 'the envelope carries its own preset trace_id');
    assert.ok(!JSON.stringify([env, sent[0][1]]).includes('post_secret'), 'no post id anywhere in the envelope');
    assert.ok(!JSON.stringify([env, sent[0][1]]).includes('tp-secret-1'), 'no caller trace anywhere in the envelope');
    claimedRow = undefined;
    assert.equal(await emitActivity(outbox, fakeStore, { ...enters, postId: 'post_secret' }), null, 'the durable receipt blocks a second emission');
    assert.equal(sent.length, 1, 'a receipted post queues nothing more');
    assert.equal(await emitActivity(outbox, fakeStore, { ...enters, after: { state: 'published', visibility: 'private' }, postId: 'post_secret' }), null);
    assert.equal(sent.length, 1, 'the private publish queued nothing');

    // Actual delivery through the publish paths, against the real outbox rows.
    const aiSrv = await new Promise((r) => { const s = http.createServer((req, res) => {
        let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => {
            const json = (st, o) => { res.writeHead(st, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
            if (req.method === 'POST' && req.url.startsWith('/api/v1/runs')) {
                return json(201, { run: { id: RUN, status: 'succeeded', workflow: { key: 'blog.draft_post', version: 3 }, synthetic: false, provenance: { model: 'm-1' },
                    output: { title: 'Why we self-host', dek: 'Owning the stack', body_markdown: `## Why\n\n${LONG}`, tags: ['hosting'], citations: [], gaps: [] } } });
            }
            if (req.url === `/api/v1/runs/${RUN}/citations`) return json(200, { citations: [] });
            json(404, {});
        });
    }).listen(0, '127.0.0.1', () => r(s)); });

    // The ai-draft budget is five a minute: the limiter's own clock moves a minute on per draft.
    const lim = { now: Date.parse('2026-12-20T09:00:00Z') };
    const t = await boot({ env: { OV_AI_INTERNAL_URL: `http://127.0.0.1:${aiSrv.address().port}` }, limitsNow: () => lim.now });
    const fay = t.network.addUser('fay', { display_name: 'Fay' });
    await t.get('/api/v1/blogs', { as: fay, json: {} });
    const db = t.ctx.store.db;
    const csrf = t.csrf(fay);
    const mkDraft = async (topic) => {
        lim.now += 61 * 1000;
        const r = await t.get('/api/v1/blogs/fay/posts/ai-draft', { as: fay, json: { topic } });
        assert.strictEqual(r.status, 201, r.text);
        const post = r.json().post;
        const review = await t.get(`/api/v1/posts/${post.id}/reviews`, { as: fay, json: { revision: 1, decision: 'approved', note: 'Checked' } });
        assert.ok([200, 201].includes(review.status), `review: ${review.status} ${review.text.slice(0, 200)}`);
        return post;
    };
    const activities = () => t.events('ai.activity');
    const count = async () => (await activities()).length;
    const receipt = async (id) => await db.prepare('SELECT * FROM ai_activity_receipts WHERE post_id = ?').get(id);
    const publish = async (id) => { const r = await t.get(`/api/v1/posts/${id}/publish`, { as: fay, json: {} }); assert.strictEqual(r.status, 200, r.text.slice(0, 200)); };
    const unpublish = async (id) => { const r = await t.get(`/api/v1/posts/${id}/unpublish`, { as: fay, json: {} }); assert.strictEqual(r.status, 200, r.text.slice(0, 200)); };
    const patch = async (id, json) => { const r = await t.get(`/api/v1/posts/${id}`, { as: fay, method: 'PATCH', json }); assert.strictEqual(r.status, 200, r.text.slice(0, 200)); };
    const share = (id, audience) => t.get(`/api/v1/post/${id}/share`, { as: fay, method: 'PUT', headers: { 'x-requested-with': 'ov-share' }, json: { audience } });
    const shareRow = async (id) => await db.prepare("SELECT audience FROM shares WHERE service = 'blog' AND kind = 'post' AND resource_id = ?").get(id);
    /** An AI post published to Anyone with the link (unlisted): no count yet, the share row says link. */
    const publishedUnlisted = async (topic) => {
        const post = await mkDraft(topic);
        await db.prepare('UPDATE blog_posts SET visibility = ? WHERE id = ?').run('unlisted', post.id);
        await publish(post.id);
        assert.strictEqual((await shareRow(post.id)).audience, 'link');
        assert.strictEqual(await receipt(post.id), undefined, 'an unlisted publish is not counted');
        return post;
    };
    /** Make the next ai.activity emission throw, inside whatever transaction emits it. */
    const failNextActivity = () => {
        const real = t.ctx.outbox.emit;
        t.ctx.outbox.emit = async (env, opts) => {
            if (env && env.event_type === 'ai.activity') { t.ctx.outbox.emit = real; throw new Error('injected: the activity row failed'); }
            return await real(env, opts);
        };
        return () => { t.ctx.outbox.emit = real; };
    };

    // Events refuses ai.activity from Blog (403, permanent) until it grants the declared type (Events#523), and the
    // refused event would leave each such post uncounted. So the switch is off by default: nothing is queued and
    // nothing is receipted, on any path, until BLOG_AI_ACTIVITY=on.
    await check('off by default: a public AI publish queues no activity and spends no receipt (API, editor, Share)', async () => {
        assert.strictEqual(t.ctx.config.aiActivity.enabled, false, 'BLOG_AI_ACTIVITY is off unless set');
        assert.strictEqual(require('../server/config').load({ BLOG_AI_ACTIVITY: 'on' }).aiActivity.enabled, true);
        assert.strictEqual(require('../server/config').load({ BLOG_AI_ACTIVITY: '1' }).aiActivity.enabled, false, 'only "on" turns it on');
        const post = await mkDraft('Gated one');
        await publish(post.id);
        assert.strictEqual(await count(), 0, 'no ai.activity while the switch is off');
        assert.strictEqual(await receipt(post.id), undefined, 'no receipt spent while the switch is off');
        const form = await mkDraft('Gated form one');
        assert.strictEqual((await t.get(`/write/posts/${form.id}/publish`, { as: fay, form: { _csrf: csrf, revision: '1' } })).status, 303);
        assert.strictEqual(await count(), 0, 'the no-JS editor queues nothing while the switch is off');
        assert.strictEqual(await receipt(form.id), undefined);
        const unlisted = await publishedUnlisted('Gated share one');
        assert.strictEqual((await share(unlisted.id, 'public')).status, 200);
        assert.strictEqual(await count(), 0, 'the Share sheet queues nothing while the switch is off');
        assert.strictEqual(await receipt(unlisted.id), undefined);
    });
    t.ctx.config.aiActivity.enabled = true;   // BLOG_AI_ACTIVITY=on for the rest (the same config object the app reads)

    await check('switched on, one producer: an AI draft counts nothing; approving and publishing it publicly counts exactly once', async () => {
        const post = await mkDraft('Why we self-host');
        assert.strictEqual(await count(), 0, 'a draft emits nothing');
        await publish(post.id);
        const events = await activities();
        assert.strictEqual(events.length, 1, 'exactly one ai.activity for one publish (no second producer)');
        const ev = events[0];
        assert.strictEqual(ev.visibility, 'internal');
        assert.deepStrictEqual(contracts.validate('ai.activity@1', ev.payload), { valid: true, errors: [] });
        assert.ok(!JSON.stringify(ev).includes(post.id), 'no post id anywhere in the envelope');
        assert.ok(!JSON.stringify(ev).includes('Why we self-host'), 'no title in the envelope');
        assert.ok((await receipt(post.id)).event_id === ev.event_id);
    });

    await check('a private AI post publishes no activity; a human post publishes no activity', async () => {
        const priv = await mkDraft('Private thoughts');
        await patch(priv.id, { visibility: 'private' });
        await publish(priv.id);
        assert.strictEqual(await count(), 1, 'the private publish added none');
        const human = await t.get('/api/v1/blogs/fay/posts', { as: fay, json: { title: 'By hand', body: `Hand written.\n\n${LONG}` } });
        assert.strictEqual(human.status, 201, human.text.slice(0, 200));
        await publish(human.json().post.id);
        assert.strictEqual(await count(), 1, 'a human publish added none');
    });

    let manualPost = null;
    let unlistedPost = null;
    await check('manual publish queues one internal schema-valid activity, envelope-clean', async () => {
        const post = await mkDraft('Manual one');
        manualPost = post;
        const r = await t.get(`/api/v1/posts/${post.id}/publish`, { as: fay, json: {}, headers: { traceparent: '00-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-bbbbbbbbbbbbbbbb-01' } });
        assert.strictEqual(r.status, 200, r.text);
        const acts = await activities();
        assert.strictEqual(acts.length, 2, 'exactly one more activity event');
        const ev = acts[1];
        assert.strictEqual(ev.visibility, 'internal');
        assert.deepStrictEqual(ev.payload, { kind: 'blog_draft', site: 'blog', at: ev.payload.at, counts: { actions: 1 }, actor: null });
        assert.ok(/T\d\d:\d\d:00(\.000)?Z$/.test(ev.payload.at), `minute-rounded: ${ev.payload.at}`);
        assert.ok(validate('ai.activity@1', ev.payload).valid, 'queued payload passes the pinned validator');
        assert.deepStrictEqual(ev.subject, { type: 'service', id: 'blog' });
        const whole = JSON.stringify(ev);
        assert.ok(!whole.includes(post.id), 'no post id in the full envelope');
        assert.ok(!whole.includes('Why we self-host'), 'no title in the full envelope');
        assert.ok(!whole.includes('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'), 'no request trace in the full envelope');
        assert.match(ev.trace_id, /^[0-9a-f]{32}$/, 'the stored envelope carries its own trace_id');
        assert.notStrictEqual(ev.trace_id, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'the publication batch trace was not copied onto the raw activity');
        const rec = await receipt(post.id);
        assert.ok(rec && rec.event_id === ev.event_id, 'the durable receipt links this post to the emitted event (private reference)');
        // Retry: publishing the same revision again changes nothing and queues nothing more.
        await publish(post.id);
        assert.strictEqual(await count(), 2, 'a publish retry queues no second activity');
    });

    await check('manual publish rollback: a failed activity row rolls the publish back; the retry counts once', async () => {
        const post = await mkDraft('Rollback one');
        const before = await count();
        const restore = failNextActivity();
        const r = await t.get(`/api/v1/posts/${post.id}/publish`, { as: fay, json: {} });
        restore();
        assert.ok(r.status >= 500, `the publish failed: ${r.status}`);
        assert.notStrictEqual((await db.prepare('SELECT state FROM blog_posts WHERE id = ?').get(post.id)).state, 'published', 'the publish rolled back with it');
        assert.strictEqual(await receipt(post.id), undefined, 'no receipt without the change');
        await publish(post.id);
        assert.strictEqual(await count(), before + 1, 'the retry counted exactly once');
        assert.ok((await receipt(post.id)).event_id);
    });

    await check('scheduled publish queues its activity when the worker runs it', async () => {
        const post = await mkDraft('Scheduled one');
        const before = await count();
        const when = new Date(t.clock.now() + 10 * 60 * 1000).toISOString();
        const s = await t.get(`/api/v1/posts/${post.id}/schedule`, { as: fay, json: { at: when } });
        assert.strictEqual(s.status, 201, s.text);
        assert.strictEqual(await count(), before, 'nothing queues before the hour');
        t.clock.advance(11 * 60 * 1000);
        const ran = await t.ctx.worker.scheduleTick();
        assert.strictEqual(ran.done.length, 1, 'the scheduled publish ran');
        const acts = await activities();
        assert.strictEqual(acts.length, before + 1, 'the scheduled public AI publish counts once');
        assert.ok(validate('ai.activity@1', acts[acts.length - 1].payload).valid);
        assert.ok((await receipt(post.id)).event_id);
    });

    await check('a pipeline publish dated within its day counts once', async () => {
        const post = await mkDraft('Pipeline one');
        const before = await count();
        const datedAt = t.clock.now() - 60 * 60 * 1000;
        const out = await t.ctx.posts.applyPublish(post.id, 1, { kind: 'service', service: 'svc:blog' }, { at: datedAt });
        assert.strictEqual(out.changed, true);
        assert.strictEqual(await count(), before + 1, 'the pipeline publish counted');
        assert.strictEqual((await activities()).pop().payload.at, minuteOf(datedAt), 'its minute is the post\'s publication time (#585)');
        await t.ctx.posts.applyPublish(post.id, 1, { kind: 'service', service: 'svc:blog' }, { at: t.clock.now() - 60 * 60 * 1000 });
        assert.strictEqual(await count(), before + 1, 'the pipeline retry did not');
    });

    await check('a quiet (backdated pipeline) publish queues no activity', async () => {
        const post = await mkDraft('Quiet one');
        const before = await count();
        const out = await t.ctx.posts.applyPublish(post.id, 1, { kind: 'user', subject: fay.subject }, { at: t.clock.now() - 3 * 86400000 });
        assert.strictEqual(out.changed, true, 'the pipeline publish lands');
        assert.strictEqual(await count(), before, 'quiet publishes stay out of the hourly counts');
    });

    await check('the no-JS editor: a form publish counts once, a form republish does not', async () => {
        const post = await mkDraft('Editor one');
        const before = await count();
        const r = await t.get(`/write/posts/${post.id}/publish`, { as: fay, form: { _csrf: csrf, revision: '1' } });
        assert.strictEqual(r.status, 303, r.text.slice(0, 200));
        assert.strictEqual(await count(), before + 1, 'the editor publish counted');
        assert.strictEqual((await t.get(`/write/posts/${post.id}/unpublish`, { as: fay, form: { _csrf: csrf } })).status, 303);
        assert.strictEqual((await t.get(`/write/posts/${post.id}/publish`, { as: fay, form: { _csrf: csrf, revision: '1' } })).status, 303);
        assert.strictEqual(await count(), before + 1, 'the editor republish did not');
    });

    await check('the no-JS editor: unlisted → public counts once', async () => {
        const post = await publishedUnlisted('Editor unlisted one');
        const before = await count();
        const r = await t.get(`/write/posts/${post.id}`, { as: fay, form: { _csrf: csrf, expectedRevision: '1', visibility: 'public' } });
        assert.strictEqual(r.status, 303, r.text.slice(0, 200));
        assert.strictEqual((await db.prepare('SELECT visibility FROM blog_posts WHERE id = ?').get(post.id)).visibility, 'public');
        assert.strictEqual(await count(), before + 1, 'becoming public in the editor counted');
    });

    await check('a nonpublic AI publish queues no activity', async () => {
        const before = await count();
        unlistedPost = await publishedUnlisted('Unlisted one');
        assert.strictEqual(await count(), before, 'unlisted AI work never counts');
    });

    await check('republishing counts once: receipt blocks the second publish', async () => {
        const post = manualPost;
        await publish(post.id);
        const before = await count();
        await unpublish(post.id);
        await publish(post.id);
        assert.strictEqual(await count(), before, 'unpublish + republish queued no second activity');
        assert.strictEqual((await db.prepare('SELECT COUNT(*) AS n FROM ai_activity_receipts WHERE post_id = ?').get(post.id)).n, 1, 'exactly one durable receipt');
    });

    await check('a receipt whose event Events refused for good is not spent: the next public transition counts', async () => {
        const post = manualPost;
        const first = (await receipt(post.id)).event_id;
        const before = await count();
        await db.prepare('UPDATE event_outbox SET rejected_at = ?, last_error = ? WHERE event_id = ?').run(t.clock.now(), 'Events 403', first);
        await unpublish(post.id);
        await publish(post.id);
        assert.strictEqual(await count(), before + 1, 'the refused count was retried once');
        const second = (await receipt(post.id)).event_id;
        assert.ok(second && second !== first, 'the receipt now names the new event');
        await unpublish(post.id);
        await publish(post.id);
        assert.strictEqual(await count(), before + 1, 'a receipt whose event was not refused still holds');
    });

    await check('making an unlisted published post public counts once (API)', async () => {
        const before = await count();
        await patch(unlistedPost.id, { visibility: 'public' });
        assert.strictEqual(await count(), before + 1, 'becoming public counted exactly once');
        await patch(unlistedPost.id, { visibility: 'unlisted' });
        await patch(unlistedPost.id, { visibility: 'public' });
        assert.strictEqual(await count(), before + 1, 'already counted: public again does not recount');
    });

    // Point 2: the Share sheet commits its audience change first and syncs afterwards, best effort. The count must
    // not live in that after-commit callback: it commits with the audience change, or rolls back with it.
    await check('Share: link → Everyone counts once, in the share transaction; already-public does not recount', async () => {
        const post = await publishedUnlisted('Share one');
        const before = await count();
        const r = await share(post.id, 'public');
        assert.strictEqual(r.status, 200, r.text.slice(0, 200));
        assert.strictEqual(await count(), before + 1, 'the Share sheet made it public: one count');
        assert.strictEqual((await receipt(post.id)).event_id, (await activities()).pop().event_id);
        assert.strictEqual((await share(post.id, 'public')).status, 200);
        assert.strictEqual((await share(post.id, 'link')).status, 200);
        assert.strictEqual((await share(post.id, 'public')).status, 200);
        assert.strictEqual(await count(), before + 1, 'already counted: back to Everyone does not recount');
    });

    await check('Share: the first public count survives a failed after-commit sync', async () => {
        const post = await publishedUnlisted('Share sync one');
        const before = await count();
        const real = t.ctx.publication.afterChange;
        t.ctx.publication.afterChange = async () => { throw new Error('injected: the after-commit sync failed'); };
        let r;
        try { r = await share(post.id, 'public'); } finally { t.ctx.publication.afterChange = real; }
        assert.strictEqual(r.status, 200, r.text.slice(0, 200));
        assert.strictEqual((await shareRow(post.id)).audience, 'public', 'the share committed');
        assert.strictEqual(await count(), before + 1, 'and so did its count');
        assert.ok((await receipt(post.id)).event_id, 'with its receipt');
    });

    await check('Share rollback: a failed activity row rolls the audience change back; the retry counts once', async () => {
        const post = await publishedUnlisted('Share rollback one');
        const before = await count();
        const restore = failNextActivity();
        const r = await share(post.id, 'public');
        restore();
        assert.ok(r.status >= 500, `the share failed: ${r.status}`);
        assert.strictEqual((await shareRow(post.id)).audience, 'link', 'the audience change rolled back');
        assert.strictEqual((await db.prepare('SELECT visibility FROM blog_posts WHERE id = ?').get(post.id)).visibility, 'unlisted');
        assert.strictEqual(await receipt(post.id), undefined, 'no receipt without the change');
        assert.strictEqual((await share(post.id, 'public')).status, 200);
        assert.strictEqual(await count(), before + 1, 'the retry counted exactly once');
    });

    await check('Share on a suspended blog counts nothing', async () => {
        const post = await publishedUnlisted('Share suspended one');
        const before = await count();
        await db.prepare("UPDATE blogs SET status = 'suspended' WHERE handle = 'fay'").run();
        try {
            await share(post.id, 'public');
            assert.strictEqual(await count(), before, 'no activity while the blog is suspended');
            assert.strictEqual(await receipt(post.id), undefined);
        } finally {
            await db.prepare("UPDATE blogs SET status = 'active' WHERE handle = 'fay'").run();
        }
    });

    await check('the due scheduled path rechecks blog status: a suspended blog queues nothing', async () => {
        const post = await mkDraft('Suspended one');
        const when = new Date(t.clock.now() + 10 * 60 * 1000).toISOString();
        assert.strictEqual((await t.get(`/api/v1/posts/${post.id}/schedule`, { as: fay, json: { at: when } })).status, 201);
        const before = await count();
        await db.prepare("UPDATE blogs SET status = 'suspended' WHERE handle = 'fay'").run();
        t.clock.advance(11 * 60 * 1000);
        await t.ctx.worker.scheduleTick();
        assert.strictEqual(await count(), before, 'no activity while the blog is suspended');
        await db.prepare("UPDATE blogs SET status = 'active' WHERE handle = 'fay'").run();
    });

    // Point 3: Network rechecks a receipt before counting, through a scoped lookup that answers only { countable }.
    await check('the receipt lookup is Network-only, answers { countable } alone and follows the post', async () => {
        const post = await mkDraft('Lookup one');
        await publish(post.id);
        const eventId = (await receipt(post.id)).event_id;
        assert.ok(eventId);
        const net = t.network.serviceToken('network', ['blog.ai_activity.verify']);
        const lookup = (id, as = net) => t.get(`/internal/ai-activity/receipts/${encodeURIComponent(id)}`, as ? { as } : {});
        const countable = async (id = eventId) => {
            const r = await lookup(id);
            assert.strictEqual(r.status, 200, r.text.slice(0, 200));
            assert.deepStrictEqual(Object.keys(r.json()), ['countable'], 'nothing but countable');
            assert.ok(!r.text.includes(post.id) && !r.text.includes('Why we self-host') && !r.text.includes('fay'), 'no post id, title or blog');
            assert.strictEqual(r.headers.get('cache-control'), 'no-store');
            return r.json().countable;
        };

        assert.strictEqual((await lookup(eventId, null)).status, 401, 'anonymous');
        assert.strictEqual((await lookup(eventId, fay)).status, 401, 'a person');
        assert.strictEqual((await lookup(eventId, t.network.serviceToken('network', ['blog.post.read']))).status, 403, 'Network without the capability');
        assert.strictEqual((await lookup(eventId, t.network.serviceToken('ai', ['blog.ai_activity.verify']))).status, 403, 'another service with it');

        assert.strictEqual(await countable(), true, 'published, public, active, listed');
        assert.strictEqual(await countable('evt_01JAB2C3D4E5F6G7H8J9K0MNPQ'), false, 'an unknown event id looks like a withdrawn post');
        assert.strictEqual(await countable(''.padEnd(201, 'x')), false);

        await patch(post.id, { visibility: 'unlisted' });
        assert.strictEqual(await countable(), false, 'unlisted');
        await patch(post.id, { visibility: 'private' });
        assert.strictEqual(await countable(), false, 'private');
        await patch(post.id, { visibility: 'public' });
        assert.strictEqual(await countable(), true);

        await db.prepare("UPDATE blog_posts SET visibility = 'members', entitlement_key = 'vip.blog.fay' WHERE id = ?").run(post.id);
        assert.strictEqual(await countable(), false, 'members-only');
        await db.prepare("UPDATE blog_posts SET visibility = 'public', entitlement_key = NULL WHERE id = ?").run(post.id);
        assert.strictEqual(await countable(), true);

        await db.prepare("UPDATE shares SET audience = 'people' WHERE service = 'blog' AND kind = 'post' AND resource_id = ?").run(post.id);
        assert.strictEqual(await countable(), false, 'shared with specific people only');
        await db.prepare("UPDATE shares SET audience = 'public' WHERE service = 'blog' AND kind = 'post' AND resource_id = ?").run(post.id);

        const rejected = await t.get(`/api/v1/posts/${post.id}/reviews`, { as: fay, json: { revision: 1, decision: 'rejected', note: 'Pulled' } });
        assert.ok([200, 201].includes(rejected.status), rejected.text.slice(0, 200));
        assert.strictEqual(await countable(), false, 'hidden by the publishing gate (review withdrawn)');
        const approved = await t.get(`/api/v1/posts/${post.id}/reviews`, { as: fay, json: { revision: 1, decision: 'approved', note: 'Back' } });
        assert.ok([200, 201].includes(approved.status), approved.text.slice(0, 200));
        assert.strictEqual(await countable(), true);

        await db.prepare('UPDATE blog_posts SET published_revision = 99 WHERE id = ?').run(post.id);
        assert.strictEqual(await countable(), false, 'unavailable: its published revision is gone');
        await db.prepare('UPDATE blog_posts SET published_revision = 1 WHERE id = ?').run(post.id);
        assert.strictEqual(await countable(), true);

        await db.prepare("UPDATE blogs SET status = 'suspended' WHERE handle = 'fay'").run();
        assert.strictEqual(await countable(), false, 'inactive blog');
        await db.prepare("UPDATE blogs SET status = 'active' WHERE handle = 'fay'").run();
        assert.strictEqual(await countable(), true);

        await unpublish(post.id);
        assert.strictEqual(await countable(), false, 'unpublished');
        await publish(post.id);
        assert.strictEqual(await countable(), true, 'republished (and not recounted)');

        const del = await t.get(`/api/v1/posts/${post.id}`, { as: fay, method: 'DELETE' });
        assert.ok([200, 204].includes(del.status), del.text.slice(0, 200));
        assert.strictEqual(await countable(), false, 'deleted');
    });

    await check('the receipt lookup answers from one moment: a Share change committed between its post and share reads is not mixed in', async () => {
        const post = await mkDraft('Lookup two');
        await publish(post.id);
        const eventId = (await receipt(post.id)).event_id;
        const net = t.network.serviceToken('network', ['blog.ai_activity.verify']);
        const countable = async () => {
            const r = await t.get(`/internal/ai-activity/receipts/${encodeURIComponent(eventId)}`, { as: net });
            assert.strictEqual(r.status, 200, r.text.slice(0, 200));
            return r.json().countable;
        };
        // Before: the post reads public but its share row is Specific people, so it is not countable.
        await db.prepare("UPDATE shares SET audience = 'people' WHERE service = 'blog' AND kind = 'post' AND resource_id = ?").run(post.id);
        assert.strictEqual(await countable(), false, 'before: shared with specific people');
        // After: one commit opens the share to Everyone and takes the post down, so it is not countable either. It lands
        // right after the lookup has read the post row, before it reads the share row. A lookup without one snapshot
        // reads the post from before and the share from after, and answers true. On PostgreSQL the commit lands at
        // once on its own connection. On PGlite's single connection a write from outside an open transaction queues
        // behind it, so it is awaited here only when the lookup holds no transaction.
        const realPrepare = db.prepare;
        let landed = null;
        db.prepare = (text) => {
            if (!landed && /SELECT audience FROM shares/.test(text)) {
                landed = db.detached(() => db.tx(async (tx) => {
                    await tx.exec("UPDATE shares SET audience = 'public' WHERE service = 'blog' AND kind = 'post' AND resource_id = $1", [post.id]);
                    await tx.exec("UPDATE blog_posts SET state = 'draft' WHERE id = $1", [post.id]);
                }));
                if (!db.inTransaction()) {
                    return { get: async (...a) => { await landed; return await realPrepare(text).get(...a); } };
                }
            }
            return realPrepare(text);
        };
        let answer;
        try { answer = await countable(); } finally { db.prepare = realPrepare; }
        assert.ok(landed, 'the share change ran between the reads');
        await landed;
        assert.strictEqual(answer, false, 'neither moment was countable, so the lookup must not say countable');
        assert.strictEqual((await shareRow(post.id)).audience, 'public', 'the share change did commit');
        assert.strictEqual(await countable(), false, 'after: taken down');
    });

    await t.close();
    aiSrv.close();
    console.log('ai-activity (blog): off by default (BLOG_AI_ACTIVITY), one producer when on; manual/scheduled/pipeline/editor/Share counts commit with the change; refused receipts retry; Network-only receipt lookup');
    done();
})().catch((e) => { console.error(e); process.exit(1); });
