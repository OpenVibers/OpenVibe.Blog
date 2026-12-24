#!/usr/bin/env node
'use strict';
/**
 * File the next Patch notes draft from the commits since the last one. A DRAFT: it is never published here.
 *
 *   node scripts/patch-notes.js                           # file the pending changes as a draft
 *   node scripts/patch-notes.js --dry-run                 # preview prose without saving a post
 *   node scripts/patch-notes.js --publish-waiting 30       # auto-publish finished days with approved prose
 *   node scripts/patch-notes.js --template-archive         # list the affected public URLs, 50 scanned per page
 *   node scripts/patch-notes.js --template-archive --after pst_…  # continue from the returned cursor
 *   node scripts/patch-notes.js --rewrite-archive --after pst_… # prepare the next batch of archive revisions
 *   node scripts/patch-notes.js --rewrite pst_…            # prepare an archive revision for review
 *   node scripts/patch-notes.js --rewrite pst_… --prose BASE64 # the same, from prose written elsewhere: JSON { title, dek, body_markdown, tags, runId }
 *   node scripts/patch-notes.js --publish-rewrite pst_… --revision 2  # after approval of that revision in /write
 *
 * Runs with the service's environment (DATABASE_URL, OV_OAUTH_CLIENT_SECRET, OV_AI_INTERNAL_URL) and its outbox.
 */
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : null; };

(async () => {
    if (args.some((arg) => arg === '--rewrite-recent' || arg.startsWith('--rewrite-recent='))) {
        console.error('--rewrite-recent is retired. Use --template-archive to list candidates, then --rewrite <post-id> to prepare a revision.');
        process.exitCode = 1;
        return;
    }
    if (args.includes('--no-ai') && ['--rewrite-archive', '--publish-waiting'].some((flag) => args.includes(flag))) {
        console.error('--no-ai cannot be combined with --rewrite-archive or --publish-waiting');
        process.exitCode = 1;
        return;
    }
    const { createApp } = require('../server/app');
    const { ctx } = await createApp();
    try {
        const reason = opt('reason') || 'manual';
        if (args.includes('--template-archive')) {
            console.log(JSON.stringify(await ctx.patchNotes.templateArchive({ after: opt('after') || '' }), null, 2));
            return;
        }
        if (args.includes('--rewrite-archive')) {
            const page = await ctx.patchNotes.templateArchive({ after: opt('after') || '', limit: 10 });
            const results = [];
            for (const item of page.posts) {
                try { results.push(await ctx.patchNotes.rewrite(item.post)); }
                catch (err) { results.push({ post: item.post, url: item.url, rewritten: false, reason: err.code || 'rewrite_failed' }); }
            }
            console.log(JSON.stringify({ results, next: page.next }, null, 2));
            return;
        }
        if (args.includes('--rewrite')) {
            const id = opt('rewrite');
            if (!id) throw new Error('--rewrite requires a post ID');
            const given = opt('prose') ? JSON.parse(Buffer.from(opt('prose'), 'base64').toString('utf8')) : null;
            if (given && !(given.title && given.dek && given.body_markdown && given.runId)) throw new Error('--prose needs title, dek, body_markdown and runId');
            console.log(JSON.stringify(await ctx.patchNotes.rewrite(id, { useAi: !args.includes('--no-ai'), given }), null, 2));
            return;
        }
        if (args.includes('--publish-rewrite')) {
            const id = opt('publish-rewrite');
            const revision = Number(opt('revision'));
            if (!id || !Number.isSafeInteger(revision) || revision < 1) throw new Error('--publish-rewrite requires a post ID and revision number');
            if (!await ctx.patchNotes.publishRewrite(id, revision)) throw new Error('No matching approved rewrite of a live template post');
            console.log(`Published ${id} revision ${revision} at its original URL.`);
            return;
        }
        if (args.includes('--publish-waiting')) {
            const days = Math.max(1, Math.min(60, Number(opt('publish-waiting')) || 30));
            const out = await ctx.patchNotes.autoPublish({ days, force: true });
            for (const r of out) console.log(`${r.day} ${r.post} ${r.published ? 'published' : `waits: ${(r.blocking || [r.error]).join(', ')}`}`);
            console.log(`${out.filter((r) => r.published).length} of ${out.length} published`);
            return;
        }
        if (args.includes('--dry-run')) {
            const blog = await ctx.blogs.byHandle(ctx.config.changelog.blogHandle);
            if (!blog) { console.log('blog unavailable'); return; }
            let entries = await ctx.changelog.pendingEntries();
            entries = await ctx.changelog.enrich(entries);
            const plan = await ctx.patchNotes.plan({ entries, blog, useAi: !args.includes('--no-ai') });
            if (!plan) { console.log('nothing pending'); return; }
            if (!plan.doc) { console.log(`draft waiting: ${plan.reason}`); return; }
            console.log(`title: ${plan.doc.title}\ndek: ${plan.doc.dek}\ntags: ${plan.doc.tags.join(', ')}\n\n${plan.doc.body}`);
            const b = plan.checks.blocking;
            console.log(`\n---\n${b.length} blocking, ${plan.checks.warnings.length} warnings${plan.usedAi ? ' (AI prose)' : ''}${b.length ? `: ${[...new Set(b.map((x) => x.code))].join(', ')}` : ''}`);
            return;
        }
        const out = await ctx.patchNotes.draftPending({ reason, useAi: !args.includes('--no-ai') });
        if (!out.created) { console.log(`no draft: ${out.reason}`); return; }
        const b = out.checks.blocking;
        console.log(`draft: ${out.post.id} (${out.post.state}) ${out.url}`);
        console.log(`${b.length} blocking, ${out.checks.warnings.length} warnings${out.usedAi ? ' (AI prose)' : ''}${b.length ? `: ${[...new Set(b.map((x) => x.code))].join(', ')}` : ''}`);
        for (const s of out.stories || []) console.log(`story: ${s.title} (${s.kind}, ${s.sites.length} sites, ${s.entries.length} commits)`);
        for (const c of (out.checks.checklist || [])) console.log(`${c.ok ? 'OK' : 'NO'} ${c.label}${c.detail ? ` — ${c.detail}` : ''}`);
        console.log('left as a draft: a person reviews it in /write, then approves the revision and publishes.');
    } catch (err) {
        console.error(`[patch-notes] ${err.message}`);
        process.exitCode = 1;
    } finally {
        // 12-13: and whatever happens next, out within 15 seconds. Twice a finished rewrite printed its answer
        // and then sat idle for 90 minutes (the close below and process.exit never ran to the end); a plain timer does.
        setTimeout(() => process.exit(process.exitCode || 0), 15000);
        // The pool's end waits for every borrowed connection; one never given back held the process for an hour on
        // 11-29 (the rewrite had finished; the sharing loops kept logging against the closed pool). Five seconds,
        // then out.
        await require('../server/one-off').closeWithin(() => ctx.store.close(), 5000);
    }
    // A one-off process: the AI/HTTP keep-alive sockets and the outbox's timers would hold it open.
    process.exit(process.exitCode || 0);
})();
