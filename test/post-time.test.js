'use strict';

const assert = require('node:assert/strict');
const vm = require('node:vm');
const { boot, check, done, makeClock } = require('./helpers/boot');

const asMs = Date.parse;
const first = '2026-12-17T10:00:00.000Z';
const next = '2026-12-18T12:00:00.000Z';
const firstDev = '2026-12-18T23:59:50.000Z';
const nextDev = '2026-12-19T00:00:20.000Z';
const second = 1000;

function exactStamp(page, iso, quiet = false) {
    const target = `<time class="ov-ts${quiet ? ' ov-ts-quiet' : ''}" datetime="${iso}"`;
    assert.ok(page.text.includes(target), target);
}

function scriptPath(html) {
    const match = /<script src="(\/js\/post-time\.js\?v=[a-f0-9]{10})" defer><\/script>/.exec(html);
    assert.ok(match, 'exactly one content-hashed post-time script');
    assert.equal((html.match(/\/js\/post-time\.js\?v=/g) || []).length, 1);
    return match[1];
}

function runScript(source, html) {
    let now;
    let stamps = [];
    let interval = null;
    const on = {};
    const zone = 'America/Los_Angeles';
    const dayParts = new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: 'numeric', day: 'numeric' });
    class LocalClock extends Date {
        static now() { return now; }
        part(kind) { return Number(dayParts.formatToParts(this).find(x => x.type === kind).value); }
        getFullYear() { return this.part('year'); }
        getMonth() { return this.part('month') - 1; }
        getDate() { return this.part('day'); }
    }
    const intl = { DateTimeFormat: function (_, opts) { return new Intl.DateTimeFormat('en-US', { ...opts, timeZone: zone }); } };
    const doc = {
        querySelectorAll: () => stamps,
        addEventListener(name, fn) { assert.equal(on[name], undefined); on[name] = fn; },
        createElement() {
            return { classList: { contains(k) { return k === 'ov-ts-ago'; } }, remove() { this.previous.nextElementSibling = null; } };
        },
    };
    function open(page) {
        stamps = [...page.matchAll(/<time class="ov-ts( ov-ts-quiet)?" datetime="([^"]+)"/g)].map(([, quiet, iso]) => ({
            dataset: {}, nextElementSibling: null, getAttribute: () => iso, setAttribute() {},
            classList: { contains: k => k === 'ov-ts-quiet' && !!quiet },
            after(chip) { chip.previous = this; this.nextElementSibling = chip; },
        }));
    }
    open(html);
    assert.equal(stamps.length, 2);
    now = asMs('2026-12-19T07:59:59Z'); // Dec 18 at 23:59:59 locally.
    const context = vm.createContext({ window: {}, document: doc, Date: LocalClock, Intl: intl,
        setInterval(fn, ms) { assert.equal(interval, null); assert.equal(ms, 60000); interval = fn; },
    });
    vm.runInContext(source, context);
    vm.runInContext(source, context); // same script on only one interval/event subscription.
    assert.match(stamps[0].title, /Thursday, December 17, 2026 at 2:00 AM/);
    assert.equal(stamps[0].nextElementSibling.textContent, 'Yesterday'); // 46h, but adjacent local dates.
    assert.equal(stamps[1].nextElementSibling, null, 'updated timestamp is quiet');
    now = asMs('2026-12-19T08:00:00Z'); interval();
    assert.equal(stamps[0].nextElementSibling.textContent, '2 days ago', 'crossing midnight counts a calendar day');
    now = asMs('2026-12-24T08:00:00Z'); interval();
    assert.equal(stamps[0].nextElementSibling, null, 'the chip disappears on local day 7, even before 168h');
    now = asMs('2026-12-19T08:00:00Z');
    open(html.replaceAll(first, '2026-12-19T07:59:00.000Z'));
    on['ov:boost:load']();
    assert.equal(stamps[0].nextElementSibling.textContent, 'Yesterday', 'fresh stamps after a same-release Boost swap');
}

(async () => {
    const t = await boot({ clock: makeClock(asMs(first)) });
    const writer = t.network.addUser('writer', { display_name: 'The Writer' });
    const book = await t.get('/api/v1/blogs', { as: writer, json: { handle: 'writer', title: 'Writer' } });
    assert.equal(book.status, 201, book.text);

    async function create(title, layout) {
        const r = await t.get('/api/v1/blogs/writer/posts', { as: writer, json: { title, body: 'Original.', ...(layout ? { layout } : {}) } });
        assert.equal(r.status, 201, r.text);
        return r.json().post;
    }
    async function publish(post) {
        const r = await t.get(`/api/v1/posts/${post.id}/publish`, { as: writer, json: {} });
        assert.equal(r.status, 200, r.text);
        return r.json().post;
    }
    async function edit(post, body) {
        const r = await t.get(`/api/v1/posts/${post.id}`, { as: writer, method: 'PATCH', json: { expectedRevision: post.revision, body } });
        assert.equal(r.status, 200, r.text);
    }
    async function page(post) {
        const r = await t.get(`/@writer/${post.slug}`);
        assert.equal(r.status, 200);
        return r;
    }

    await check('article: a draft stays invisible until published, then the later public day is recorded', async () => {
        const post = await publish(await create('An article'));
        const original = await page(post);
        exactStamp(original, first);
        assert.match(original.text, /Thursday, December 17, 2026 at 10:00 AM UTC/);
        assert.match(original.text, /class="ov-ts-ic"/);
        assert.match(original.text, /<span class="ov-ts-w">December 17, 2026 at 10:00 AM UTC<\/span><\/time>/);
        assert.doesNotMatch(original.text, /Updated <time/);

        t.clock.advance(60 * second);
        await edit(post, 'New revision.');
        const whileDraft = await page(post);
        assert.doesNotMatch(whileDraft.text, /New revision|Updated <time/);
        t.clock.set(asMs(next));
        const updatedPost = await publish(post);
        const updated = await page(post);
        assert.equal(updatedPost.first_published_at, first);
        assert.equal(updatedPost.published_at, next);
        assert.match(updated.text, /New revision/);
        assert.match(updated.text, /The Writer/);
        exactStamp(updated, first);
        exactStamp(updated, next, true);

        t.clock.advance(86400 * second);
        assert.equal((await publish(post)).published_at, next, 'publishing the already-public revision is a no-op');
        exactStamp(await page(post), next, true);
        const unpublish = await t.get(`/api/v1/posts/${post.id}/unpublish`, { as: writer, json: {} });
        assert.equal(unpublish.status, 200, unpublish.text);
        assert.equal((await t.get(`/@writer/${post.slug}`)).status, 404, 'unpublished article does not expose its body or stamps');
        const restored = await publish(post);
        assert.equal(restored.published_revision, updatedPost.published_revision, 'restore is the same revision');
        assert.notEqual(restored.published_at, next, 'restore is a new public publication');
        exactStamp(await page(post), restored.published_at, true);

        const jspath = scriptPath(updated.text);
        const csspath = /<link rel="stylesheet" href="(\/css\/post-time\.css\?v=[a-f0-9]{10})">/.exec(updated.text)[1];
        assert.match(updated.headers.get('content-security-policy'), /script-src[^;]*'self'/);
        const [js, css, home] = await Promise.all([t.get(jspath), t.get(csspath), t.get('/')]);
        assert.equal(js.status, 200);
        assert.match(js.headers.get('content-type'), /javascript/);
        assert.equal(css.status, 200);
        assert.match(css.text, /\.ov-ts-ago/);
        assert.doesNotMatch(home.text, /post-time\.(?:css|js)/);
        runScript(js.text, updated.text);
    });

    await check('devblog: no repeated hero date; a sub-minute publish across midnight is Updated', async () => {
        t.clock.set(asMs(firstDev));
        const post = await publish(await create('Devblog', 'devblog'));
        const before = await page(post);
        assert.match(before.text, /class="post post-devblog"/);
        assert.match(before.text, /class="ovdb-hero-meta"><time class="ov-ts"/);
        assert.doesNotMatch(before.text, /class="ovdb-date"|Updated <time/);
        assert.equal((before.text.match(/<time class="ov-ts"/g) || []).length, 1);
        t.clock.advance(5 * second);
        await edit(post, 'An edit on the same day.');
        await publish(post);
        assert.doesNotMatch((await page(post)).text, /Updated <time/);
        t.clock.advance(10 * second);
        const head = (await t.get(`/api/v1/posts/${post.id}`, { as: writer })).json().post;
        await edit(head, 'New day.');
        t.clock.set(asMs(nextDev));
        await publish(post);
        const actual = await page(post);
        exactStamp(actual, firstDev);
        exactStamp(actual, nextDev, true);
        assert.equal((actual.text.match(/<time class="ov-ts"/g) || []).length, 1);
        assert.doesNotMatch(actual.text, /class="ovdb-date"/);
        scriptPath(actual.text);
    });

    await t.close();
    done();
})().catch((err) => { console.error(err); process.exit(1); });
