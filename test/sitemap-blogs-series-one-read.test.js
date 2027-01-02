'use strict';
// The sitemap already has the IDs of its public series. Load their display rows in one read,
// retaining first-seen order, newest date, and the omission of a missing series row.
const assert = require('node:assert/strict');
const { createDb } = require('openvibe-sdk/db');
const { createBlogs } = require('../server/domain/blogs');
const { createReading } = require('../server/domain/reading');
const { createDiscoveryRoutes } = require('../server/http/discovery');

const now = Date.parse('2026-12-29T12:00:00Z');
const blog = { id: 'blg_sample', handle: 'sample', kind: 'member', status: 'active' };
const day = n => Date.parse(`2026-12-${n}T12:00:00Z`);
const post = (id, series_id, date) => ({ id, series_id, blog_id: blog.id, published_revision: 1, date });
const seriesRows = [{ id: 'ser_b', slug: 'birds' }, { id: 'ser_a', slug: 'astronomy' }];
const posts = [post('p8', 'ser_a', 28), post('p7', 'ser_b', 27), post('p6', 'ser_a', 26), post('p5', 'ser_missing', 25), post('p4', null, 24)];
let rows = posts;
const reads = [];
// The actual SDK/PGlite binder executes the series reads against these invented metadata rows.
const seriesDb = createDb({ pglite: true, service: 'blog-sitemap-series-test' });
const db = { prepare(sql) {
    return {
        async get(id) {
            if (sql === 'SELECT * FROM blogs WHERE id = ?') return id === blog.id ? blog : null;
            if (sql === 'SELECT * FROM blog_series WHERE id = ?') {
                reads.push(['one', id]); return seriesDb.prepare(sql).get(id);
            }
            throw Error('Unexpected single read in the synthetic sitemap fixture');
        },
        async all(ids) {
            if (sql.includes('FROM blog_posts p JOIN blogs b')) return rows;
            if (sql.includes('FROM blog_desk_posts')) return [];
            if (sql === 'SELECT * FROM blog_series WHERE id = ANY(?)') {
                reads.push(['many', [...ids]]);
                // The database need not return rows in the requested order.
                return (await seriesDb.prepare(sql).all(ids)).sort((a, b) => b.id.localeCompare(a.id));
            }
            throw Error('Unexpected batch read in the synthetic sitemap fixture');
        }
    };
}};
const store = { db, now: () => now,
    revisions: { getMany: async refs => refs.map(r => ({ createdAt: day(rows.find(p => p.id === r.entityId).date) })) },
    reviews: { latestMany: async refs => refs.map(() => null) },
    taxonomy: { termsForMany: async ids => ids.map(() => []) },
};
const config = { baseUrl: 'https://blog.example' };
const blogs = createBlogs({ store, config });
const publication = { blogPath: b => `/@${b.handle}`, decide: async () => ({ indexable: true }) };
const reading = createReading({ store, blogs, publication });
const router = createDiscoveryRoutes({ config, store, blogs, publication, reading });
const handle = router.stack.find(layer => layer.route?.path === '/sitemaps/blogs.xml').route.stack[0].handle;
async function sitemap() {
    let body, type;
    const res = { type(v) { type = v; return this; }, set() { return this; }, send(v) { body = v; } };
    await handle({}, res);
    assert.equal(type, 'application/xml');
    return [...body.matchAll(/<url>\s*<loc>([^<]+)<\/loc>\s*<lastmod>([^<]+)<\/lastmod>/g)].map(m => [m[1], m[2].slice(0, 10)]);
}
(async () => {
    await seriesDb.exec('CREATE TABLE blog_series (id text PRIMARY KEY, slug text NOT NULL)');
    for (const s of seriesRows) await seriesDb.prepare('INSERT INTO blog_series (id, slug) VALUES (?, ?)').run(s.id, s.slug);
    const expected = [['https://blog.example/@sample', '2026-12-28'],
        ['https://blog.example/@sample/series/astronomy', '2026-12-28'],
        ['https://blog.example/@sample/series/birds', '2026-12-27']];
    assert.deepEqual(await sitemap(), expected, 'same pages and latest dates, requested order, missing row omitted');
    assert.deepEqual(reads, [['many', ['ser_a', 'ser_b', 'ser_missing']]], 'one read of the distinct series IDs');
    reads.length = 0; rows = [posts[2], posts[0]];
    assert.deepEqual(await sitemap(), expected.slice(0, 2), 'repeated series keeps the newest date');
    assert.deepEqual(reads, [['many', ['ser_a']]], 'one distinct series still uses the batch');
    reads.length = 0; rows = [posts[4]];
    assert.deepEqual(await sitemap(), [['https://blog.example/@sample', '2026-12-24']]);
    assert.deepEqual(reads, [], 'no series means no series query');
    console.log('sitemap-blogs-series-one-read: mixed, repeated/single, and empty series inputs retain their pages and use 1/1/0 reads');
})().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => seriesDb.close());
