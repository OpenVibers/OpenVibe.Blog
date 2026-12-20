'use strict';
/**
 * The crawler behind the security suite counts the requests it made, and the test that uses it says that every
 * path was asked as every person and that every request got an answer that could be read. This file proves
 * the second half on its own: a request that never reached the app (a transport failure) is not coverage, so a
 * broken socket cannot pass the security suite as if the app had answered.
 *
 * The matrix is the app's own routes plus the hand-written inventory (the routes the walk cannot see), so the
 * count cannot repeat the omission. It proves three more things about the write half: every write request
 * carries the app's own Origin - as every person, with a broken body and with a well-formed one - and the
 * same-site marker a browser sends (without it a first-party guard answers 403 before the route's own
 * authorization is reached), and the outcome of every request is told apart (read, refused, timeout, unreadable).
 *
 *   node test/security-crawl-count.test.js
 */
const assert = require('assert');
const { check, done } = require('./helpers/boot');
const { crawlWrites, HIDDEN, BROKEN } = require('./security-crawl');

/** The app's own origin: the write half sends it, or the crawl refuses to run. */
const ORIGIN = 'https://openvibe.blog';
/** A body the parser refuses, and one the route itself has to answer. */
const WELL_FORMED = JSON.stringify({ title: 'x', body: 'x', visibility: 'public' });

/** A booted app with one route that has a parameter: the crawler needs its router stack. */
const APP = {
    _router: {
        stack: [
            { route: { path: '/thing/:id', methods: { get: true, post: true } } },
        ],
    },
};

/** The matrix: the app's own write route and the hand-written inventory, as two people, with one body. */
const MATRIX = (1 + ((HIDDEN && HIDDEN.write) || []).length) * 2;

(async () => {
    await check('a write request that never reached the app is not coverage', async () => {
        const asked = [];
        const t = {
            get: async (path) => { asked.push(path); throw new Error('the socket died before the answer'); },
        };
        const r = await crawlWrites(t, APP, () => ['x'], { anonymous: null, dev: 'D' }, { SENTINEL: 'sentinel-not-a-secret' }, { origin: ORIGIN });
        assert.ok(HIDDEN && HIDDEN.write, 'the crawler carries the hand-written inventory of the routes the walk cannot see');
        assert.equal(r.expected, MATRIX, 'the write route and path of the app and the inventory, as two people');
        assert.equal(r.asked, MATRIX, 'every request was asked');
        assert.equal(r.answered, 0, 'none of them got an answer');
        assert.equal(r.missed.length, MATRIX, 'every one of them is listed as missed');
        assert.equal(r.outcomes.refused, MATRIX, 'and every one of them is counted as refused');
    });

    await check('a write request that got an answer is coverage', async () => {
        const t = {
            get: async () => ({ status: 200, text: 'ok', headers: {}, how: 'read' }),
        };
        const r = await crawlWrites(t, APP, () => ['x'], { anonymous: null, dev: 'D' }, { SENTINEL: 'sentinel-not-a-secret' }, { origin: ORIGIN });
        assert.equal(r.answered, r.expected, 'every request got an answer');
        assert.deepStrictEqual(r.missed, [], 'none of them is missed');
        assert.deepStrictEqual(r.outcomes, { read: r.asked, refused: 0, timeout: 0, unreadable: 0 }, 'every answer could be read');
    });

    await check('the four outcomes are told apart', async () => {
        const ask = async (how) => {
            const t = { get: async () => { throw Object.assign(new Error('the request ended'), how ? { how } : {}); } };
            return await crawlWrites(t, APP, () => ['x'], { anonymous: null }, {}, { origin: ORIGIN });
        };
        const refused = await ask('refused');
        assert.ok(refused.outcomes, 'the crawl counts how every request ended');
        assert.equal(refused.outcomes.refused, refused.asked, 'a refused write is counted as refused');
        const timeout = await ask('timeout');
        assert.equal(timeout.outcomes.timeout, timeout.asked, 'a write that ran out of time is counted as a timeout');
        assert.equal(timeout.outcomes.refused, 0, 'and not as a refusal');
        const unreadable = await ask('unreadable');
        assert.equal(unreadable.outcomes.unreadable, unreadable.asked, 'an answer nobody could read is counted as unreadable');
        assert.equal(unreadable.answered, 0, 'and it is not coverage');
    });

    await check('every write request carries the app origin and the browser\'s same-site marker, as every person and with both bodies', async () => {
        const sent = [];
        const t = {
            get: async (path, o = {}) => {
                sent.push({ who: o.as ? 'author' : 'anonymous', body: o.body, origin: (o.headers || {}).origin, marker: (o.headers || {})['sec-fetch-site'] });
                return { status: 200, text: 'ok', headers: {}, how: 'read' };
            },
        };
        for (const body of [BROKEN, WELL_FORMED]) {
            await crawlWrites(t, APP, () => ['x'], { anonymous: null, author: { subject: 'usr_crawl' } }, { SENTINEL: 'sentinel-not-a-secret' },
                { bodies: [{ body, contentType: 'application/json' }], origin: ORIGIN });
        }
        assert.equal(sent.length, 2 * MATRIX, 'the write route and path of the app and the inventory, as two people, with two bodies');
        for (const who of ['anonymous', 'author']) {
            for (const body of [BROKEN, WELL_FORMED]) {
                const one = sent.find((s) => s.who === who && s.body === body);
                assert.ok(one, `the request as ${who} with ${body === BROKEN ? 'a broken' : 'a well-formed'} body was made`);
                assert.equal(one.origin, ORIGIN, 'and it carries the app origin');
                // The same-site marker is what the first-party guard asks for: without it the guard
                // answers 403 `share.csrf` and the route's own authorization is never reached.
                assert.equal(one.marker, 'same-origin', 'and it carries the same-site marker a browser sends');
            }
        }
    });

    await check('a string identity is asked as the bearer it is', async () => {
        const sent = [];
        const t = { get: async (path, o = {}) => { sent.push(o); return { status: 200, text: 'ok', headers: {}, how: 'read' }; } };
        await crawlWrites(t, APP, () => ['x'], { app: 'a-service-token' }, {}, { origin: ORIGIN });
        assert.ok(sent.length, 'the write was asked');
        for (const o of sent) {
            assert.equal(o.bearer, 'a-service-token', 'the token is the bearer the request carries');
            assert.strictEqual(o.as, undefined, 'and it is never asked as a person signed in with a cookie');
        }
    });

    await check('a write crawl without the app origin does not run at all', async () => {
        let thrown = null;
        try {
            await crawlWrites({ get: async () => ({ status: 200, text: '', headers: {} }) }, APP, () => ['x'],
                { anonymous: null }, { SENTINEL: 'sentinel-not-a-secret' }, {});
        } catch (e) { thrown = e; }
        assert.ok(thrown, 'the crawl refused to run without the origin');
        assert.ok(/origin/i.test(String(thrown.message)), 'and it says why');
    });

    await check('the write routes the walker cannot see are in the matrix', async () => {
        const asked = [];
        const t = {
            get: async (path, o = {}) => { asked.push(`${o.method} ${path}`); return { status: 200, text: 'ok', headers: {}, how: 'read' }; },
        };
        const r = await crawlWrites(t, APP, () => ['x'], { anonymous: null }, { SENTINEL: 'sentinel-not-a-secret' }, { origin: ORIGIN });
        assert.equal(r.expected, MATRIX / 2, "the walker's own route and the hand-written inventory, as one person");
        // The write routes the walk cannot see, written out here: the count is the walk plus these.
        const INVENTORY = [
            'PUT /api/v1/post/x/share',
            'POST /api/v1/post/x/share/requests',
            'POST /api/v1/post/x/share/requests/x/dismiss',
            'POST /api/v1/post/x/share/transfer',
            'POST /api/v1/post/x/share/transfer/accept',
            'POST /api/v1/post/x/share/transfer/decline',
            'POST /api/v1/post/x/share/transfer/cancel',
        ];
        for (const p of INVENTORY) assert.ok(asked.includes(p), 'the route the walker cannot see was asked: ' + p);
    });

    done();
})().catch((e) => { console.error(e); process.exit(1); });
