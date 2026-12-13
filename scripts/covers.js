#!/usr/bin/env node
'use strict';
/**
 * Add missing covers to published public posts on the official blog, or replace a selected post's cover.
 *
 *   node scripts/covers.js --backfill 20 --drawn
 *   node scripts/covers.js --post pst_… --drawn
 *   node scripts/covers.js --backfill 20 --dry-run
 *   node scripts/covers.js --remake-days 30      # replace the covers of the last 30 days' posts (covers v2, 12-13)
 *
 * Use the Blog service environment. --drawn uses local artwork without requesting AI.
 */
const { createApp } = require('../server/app');
const { closeWithin } = require('../server/one-off');

const args = process.argv.slice(2);
const opt = (name) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : null;
};

(async () => {
    const { ctx } = await createApp({ startSharingWorker: false });
    const { covers, store, posts } = ctx;
    try {
        if (!covers.enabled) throw new Error('covers are not configured');
        const postId = opt('post');
        if (args.includes('--post') && !/^pst_[0-9A-HJKMNP-TV-Z]{26}$/.test(postId || '')) {
            throw new Error('--post requires a post id');
        }
        const n = Math.max(1, Math.min(60, parseInt(opt('backfill'), 10) || 7));
        const official = `SELECT p.id FROM blog_posts p JOIN blogs b ON b.id = p.blog_id
            WHERE b.kind = 'official' AND p.state = 'published' AND p.visibility = 'public'`;
        const days = parseInt(opt('remake-days'), 10);
        const remake = Number.isFinite(days) && days > 0;
        const rows = postId ? await store.db.prepare(`${official} AND p.id = ?`).all(postId)
            : remake ? await store.db.prepare(`${official} AND p.published_at >= ? ORDER BY p.published_at DESC, p.id DESC LIMIT 200`).all(Date.now() - Math.min(days, 90) * 864e5)   // published_at is epoch ms (12-13: an ISO string was refused)
            : await store.db.prepare(`${official}
                AND NOT EXISTS (SELECT 1 FROM blog_post_attachments a
                    WHERE a.entity_id = p.id AND a.role = 'cover' AND a.state <> 'broken')
                ORDER BY p.published_at DESC, p.id DESC LIMIT ?`).all(n);
        if (postId && !rows.length) throw new Error(`${postId}: no published public official post`);

        let made = 0;
        let failed = 0;
        for (const { id } of rows) {
            try {
                const post = await posts.get(id);
                if (!post || post.state !== 'published' || post.visibility !== 'public') continue;
                const rev = await store.revisions.get(id, post.published_revision);
                if (!rev) throw new Error('published revision missing');
                const { title, summary, site } = rev.fields || {};
                const shot = await store.db.prepare(`SELECT media_id FROM blog_post_attachments
                    WHERE entity_id = ? AND role = 'inline' AND state <> 'broken'
                    AND (revision IS NULL OR revision = ?)
                    ORDER BY position, id LIMIT 1`).get(id, post.published_revision);
                if (args.includes('--dry-run')) {
                    console.log(`${id}: would draw "${title || ''}"${shot ? ' with its screenshot' : ''}`);
                    continue;
                }
                const viewer = { kind: 'service', service: 'svc:patch-notes', origin: 'ai', subject: post.author_subject || null };
                const r = await covers.make(viewer, post, {
                    title, dek: summary, site, shot: shot ? { mediaId: shot.media_id } : null,
                    drawnOnly: args.includes('--drawn'), ifMissing: !postId && !remake,
                });
                if (r.mediaId) made++;
                else console.log(`${id}: ${r.skipped}`);
            } catch (err) {
                console.error(`${id}: not made: ${err.message}`);
                failed++;
            }
        }
        console.log(`${made} of ${rows.length} covers made, ${failed} failed`);
        if (failed) process.exitCode = 1;
    } finally {
        // 12-13: out within 15 seconds whatever the close does (scripts/patch-notes.js sat idle for 90 minutes twice).
        setTimeout(() => process.exit(process.exitCode || 0), 15000);
        await closeWithin(() => store.close());
    }
})().catch((err) => { console.error(err.message); process.exitCode = 1; }).finally(() => {
    // The one-off app's timers and HTTP keep-alive connections can keep Node running.
    process.exit(process.exitCode || 0);
});
