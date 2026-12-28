'use strict';
/**
 * /sitemaps/blogs.xml reads the public posts once and asks for their terms in batches, not once per post
 * (audit 12-24): the blog, series and term passes share one read, and the terms of every indexable post arrive
 * in one query. The file still lists each blog, series, tag and category page that has an indexable post, and
 * nothing of a post that is not public. A batch whose answer fills the row limit is asked again in halves,
 * so no post's terms are cut off.
 *
 *   node test/sitemap-blogs-one-read.test.js
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

const LONG = Array.from({ length: 100 }, (_, i) => `w${i}`).join(' ');

(async () => {
    const t = await boot();
    try {
        const carol = t.network.addUser('carol');
        await t.get('/api/v1/blogs', { as: carol, json: {} });
        const publish = async (json) => {
            const p = (await t.get('/api/v1/blogs/carol/posts', { as: carol, json: { body: `${json.title} ${LONG}`, visibility: 'public', ...json } })).json().post;
            await t.get(`/api/v1/posts/${p.id}/publish`, { as: carol, json: {} });
            return p;
        };
        await publish({ title: 'Comets', tags: 'Comets, night sky', categories: 'Science > Space', series: 'Sky notes' });
        await publish({ title: 'Moths', tags: 'Moths', categories: 'Nature' });
        await publish({ title: 'Owls', tags: 'Owls, night sky', categories: 'Nature', series: 'Sky notes' });
        const hidden = (await t.get('/api/v1/blogs/carol/posts', { as: carol, json: { title: 'Secret', body: `Secret ${LONG}`, tags: 'Hidden tag', categories: 'Hidden category', visibility: 'private' } })).json().post;
        await t.get(`/api/v1/posts/${hidden.id}/publish`, { as: carol, json: {} });

        const { store } = t.ctx;
        const calls = { getMany: 0, termsFor: 0, termsForMany: [] };
        const realGetMany = store.revisions.getMany;
        const realTermsFor = store.taxonomy.termsFor;
        const realTermsForMany = store.taxonomy.termsForMany;
        store.revisions.getMany = (...a) => { calls.getMany++; return realGetMany(...a); };
        store.taxonomy.termsFor = (...a) => { calls.termsFor++; return realTermsFor(...a); };
        store.taxonomy.termsForMany = (ids, ...rest) => { calls.termsForMany.push(ids.length); return realTermsForMany(ids, ...rest); };
        const reset = () => { calls.getMany = 0; calls.termsFor = 0; calls.termsForMany = []; };

        const expectPages = (text) => {
            for (const path of ['/@carol', '/@carol/series/sky-notes', '/tags/comets', '/tags/night-sky', '/tags/moths', '/tags/owls',
                '/@carol/categories/space', '/@carol/categories/nature']) {
                assert.ok(text.includes(`<loc>https://openvibe.blog${path}</loc>`), `lists ${path}`);
            }
            assert.ok(!/hidden-tag|hidden-category|cut-off/.test(text), 'nothing of a private post, nothing made up');
        };

        await check('one read of the public posts and one terms query for the whole file', async () => {
            reset();
            const r = await t.get('/sitemaps/blogs.xml');
            assert.strictEqual(r.status, 200, r.text.slice(0, 200));
            assert.strictEqual(calls.getMany, 1, `public posts read ${calls.getMany} times`);
            assert.strictEqual(calls.termsFor, 0, `terms asked post by post ${calls.termsFor} times`);
            assert.deepStrictEqual(calls.termsForMany, [3], 'the three indexable posts in one query');
            expectPages(r.text);
        });

        await check('a terms answer that fills the row limit is asked again in halves, no terms lost', async () => {
            // A full answer for a batch of several posts: the last rows could have been cut off.
            store.taxonomy.termsForMany = async (ids, vocabulary, opts) => {
                calls.termsForMany.push(ids.length);
                if (ids.length === 1) return realTermsForMany(ids, vocabulary, opts);
                const filler = Array.from({ length: opts.limit }, () => ({ id: 0, vocabulary: 'tag', slug: 'cut-off', name: 'cut off' }));
                return ids.map((_, i) => (i === 0 ? filler : []));
            };
            reset();
            const r = await t.get('/sitemaps/blogs.xml');
            assert.strictEqual(r.status, 200, r.text.slice(0, 200));
            assert.ok(calls.termsForMany.filter((n) => n === 1).length === 3, `asked again down to each post: ${calls.termsForMany}`);
            expectPages(r.text);
            store.taxonomy.termsForMany = realTermsForMany;
        });
    } finally {
        await t.close();
        done();
    }
})().catch((e) => { console.error(e); process.exit(1); });
