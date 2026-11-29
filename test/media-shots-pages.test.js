'use strict';
/**
 * The shot index is read over Media's pages (11-29): a round of Host's shots is 126 (63 sites' homes on a phone and a
 * desktop) and the newest 100 left most sites with no shot and none with an older one to compare. listShots follows
 * next_cursor up to its limit, 200 a page at most; a page that fails after the first keeps what was read.
 */
const assert = require('assert');
const { createMedia } = require('../server/clients/media');

const config = { oauth: { clientId: 'blog', clientSecret: 'x' }, networkInternalUrl: 'http://network.test', media: { internalUrl: 'http://media.test' } };
const shot = (i) => ({ id: `med_${String(i).padStart(26, '0')}`, metadata: { service: `s${i % 63}`, path: '/' } });

function fakeMedia({ total, failAt = -1 }) {
    const asked = [];
    const fetchImpl = async (url) => {
        const u = new URL(url);
        if (u.pathname === '/oauth/token') return { ok: true, status: 200, json: async () => ({ access_token: 't', token_type: 'Bearer', expires_in: 3600 }) };
        asked.push(u.searchParams.get('limit') + '@' + (u.searchParams.get('cursor') || '0'));
        if (asked.length - 1 === failAt) return { ok: false, status: 503, json: async () => ({}) };
        const from = Number(u.searchParams.get('cursor') || 0), n = Number(u.searchParams.get('limit'));
        assert.ok(n >= 1 && n <= 200, `a page is 200 at most (asked ${n})`);
        const objects = [];
        for (let i = from; i < Math.min(total, from + n); i++) objects.push(shot(i));
        return { ok: true, status: 200, json: async () => ({ objects, next_cursor: from + n < total ? String(from + n) : null }) };
    };
    return { media: createMedia({ config, fetchImpl }), asked };
}

(async () => {
    {
        const { media, asked } = fakeMedia({ total: 650 });
        const list = await media.listShots();
        assert.strictEqual(list.length, 650, 'every shot there is, under the limit');
        assert.deepStrictEqual(asked, ['200@0', '200@200', '200@400', '200@600']);
        assert.strictEqual(new Set(list.map((s) => s.metadata.service)).size, 63, 'every site has shots');
    }
    {
        const { media, asked } = fakeMedia({ total: 5000 });
        const list = await media.listShots({ limit: 450 });
        assert.strictEqual(list.length, 450, 'stops at the limit');
        assert.deepStrictEqual(asked, ['200@0', '200@200', '50@400'], 'the last page asks only for what is left');
    }
    {
        const { media } = fakeMedia({ total: 900, failAt: 2 });
        assert.strictEqual((await media.listShots()).length, 400, 'a later page failing keeps the pages read');
    }
    {
        const { media } = fakeMedia({ total: 900, failAt: 0 });
        await assert.rejects(() => media.listShots(), /Media answered 503/, 'the first page failing is an error');
    }
    console.log('media shots pages: follows the cursor, 200 a page, stops at the limit, keeps what it read');
})().catch((err) => { console.error(err); process.exit(1); });
