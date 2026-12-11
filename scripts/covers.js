#!/usr/bin/env node
'use strict';
/**
 * Covers for the writer's recent posts (12-11, server/covers.js): OpenVibe.AI's art for each post's subject with its
 * first screenshot framed on it, attached as its cover. A post that has a cover keeps it.
 *
 *   node scripts/covers.js --backfill 7       # the writer's last 7 posts without a cover
 *   node scripts/covers.js --post pst_…       # one post (a cover even if it has one: a new one goes first)
 *   node scripts/covers.js --backfill 7 --dry-run
 *
 * Runs with the service's environment (DATABASE_URL, OV_OAUTH_CLIENT_SECRET, OV_AI_INTERNAL_URL, OV_MEDIA_INTERNAL_URL).
 */
const { createApp } = require('../server/app');

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : null; };

(async () => {
    const { ctx } = await createApp();
    const covers = ctx.covers;
    if (!covers || !covers.enabled) { console.log('covers are not configured (OV_AI_INTERNAL_URL, OV_OAUTH_CLIENT_SECRET, OV_MEDIA_INTERNAL_URL)'); process.exit(1); }
    const db = ctx.store.db;
    let ids;
    if (opt('post')) ids = [opt('post')];
    else {
        const n = Math.max(1, Math.min(60, Number(opt('backfill')) || 7));
        const rows = await db.prepare(`SELECT d.post_id FROM blog_patch_note_drafts d
            WHERE NOT EXISTS (SELECT 1 FROM blog_post_attachments a WHERE a.entity_id = d.post_id AND a.role = 'cover')
            ORDER BY d.created_at DESC LIMIT ?`).all(n);
        ids = rows.map((r) => r.post_id);
    }
    let made = 0;
    for (const id of ids) {
        const post = await ctx.posts.get(id);
        if (!post || post.state === 'deleted') { console.log(`${id}: no such post`); continue; }
        const rev = await db.prepare('SELECT fields FROM blog_post_revisions WHERE entity_id = ? ORDER BY number DESC LIMIT 1').get(post.id);
        const fields = rev && typeof rev.fields === 'string' ? JSON.parse(rev.fields) : (rev && rev.fields) || {};
        const shot = await db.prepare("SELECT media_id FROM blog_post_attachments WHERE entity_id = ? AND role = 'inline' ORDER BY position, created_at LIMIT 1").get(post.id);
        if (args.includes('--dry-run')) { console.log(`${id}: would draw "${fields.title || ''}"${shot ? ' with its screenshot' : ''}`); continue; }
        try {
            const viewer = { kind: 'service', service: 'svc:patch-notes', origin: 'ai', subject: post.author_subject || null };
            const r = await covers.make(viewer, post, { title: fields.title, dek: fields.summary, site: fields.site || null, shot: shot ? { mediaId: shot.media_id } : null });
            console.log(`${id}: ${r.mediaId || r.skipped}${r.composed ? ' (with its screenshot)' : ''}`);
            if (r.mediaId) made++;
        } catch (err) { console.log(`${id}: not made: ${err.message}`); }
    }
    console.log(`${made} of ${ids.length} covers made`);
    process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
