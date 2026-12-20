'use strict';
/**
 * The crawler behind the security suite counts the requests it made, and the test that uses it says that every
 * path was asked as every person and that every request got an answer that could be read. This file proves
 * the second half on its own: a request that never reached the app (a transport failure) is not coverage, so a
 * broken socket cannot pass the security suite as if the app had answered.
 *
 * It proves three more things about the write half: every write request carries the app's own Origin - as every
 * person, with a broken body and with a well-formed one - and the same-site marker a browser sends (without it a
 * first-party guard answers 403 before the route's own authorization is reached), and the routes the walker cannot
 * see (the share API) are in the matrix too, because the walker's own list is never the whole list.
 *
 *   node test/security-crawl-count.test.js
 */
const assert = require('assert');
const { check, done } = require('./helpers/boot');
const { crawlWrites, BROKEN } = require('./security-crawl');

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

(async () => {
    await check('a write request that never reached the app is not coverage', async () => {
        const asked = [];
        const t = {
            get: async (path) => { asked.push(path); throw new Error('the socket died before the answer'); },
        };
        const r = await crawlWrites(t, APP, () => ['x'], { anonymous: null, dev: 'D' }, { SENTINEL: 'sentinel-not-a-secret' }, { origin: ORIGIN });
        assert.equal(r.expected, 2, 'the write route and path of the app, as two people');
        assert.equal(r.asked, 2, 'both requests were asked');
        assert.equal(r.answered, 0, 'neither one got an answer');
        assert.equal(r.missed.length, 2, 'both are listed as missed');
    });

    await check('a write request that got an answer is coverage', async () => {
        const t = {
            get: async () => ({ status: 200, text: 'ok', headers: {} }),
        };
        const r = await crawlWrites(t, APP, () => ['x'], { anonymous: null, dev: 'D' }, { SENTINEL: 'sentinel-not-a-secret' }, { origin: ORIGIN });
        assert.equal(r.answered, r.expected, 'every request got an answer');
        assert.deepStrictEqual(r.missed, [], 'none of them is missed');
    });

    await check('every write request carries the app origin and the browser\'s same-site marker, as every person and with both bodies', async () => {
        const sent = [];
        const t = {
            get: async (path, o = {}) => {
                sent.push({ who: o.as ? 'author' : 'anonymous', body: o.body, origin: (o.headers || {}).origin, marker: (o.headers || {})['sec-fetch-site'] });
                return { status: 200, text: 'ok', headers: {} };
            },
        };
        for (const body of [BROKEN, WELL_FORMED]) {
            await crawlWrites(t, APP, () => ['x'], { anonymous: null, author: 'A' }, { SENTINEL: 'sentinel-not-a-secret' },
                { body, origin: ORIGIN });
        }
        assert.equal(sent.length, 4, 'the write route and path, as two people, with two bodies');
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
            get: async (path, o = {}) => { asked.push(`${o.method} ${path}`); return { status: 200, text: 'ok', headers: {} }; },
        };
        const r = await crawlWrites(t, APP, () => ['x'], { anonymous: null }, { SENTINEL: 'sentinel-not-a-secret' },
            { origin: ORIGIN, extra: [{ method: 'put', path: '/api/v1/post/pst_1/share' }] });
        assert.equal(r.expected, 2, "the walker's own route and the extra one, as one person");
        assert.ok(asked.includes('PUT /api/v1/post/pst_1/share'), 'the route the walker cannot see was asked');
    });

    done();
})().catch((e) => { console.error(e); process.exit(1); });
