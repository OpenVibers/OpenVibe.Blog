'use strict';
/**
 * "Use my public posts for AI training" (OpenVibe.Network) on Blog: a post, its Markdown twin and .json, an author page
 * and the feeds say noai, noimageai when one person of the post said no (by network.ai_training.changed or by Network's
 * answer), llms-full leaves the post out, and Network not answering says no. The page stays public and indexed. The API's
 * answers that hand out a post's words (a post, a blog's list, the devblogs, the JSON feed) say the same.
 */
const assert = require('assert');
const { signDeliveryHeaders } = require('openvibe-sdk/events');
const { boot, check, done } = require('./helpers/boot');

const SECRET = `whsec_${'aitraining'.repeat(4)}`;
const LONG = Array.from({ length: 120 }, (_, i) => `word${i}`).join(' ');

const robotsMeta = (html) => (String(html).match(/<meta name="robots" content="([^"]*)">/) || [])[1] || '';
const saysNo = (r) => /noai/.test(String(r.headers.get('x-robots-tag') || '')) && /noimageai/.test(String(r.headers.get('x-robots-tag') || ''));

(async () => {
    const t = await boot({ env: { BLOG_EVENTS_SECRET: SECRET } });
    const carol = t.network.addUser('carol', { display_name: 'Carol Writer' });
    const dave = t.network.addUser('dave', { display_name: 'Dave Editor' });
    const erin = t.network.addUser('erin', { display_name: 'Erin Quiet' });
    const frank = t.network.addUser('frank', { display_name: 'Frank Late' });
    const deliver = async (id, payload) => {
        const body = JSON.stringify({ event: { event_id: id, event_type: 'network.ai_training.changed', source: 'network', version: 1, timestamp: new Date().toISOString(), payload }, seq: 1 });
        const res = await fetch(`${t.base}/internal/events`, { method: 'POST', body, headers: { 'Content-Type': 'application/json', ...signDeliveryHeaders(body, SECRET) } });
        return { status: res.status, json: await res.json().catch(() => null) };
    };
    const publish = async (user, handle, title, body = `${title}. ${LONG}`) => {
        const r = await t.get(`/api/v1/blogs/${handle}/posts`, { as: user, json: { title, body } });
        assert.strictEqual(r.status, 201, r.text);
        const p = r.json().post;
        assert.strictEqual((await t.get(`/api/v1/posts/${p.id}/publish`, { as: user, json: {} })).status, 200);
        return p;
    };

    try {
        for (const u of [carol, erin, frank]) assert.strictEqual((await t.get('/api/v1/blogs', { as: u, json: {} })).status, 201);
        assert.strictEqual((await t.get(`/api/v1/blogs/carol/members/${dave.subject}`, { method: 'PUT', as: carol, json: { role: 'editor' } })).status, 200);
        const carolAlone = await publish(carol, 'carol', 'Carol alone');
        const erinSpeaks = await publish(erin, 'erin', 'Erin speaks');
        // A post by two people: carol wrote it, dave's edit is a revision of his (meta.authorship.authors).
        const r = await t.get('/api/v1/blogs/carol/posts', { as: carol, json: { title: 'Two hands', body: `Two hands. ${LONG}` } });
        const two = r.json().post;
        const edit = await t.get(`/api/v1/posts/${two.id}`, { as: dave, method: 'PATCH', json: { expected_revision: r.json().revision, body: `Two hands, edited by Dave. ${LONG}` } });
        assert.strictEqual(edit.status, 200, edit.text);
        assert.strictEqual((await t.get(`/api/v1/posts/${two.id}/publish`, { as: carol, json: {} })).status, 200);
        // A post with a section credited to erin.
        await publish(carol, 'carol', 'With a guest', `With a guest. ${LONG}\n\n:::section{id="guest" by="${erin.subject}"}\n## Erin's part\nWords by Erin.\n:::`);

        await check('everyone on: nothing changes (no noai header or meta, the twin says ai-train=yes, llms-full lists them)', async () => {
            const page = await t.get('/@carol/carol-alone');
            assert.strictEqual(page.status, 200);
            assert.strictEqual(page.headers.get('x-robots-tag'), null);
            assert.doesNotMatch(robotsMeta(page.text), /noai/);
            assert.match(robotsMeta(page.text), /^index/);
            const twin = await t.get('/@carol/carol-alone.md');
            assert.strictEqual(twin.status, 200);
            assert.match(twin.headers.get('content-signal') || '', /ai-train=yes/);
            assert.match(twin.text, /signal: search=yes, ai-input=yes, ai-train=yes/);
            assert.doesNotMatch(String((await t.get('/@carol/feed.xml')).headers.get('x-robots-tag') || ''), /noai/);
            assert.doesNotMatch(String((await t.get('/authors/erin')).headers.get('x-robots-tag') || ''), /noai/);
            const full = (await t.get('/llms-full.txt')).text;
            for (const slug of ['carol-alone', 'erin-speaks', 'two-hands', 'with-a-guest']) assert.ok(full.includes(`/${slug}`), slug);
        });

        await check('erin turns it off (the event): her post, twin, .json, author pages and feeds say no, and stay public and indexed', async () => {
            // Network still answers "on" at revision 0: the event (revision 1) is what Blog goes by.
            const ev = await deliver('evt_ai_1', { subject_id: erin.subject, revision: 1, use_for_training: false });
            assert.strictEqual(ev.status, 200, JSON.stringify(ev.json));
            assert.strictEqual(ev.json.outcome, 'applied');
            const page = await t.get('/@erin/erin-speaks');
            assert.strictEqual(page.status, 200);
            assert.ok(saysNo(page), `X-Robots-Tag: ${page.headers.get('x-robots-tag')}`);
            assert.match(robotsMeta(page.text), /^index\b.*noai, noimageai/);
            assert.match(page.headers.get('cache-control'), /^public, max-age=60/);
            const twin = await t.get('/@erin/erin-speaks.md');
            assert.strictEqual(twin.status, 200);
            assert.match(twin.headers.get('content-signal') || '', /ai-train=no/);
            assert.match(twin.text, /signal: search=yes, ai-input=yes, ai-train=no/);
            assert.ok(saysNo(twin), 'the twin keeps the header');
            const asked = await t.get('/@erin/erin-speaks', { headers: { accept: 'text/markdown' } });
            assert.match(asked.headers.get('content-signal') || '', /ai-train=no/, 'the twin by Accept says no too');
            assert.ok(saysNo(await t.get('/@erin/erin-speaks.json')), '.json');
            for (const path of ['/@erin/authors/erin', '/authors/erin', '/@erin', '/@erin/feed.xml', '/@erin/atom.xml', '/@erin/feed.json']) {
                const res = await t.get(path);
                assert.strictEqual(res.status, 200, path);
                assert.ok(saysNo(res), `${path}: ${res.headers.get('x-robots-tag')}`);
            }
            assert.match(robotsMeta((await t.get('/authors/erin')).text), /noai, noimageai/);
            // The post credited to erin in one section says no; carol's own post does not.
            assert.ok(saysNo(await t.get('/@carol/with-a-guest')), 'a section byline is one of the post\'s people');
            assert.strictEqual((await t.get('/@carol/carol-alone')).headers.get('x-robots-tag'), null);
            const full = (await t.get('/llms-full.txt')).text;
            assert.doesNotMatch(full, /erin-speaks/);
            assert.doesNotMatch(full, /with-a-guest/);
            assert.match(full, /carol-alone/);
            assert.match((await t.get('/sitemaps/posts.xml')).text, /erin-speaks/, 'still offered to search');
        });

        await check('the same event twice, and a late "on" at the same revision, change nothing', async () => {
            assert.strictEqual((await deliver('evt_ai_1', { subject_id: erin.subject, revision: 1, use_for_training: false })).json.outcome, 'stale');
            assert.strictEqual((await deliver('evt_ai_0', { subject_id: erin.subject, revision: 1, use_for_training: true })).json.outcome, 'stale');
            assert.ok(saysNo(await t.get('/@erin/erin-speaks')));
        });

        await check('a post by two people says no when one of them did (Network\'s answer, asked afresh for llms-full)', async () => {
            assert.strictEqual((await t.get('/@carol/two-hands')).headers.get('x-robots-tag'), null, 'both on');
            t.network.aiTraining.set(dave.subject, false);
            assert.doesNotMatch((await t.get('/llms-full.txt')).text, /two-hands/);
            const page = await t.get('/@carol/two-hands');
            assert.ok(saysNo(page));
            assert.match(robotsMeta(page.text), /noai, noimageai/);
            assert.ok(saysNo(await t.get('/@carol/feed.xml')), 'carol\'s feed carries the post');
            assert.strictEqual((await t.get('/@carol/carol-alone')).headers.get('x-robots-tag'), null, 'carol alone is still yes');
        });

        await check('a member blog\'s own front and feeds say no when its owner did, with no post on it or only another person\'s', async () => {
            const gina = t.network.addUser('gina', { display_name: 'Gina Owner' });
            const hal = t.network.addUser('hal', { display_name: 'Hal Open' });
            assert.strictEqual((await t.get('/api/v1/blogs', { as: gina, json: { description: 'Gina writes about her garden.' } })).status, 201);
            assert.strictEqual((await t.get('/api/v1/blogs', { as: hal, json: { description: 'Hal writes about his bike.' } })).status, 201);
            t.network.aiTraining.set(gina.subject, false);
            // Nothing published yet: the page is the blog's title and description, gina's words.
            for (const path of ['/@gina', '/@gina/feed.xml', '/@gina/atom.xml', '/@gina/feed.json', '/api/v1/blogs/gina/feed']) {
                const res = await t.get(path);
                assert.strictEqual(res.status, 200, path);
                assert.ok(saysNo(res), `${path}: ${res.headers.get('x-robots-tag')}`);
            }
            assert.match(robotsMeta((await t.get('/@gina')).text), /noai, noimageai/);
            const twin = await t.get('/@gina.md');
            assert.strictEqual(twin.status, 200);
            assert.match(twin.headers.get('content-signal') || '', /ai-train=no/);
            // An editor who said yes publishes on gina's blog: the post is his, the front is still gina's.
            assert.strictEqual((await t.get(`/api/v1/blogs/gina/members/${hal.subject}`, { method: 'PUT', as: gina, json: { role: 'editor' } })).status, 200);
            await publish(hal, 'gina', 'Hal on Gina\'s blog');
            assert.strictEqual((await t.get('/@gina/hal-on-ginas-blog')).headers.get('x-robots-tag'), null, 'the post is hal\'s');
            assert.ok(saysNo(await t.get('/@gina')), 'the front');
            assert.ok(saysNo(await t.get('/@gina/feed.xml')), 'the feed');
            // A blog whose owner said yes, empty or not, keeps the default.
            for (const path of ['/@hal', '/@hal/feed.xml']) assert.doesNotMatch(String((await t.get(path)).headers.get('x-robots-tag') || ''), /noai/, path);
            assert.match((await t.get('/@hal.md')).headers.get('content-signal') || '', /ai-train=yes/);
        });

        await check('the API says the same: a post, a blog\'s list and the devblogs say no for a person who did, and still answer', async () => {
            const robots = (r) => String(r.headers.get('x-robots-tag') || '');
            // A reader of erin's post (no sign-in): the post, its blocks, and the noindex every API answer carries.
            const one = await t.get(`/api/v1/posts/${erinSpeaks.id}`);
            assert.strictEqual(one.status, 200, one.text);
            assert.strictEqual(one.json().post.title, 'Erin speaks');
            assert.ok(saysNo(one), robots(one));
            assert.match(robots(one), /noindex/, 'the noindex stays');
            assert.ok(saysNo(await t.get(`/api/v1/posts/${erinSpeaks.id}?format=blocks`)), 'the blocks');
            // Erin herself still reads all of it, with the same answer.
            const own = await t.get(`/api/v1/posts/${erinSpeaks.id}`, { as: erin });
            assert.strictEqual(own.status, 200, own.text);
            assert.ok(own.json().post.body.startsWith('Erin speaks.'));
            assert.ok(saysNo(own), robots(own));
            // Carol, who said yes, keeps the default.
            const yes = await t.get(`/api/v1/posts/${carolAlone.id}`);
            assert.strictEqual(yes.status, 200);
            assert.strictEqual(robots(yes), 'noindex');
            // A blog's list: erin's says no (and her drafts list too); hal's post on gina's blog is his, so that list does not.
            const list = await t.get('/api/v1/blogs/erin/posts');
            assert.strictEqual(list.status, 200);
            assert.ok(list.json().posts.some((p) => p.id === erinSpeaks.id));
            assert.ok(saysNo(list), robots(list));
            const drafts = await t.get('/api/v1/blogs/erin/posts?all=1', { as: erin });
            assert.strictEqual(drafts.status, 200, drafts.text);
            assert.ok(saysNo(drafts), robots(drafts));
            assert.strictEqual(robots(await t.get('/api/v1/blogs/gina/posts')), 'noindex');
            // The devblogs: an update the lead wrote says no once the lead did.
            const made = await t.get('/api/v1/blogs/openvibe/posts', { as: t.official, json: { title: 'Blog this week', body: `Blog this week. ${LONG}`, categories: 'Devblog' } });
            assert.strictEqual(made.status, 201, made.text);
            assert.strictEqual((await t.get(`/api/v1/posts/${made.json().post.id}/publish`, { as: t.official, json: {} })).status, 200);
            const open = await t.get('/api/v1/devblogs');
            assert.ok(open.json().posts.some((p) => p.id === made.json().post.id), open.text);
            assert.strictEqual(robots(open), 'noindex');
            assert.strictEqual((await deliver('evt_ai_lead_1', { subject_id: t.official.subject, revision: 1, use_for_training: false })).json.outcome, 'applied');
            const closed = await t.get('/api/v1/devblogs');
            assert.strictEqual(closed.status, 200);
            assert.ok(saysNo(closed), robots(closed));
            assert.strictEqual((await deliver('evt_ai_lead_2', { subject_id: t.official.subject, revision: 2, use_for_training: true })).json.outcome, 'applied');
            assert.strictEqual(robots(await t.get('/api/v1/devblogs')), 'noindex', 'on again');
            // A site with no devblog of its own gets the newest update that carries its changes: that post's people answer.
            const real = t.ctx.changelog.newestDevblog;
            const leadOf = (postId) => { t.ctx.changelog.newestDevblog = async () => ({ service: 'chat', post_id: postId, title: 'An update', teaser: null, date: null, url: 'https://openvibe.blog/x', hero_image_url: null }); };
            try {
                leadOf(erinSpeaks.id);
                const lead = await t.get('/api/v1/devblogs?service=chat');
                assert.strictEqual(lead.json().posts[0].title, 'An update', lead.text);
                assert.ok(saysNo(lead), robots(lead));
                leadOf(carolAlone.id);
                assert.strictEqual(robots(await t.get('/api/v1/devblogs?service=chat')), 'noindex');
                leadOf('pst_00000000000000000000000000');
                assert.ok(saysNo(await t.get('/api/v1/devblogs?service=chat')), 'a lead whose post is not found is a doubt');
            } finally {
                t.ctx.changelog.newestDevblog = real;
            }
        });

        await check('the lists say it per entry: train: false on a post whose person said no, the others as before, none left out', async () => {
            const robots = (r) => String(r.headers.get('x-robots-tag') || '');
            const db = t.ctx.store.db;
            // The single post: erin's says train: false, carol's has no such field.
            const one = (await t.get(`/api/v1/posts/${erinSpeaks.id}`)).json().post;
            assert.strictEqual(one.train, false);
            assert.ok(!('train' in (await t.get(`/api/v1/posts/${carolAlone.id}`)).json().post), 'a yes looks as before');
            assert.strictEqual((await t.get(`/api/v1/posts/${erinSpeaks.id}`, { as: erin })).json().post.train, false, 'her own read too');
            // A blog's list: carol's own post as before, the one dave (who said no) edited says train: false; both listed.
            const list = await t.get('/api/v1/blogs/carol/posts');
            const bySlug = new Map(list.json().posts.map((p) => [p.slug, p]));
            assert.ok(!('train' in bySlug.get('carol-alone')), JSON.stringify(bySlug.get('carol-alone')));
            assert.strictEqual(bySlug.get('two-hands').train, false);
            assert.strictEqual(bySlug.get('with-a-guest').train, false, 'erin wrote a section');
            assert.ok(saysNo(list), robots(list));
            const drafts = (await t.get('/api/v1/blogs/erin/posts?all=1', { as: erin })).json().posts;
            assert.strictEqual(drafts.find((p) => p.id === erinSpeaks.id).train, false, 'the drafts list');

            // The changelog's posts: erin's and carol's patch notes both listed, erin's says no.
            for (const [k, p] of [[1, erinSpeaks], [2, carolAlone]]) {
                await db.query(`INSERT INTO changelog_posts (post_id, blog_id, entries, reason, created_at) SELECT id, blog_id, 1, 'batch', $2 FROM blog_posts WHERE id = $1`, [p.id, k]);
            }
            const lead = t.official;
            const made = await t.get('/api/v1/blogs/openvibe/posts', { as: lead, json: { title: 'Live this week', body: `Live this week. ${LONG}` } });
            assert.strictEqual((await t.get(`/api/v1/posts/${made.json().post.id}/publish`, { as: lead, json: {} })).status, 200);
            const liveWeek = made.json().post;
            await db.query(`INSERT INTO changelog_entries (service, repo, sha, subject, committed_at, deployed_at, release, post_id)
                VALUES ('live', 'OpenVibers/OpenVibe.Live', $1, 'Fix the chat', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z', 'r1', $2)`, ['a'.repeat(40), liveWeek.id]);
            const changelog = await t.get('/api/v1/changelog');
            assert.strictEqual(changelog.status, 200, changelog.text);
            const cl = new Map(changelog.json().posts.map((p) => [p.id, p]));
            assert.strictEqual(cl.get(erinSpeaks.id).train, false, changelog.text);
            assert.deepStrictEqual(Object.keys(cl.get(carolAlone.id)).sort(), ['entries', 'id', 'published_at', 'title', 'url'], 'a yes looks as before');
            assert.ok(saysNo(changelog), robots(changelog));
            assert.ok(changelog.json().entries.every((e) => !('train' in e)), 'the entries are commits');

            // The devblog leads: as before while the lead says yes, train: false once they say no, and back again.
            const before = await t.get('/api/v1/changelog/devblog?service=live');
            assert.strictEqual(before.json().devblog.post_id, liveWeek.id, before.text);
            assert.ok(!('train' in before.json().devblog));
            assert.doesNotMatch(robots(before), /noai/);
            assert.strictEqual((await deliver('evt_ai_lead_3', { subject_id: lead.subject, revision: 3, use_for_training: false })).json.outcome, 'applied');
            const after = await t.get('/api/v1/changelog/devblog?service=live');
            assert.strictEqual(after.json().devblog.title, 'Live this week');
            assert.strictEqual(after.json().devblog.train, false);
            assert.ok(saysNo(after), robots(after));
            const all = await t.get('/api/v1/changelog/devblog');
            const row = all.json().devblogs.find((d) => d.post_id === liveWeek.id);
            assert.strictEqual(row && row.train, false, all.text);
            assert.ok(saysNo(all), robots(all));
            const devblogs = (await t.get('/api/v1/devblogs')).json().posts;
            assert.ok(devblogs.length && devblogs.every((p) => p.train === false), JSON.stringify(devblogs));
            assert.strictEqual((await deliver('evt_ai_lead_4', { subject_id: lead.subject, revision: 4, use_for_training: true })).json.outcome, 'applied');
            const again = await t.get('/api/v1/changelog/devblog?service=live');
            assert.ok(!('train' in again.json().devblog));
            assert.doesNotMatch(robots(again), /noai/);

            // The one feed: erin's post is in it and the answer says no; carol's newest alone does not.
            const feed = await t.get('/api/v1/feed/public');
            assert.strictEqual(feed.status, 200, feed.text);
            assert.ok(feed.json().items.some((i) => i.id === erinSpeaks.id), 'nothing left out');
            assert.ok(saysNo(feed), robots(feed));
            const carolNew = await publish(carol, 'carol', 'Carol again');
            // The test clock can give two posts the same time: carol's is made the newest one.
            await db.query('UPDATE blog_posts SET published_at = (SELECT MAX(published_at) FROM blog_posts) + 1000 WHERE id = $1', [carolNew.id]);
            const newest = await t.get('/api/v1/feed/public?limit=1');
            assert.deepStrictEqual(newest.json().items.map((i) => i.id), [carolNew.id]);
            assert.doesNotMatch(robots(newest), /noai/);

            // The JSON feeds: the item whose person said no carries _openvibe.train false, carol's own items as before.
            for (const path of ['/@carol/feed.json', '/api/v1/blogs/carol/feed']) {
                const res = await t.get(path);
                assert.strictEqual(res.status, 200, path);
                const items = res.json().items;
                const of = (slug) => items.find((i) => String(i.url).endsWith(`/${slug}`));
                assert.deepStrictEqual(of('two-hands')._openvibe, { train: false }, `${path}: ${res.text}`);
                assert.strictEqual(of('carol-alone')._openvibe, undefined, path);
                assert.strictEqual(of('carol-again')._openvibe, undefined, path);
                assert.ok(saysNo(res), `${path}: ${robots(res)}`);
            }
        });

        await check('Network not answering says no for a person Blog knows nothing about', async () => {
            await publish(frank, 'frank', 'Frank arrives');
            t.network.aiTraining.down = true;
            const before = t.network.aiTraining.calls;
            const page = await t.get('/@frank/frank-arrives');
            assert.ok(t.network.aiTraining.calls > before, 'Network was asked');
            assert.strictEqual(page.status, 200);
            assert.ok(saysNo(page));
            assert.match(robotsMeta(page.text), /^index\b.*noai, noimageai/);
            assert.doesNotMatch((await t.get('/llms-full.txt')).text, /frank-arrives/);
            t.network.aiTraining.down = false;
        });

        await check('a lookup that failed here is a no, never "nobody to ask"', async () => {
            const { createPostTraining } = require('../server/domain/ai-training');
            const everyoneOn = { filter: async (s) => s, onEvent: () => 'applied' };
            const broken = createPostTraining({ store: { db: { many: async () => { throw new Error('db down'); } } }, config: t.ctx.config, log: { warn() {} }, reader: everyoneOn });
            const post = { id: 'pst_x', author_subject: carol.subject };
            assert.strictEqual((await broken.allowedPosts([post])).get('pst_x'), false);
            assert.strictEqual(await broken.pageTrain([post]), false);
            assert.strictEqual(await broken.pageTrain([], { blog: { id: 'blg_x', kind: 'member', owner_subject: carol.subject } }), false, 'a blog whose owners cannot be read');
            assert.strictEqual(await broken.pageTrain([], { blog: { id: 'blg_o', kind: 'official', owner_subject: null } }), true, 'the official blog has no owner to ask');
            const failing = createPostTraining({ store: t.ctx.store, config: t.ctx.config, log: { warn() {} }, reader: { filter: async () => { throw new Error('boom'); } } });
            assert.strictEqual(await failing.pageTrain([], { extra: [carol.subject] }), false, 'an author page whose person cannot be read');
            assert.strictEqual(await failing.pageTrain([]), true, 'a page that names nobody keeps the default');
        });
    } finally {
        await t.close();
    }
    done();
})();
