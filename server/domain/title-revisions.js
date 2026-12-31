'use strict';
const { isDeepStrictEqual } = require('node:util');
const { headline, sentenceCase, titleIssue } = require('../patch-notes/text');
const LIMIT = 40;
const MESSAGE = 'Title-only archive revision';
const automatic = rev => Boolean(rev && (/^svc:patch-notes(?: |$)/.test(String(rev.author || '')) ||
    (rev.meta?.authorship?.mode === 'ai' && /^Devblog draft, /.test(String(rev.message || '')))));
const clean = value => String(value || '').replace(/\s+/g, ' ').trim();
const valid = value => Boolean(value && !titleIssue(value));
function suggestedTitle(rev) {
    const old = clean(rev?.fields?.title);
    const candidates = [clean(rev?.fields?.summary).split(/[.!?]\s/)[0]];
    // Prefer words already in the article, never invent a claim.
    const visit = item => {
        if (!item || typeof item !== 'object') return;
        if (item.type === 'text') candidates.push(...String(item.value || '').split('\n').filter(line => /^#{1,3} /.test(line)).map(line => line.replace(/^#+ /, '')));
        for (const child of item.children || []) visit(child);
    };
    if (typeof rev?.content === 'string') {
        try { visit(JSON.parse(rev.content)); } catch { candidates.push(...rev.content.split('\n').filter(line => /^#{1,3} /.test(line)).map(line => line.replace(/^#+ /, ''))); }
    } else visit(rev?.content);
    for (const candidate of candidates) {
        const title = sentenceCase(headline(candidate));
        if (title && title !== old && valid(title)) return title;
    }
    return null;
}
function titleOnly(live, head) {
    if (!live || !head || head.message !== MESSAGE || Number(head.parentNumber) !== Number(live.number) || head.fields?.title === live.fields?.title) return false;
    const withoutTitle = ({ title, ...fields }) => fields;
    return isDeepStrictEqual(live.content, head.content) && isDeepStrictEqual(withoutTitle(live.fields || {}), withoutTitle(head.fields || {}));
}
function rowOf(post, live, head = live, reviewed = false) {
    if (!post || post.state !== 'published' || post.visibility !== 'public' || !automatic(live)) return null;
    const ready = Number(head?.number) === Number(live.number);
    return { id: post.id, slug: post.slug, at: Number(post.published_at), revision: live.number,
        title: live.fields.title, proposed: ready ? suggestedTitle(live) : titleOnly(live, head) ? head.fields.title : null,
        draft: !ready && titleOnly(live, head) && !reviewed ? head.number : null,
        waiting: !ready, reviewed: Boolean(reviewed) };
}
function plan(snapshots) {
    return snapshots.map(({ post, live, head, reviewed }) => rowOf(post, live, head || live, reviewed)).filter(Boolean)
        .sort((a, b) => b.at - a.at || String(b.id).localeCompare(String(a.id))).slice(0, LIMIT);
}
async function list({ posts, publication, store }, blog) {
    const out = [];
    for (let offset = 0; out.length < LIMIT;) {
        const page = await posts.listPublished({ blogId: blog.id, limit: 100, offset });
        for (const post of page.posts) {
            const live = await posts.revision(post, post.published_revision);
            if (!automatic(live)) continue;
            const head = await posts.head(post);
            const reviewed = head && titleOnly(live, head) && Boolean((await publication.reviewsOf(post, head)).person);
            const row = rowOf(post, live, head, reviewed);
            if (row) {
                if (!row.waiting && (await store.revisions.drafts(post.id, { limit: 1 })).length) row.waiting = true;
                out.push(row);
            }
            if (out.length === LIMIT) break;
        }
        offset += page.posts.length;
        if (!page.posts.length || offset >= Number(page.total)) break;
    }
    return out;
}
// These helpers are called only from the existing owner editor. Each write goes through its unchanged revision service.
async function prepare(ctx, viewer, blog, choices) {
    let saved = 0, skipped = 0;
    const current = new Map((await list(ctx, blog)).map(row => [row.id, row]));
    for (const choice of choices.slice(0, LIMIT)) {
        const row = current.get(choice.id); current.delete(choice.id);
        const title = clean(choice.title);
        if (!row || row.waiting || Number(choice.revision) !== Number(row.revision) || title === row.title || !valid(title)) { skipped++; continue; }
        const post = await ctx.posts.get(row.id);
        if (!post || post.blog_id !== blog.id || post.state !== 'published' || post.visibility !== 'public' || Number(post.published_revision) !== Number(row.revision)) { skipped++; continue; }
        if (!post.first_published_at || (await ctx.store.revisions.drafts(post.id, { limit: 1 })).length) { skipped++; continue; }
        try {
            const result = await ctx.posts.update(viewer, post, { title, expectedRevision: row.revision, message: MESSAGE });
            if (result.created) saved++; else skipped++;
        } catch (err) { if (err.code === 'revision.conflict') skipped++; else throw err; }
    }
    return { saved, skipped };
}
async function approve(ctx, viewer, blog, choices) {
    let approved = 0, skipped = 0;
    const current = new Map((await list(ctx, blog)).map(row => [row.id, row]));
    for (const choice of choices.slice(0, LIMIT)) {
        const row = current.get(choice.id); current.delete(choice.id);
        if (!row?.draft || Number(choice.revision) !== Number(row.draft)) { skipped++; continue; }
        const post = await ctx.posts.get(row.id);
        if (!post || post.blog_id !== blog.id || post.state !== 'published' || post.visibility !== 'public' || Number(post.published_revision) !== Number(row.revision)) { skipped++; continue; }
        const head = await ctx.posts.head(post);
        if (Number(head?.number) !== Number(row.draft) || !titleOnly(await ctx.posts.revision(post, row.revision), head)) { skipped++; continue; }
        await ctx.posts.review(viewer, post, { revision: row.draft, decision: 'approved' });
        approved++;
    }
    return { approved, skipped };
}
module.exports = { LIMIT, MESSAGE, suggestedTitle, titleOnly, rowOf, plan, list, prepare, approve };
