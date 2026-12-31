#!/usr/bin/env node
'use strict';
// Snapshot preview by default. Draft writes require an explicit local, non-production database.
const fs = require('node:fs');
const { plan, list, prepare } = require('../server/domain/title-revisions');
const access = require('../server/domain/access');

async function writeDrafts(ctx, handle) {
    const blog = await ctx.blogs.byHandle(handle);
    if (!blog || blog.kind !== 'official' || blog.status !== 'active') throw new Error('An active official blog is required');
    // Like the existing back-catalogue script, use the stored owner, not an identity supplied on the command line.
    const owner = await ctx.store.db.prepare("SELECT subject FROM blog_memberships WHERE blog_id = ? AND role = 'owner' ORDER BY created_at LIMIT 1").get(blog.id);
    if (!owner || !owner.subject) throw new Error('No configured owner for this blog');
    const viewer = { kind: 'user', subject: owner.subject };
    if (await access.effectiveRole(ctx.store, viewer, blog) !== 'owner') throw new Error('Owner membership required');
    const rows = await list(ctx, blog);
    return prepare(ctx, viewer, blog, rows.filter(row => !row.waiting && row.proposed).map(row => ({ id: row.id, revision: row.revision, title: row.proposed })));
}

async function main(args = process.argv.slice(2)) {
    if (args.length === 1 && !args[0].startsWith('--')) {
        const rows = JSON.parse(fs.readFileSync(args[0], 'utf8'));
        console.log(JSON.stringify(plan(rows), null, 2));
        return;
    }
    if (args.length !== 3 || args[0] !== '--write' || args[1] !== '--blog') throw new Error('Usage: node scripts/retitle-automatic-posts.js public-snapshot.json | --write --blog openvibe');
    // No service endpoints or live PostgreSQL connection. Supply an existing isolated development copy.
    if (process.env.NODE_ENV !== 'development' || process.env.DATABASE_URL || process.env.DATABASE_DIRECT_URL || !process.env.BLOG_PGLITE_DIR || !fs.statSync(process.env.BLOG_PGLITE_DIR).isDirectory()) throw new Error('Draft writes require an existing isolated development BLOG_PGLITE_DIR; production and remote databases are not supported');
    const config = require('../server/config').load({ NODE_ENV: 'development', BLOG_PGLITE_DIR: process.env.BLOG_PGLITE_DIR, BLOG_WORKER: 'off', BLOG_DESKS: 'off', CHANGELOG: 'off', BLOG_COVERS: '0' });
    const { createBlogs } = require('../server/domain/blogs');
    const { createPublication } = require('../server/domain/publication');
    const { createPosts } = require('../server/domain/posts');
    const { createServiceOutbox } = require('openvibe-sdk/events');
    const store = await require('../server/db').openStore(config);
    try {
        const blogs = createBlogs({ store, config });
        const outbox = createServiceOutbox({ db: store.db, source: 'blog', now: store.now });
        const publication = createPublication({ store, config, outbox, indexnow: null });
        const posts = createPosts({ store, blogs, publication, access, outbox });
        const result = await writeDrafts({ store, blogs, posts, publication }, args[2]);
        console.log(`${result.saved} draft titles saved. ${result.skipped} skipped. Nothing approved or published.`);
    } finally { await store.close(); }
}
if (require.main === module) main().catch(err => { console.error('Title revision script failed:', err.message); process.exitCode = 1; });
module.exports = { plan, writeDrafts };
