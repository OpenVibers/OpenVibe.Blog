'use strict';
/**
 * Feed your blog (12-13, plan §11b B3; the owner: "you should be able to feed it data or feed it random shit … Maticus
 * can feed it, like have his agents … and it makes its own blog post based on that"). A blog keeps what its people
 * give it, from a session, a key (ovbk_, a bot or an agent) or a service acting for them:
 *
 *   add(viewer, blog, { notes, links, data, label })  → the rows kept   notes: text or a list of texts; links: URLs or
 *                                                                        { url, title, note }; data: any JSON (a label)
 *   list(viewer, blog, { all })                        → the unused rows (all: the used ones too, newest first)
 *   remove(viewer, blog, id)                           → boolean (an unused row)
 *   draft(viewer, blog, { topic, ids, recent })        → { post, revision, used } an AI draft written from the unused
 *                                                        rows (or the ids given), as numbered sources, in a friendly
 *                                                        voice; the rows it used are marked with the post
 *
 * Only someone who may write on the blog feeds it. Nothing here fetches a link: a link is what its feeder says about it
 * (its title and note), so no page is fetched from a user-chosen address.
 */
const crypto = require('crypto');
const { ids } = require('openvibe-contracts');
const { ApiError } = require('../http/errors');

const MAX_NOTE = 8000;
const MAX_LINKS = 20;
const MAX_DATA = 20000;
const MAX_UNUSED = 200;
// A draft claims its notes before the AI writes (used_post_id 'pending:<token>'), so a second click or a retry finds none
// to pay for again. The writer waits at most two hours for its run (ai-drafts.js); a claim older than this one was left by
// a process that stopped, and its notes are free again (12-24).
const CLAIM_LEASE = 3 * 60 * 60 * 1000;
const PENDING = 'pending:';
const FREE = "(used_post_id IS NULL OR (used_post_id LIKE 'pending:%' AND used_at < ?))";
// What counts toward MAX_UNUSED: every note no post has kept yet, claimed or not. Notes a draft holds are not offered or
// removable, but they come back when the draft fails, so they keep their place until a post keeps them.
const NOT_KEPT = "(used_post_id IS NULL OR used_post_id LIKE 'pending:%')";
const TONE = 'warm, plain and friendly, first person plural, like telling a friend what is new';
const clean = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
const text = (v, n) => String(v == null ? '' : v).replace(/\r\n/g, '\n').trim().slice(0, n);

function viaOf(viewer) {
    if (viewer.kind === 'service') return { via: 'service', source: clean(String(viewer.service || '').replace(/^svc:/, ''), 80) || null };
    if (viewer.via === 'key') return { via: 'key', source: clean(viewer.key && viewer.key.label, 80) || null };
    return { via: 'session', source: null };
}

function linkOf(raw) {
    const l = typeof raw === 'string' ? { url: raw } : (raw && typeof raw === 'object' ? raw : null);
    if (!l) return null;
    let url;
    try { url = new URL(String(l.url || '').trim()); } catch { return null; }
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return null;
    return { url: url.href.slice(0, 2048), title: clean(l.title, 300) || null, note: text(l.note, 2000) || null };
}

function createNotes({ store, access, aiDrafts, clock = { now: () => Date.now() } }) {
    const { db } = store;
    const view = (r) => ({
        id: r.id, kind: r.kind, body: typeof r.body === 'string' ? JSON.parse(r.body) : r.body,
        via: r.via, source: r.source || null, created_at: Number(r.created_at),
        ...(String(r.used_post_id || '').startsWith(PENDING) ? { used_post_id: null, used_at: null }
            : { used_post_id: r.used_post_id || null, used_at: r.used_at == null ? null : Number(r.used_at) }),
    });
    const freeSince = () => clock.now() - CLAIM_LEASE;
    const drafting = () => new ApiError(409, 'notes.drafting', 'A draft is already being written from these notes');

    async function mayWrite(viewer, blog) {
        if (!viewer || !viewer.subject) throw new ApiError(401, 'subject.required', 'Sign in to feed this blog');
        if (!await access.canWrite(store, viewer, blog, 'create')) throw new ApiError(403, 'blog.forbidden', 'You cannot write on this blog');
    }

    async function add(viewer, blog, input = {}) {
        await mayWrite(viewer, blog);
        const rows = [];
        for (const n of [].concat(input.notes == null ? [] : input.notes).slice(0, 20)) {
            const t = text(n, MAX_NOTE + 1);
            if (t.length > MAX_NOTE) throw new ApiError(422, 'notes.too_long', `A note is at most ${MAX_NOTE.toLocaleString('en-US')} characters`);
            if (t) rows.push({ kind: 'note', body: { text: t } });
        }
        const links = [].concat(input.links == null ? [] : input.links);
        if (links.length > MAX_LINKS) throw new ApiError(422, 'notes.too_many_links', `At most ${MAX_LINKS} links at a time`);
        for (const raw of links) {
            const l = linkOf(raw);
            if (!l) throw new ApiError(422, 'notes.bad_link', 'A link is an http(s) address, alone or as { url, title, note }');
            rows.push({ kind: 'link', body: l });
        }
        if (input.data !== undefined && input.data !== null) {
            let json;
            try { json = JSON.stringify(input.data); } catch { json = null; }
            if (!json) throw new ApiError(422, 'notes.bad_data', 'data is any JSON value');
            if (json.length > MAX_DATA) throw new ApiError(422, 'notes.data_too_large', `data is at most ${MAX_DATA.toLocaleString('en-US')} characters of JSON`);
            rows.push({ kind: 'data', body: { label: clean(input.label, 200) || null, value: input.data } });
        }
        if (!rows.length) throw new ApiError(422, 'notes.empty', 'Send notes, links or data');
        const unused = await db.prepare(`SELECT count(*) AS n FROM blog_notes WHERE blog_id = ? AND ${NOT_KEPT}`).get(blog.id);
        if (Number(unused && unused.n) + rows.length > MAX_UNUSED) throw new ApiError(409, 'notes.full', `This blog holds ${MAX_UNUSED} unused notes at most: write a draft from them or remove some`);
        const { via, source } = viaOf(viewer);
        const now = clock.now();
        const kept = [];
        for (const r of rows) {
            const id = `bnt_${ids.ulid(now)}`;
            await db.prepare('INSERT INTO blog_notes (id, blog_id, subject, via, source, kind, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?::jsonb, ?)')
                .run(id, blog.id, viewer.subject, via, source, r.kind, JSON.stringify(r.body), now);
            kept.push({ id, kind: r.kind, body: r.body, via, source, created_at: now, used_post_id: null, used_at: null });
        }
        return kept;
    }

    async function list(viewer, blog, { all = false, limit = 100 } = {}) {
        await mayWrite(viewer, blog);
        const n = Math.max(1, Math.min(200, Number(limit) || 100));
        const rows = await db.prepare(`SELECT * FROM blog_notes WHERE blog_id = ?${all ? '' : ` AND ${FREE}`} ORDER BY created_at DESC, seq DESC LIMIT ${n}`).all(blog.id, ...(all ? [] : [freeSince()]));
        return rows.map(view);
    }

    async function remove(viewer, blog, id) {
        await mayWrite(viewer, blog);
        const r = await db.prepare(`DELETE FROM blog_notes WHERE id = ? AND blog_id = ? AND ${FREE} RETURNING id`).get(String(id || ''), blog.id, freeSince());
        return Boolean(r);
    }

    /** The rows as the AI workflow's numbered sources (blog.draft_post: source_type, source_id, url, title, content). */
    function sourcesOf(rows) {
        return rows.map((r) => {
            const at = new Date(r.created_at).toISOString();
            if (r.kind === 'link') return { source_type: 'link', source_id: r.id, url: r.body.url, ...(r.body.title ? { title: r.body.title } : {}), ...(r.body.note ? { content: r.body.note } : {}), observed_at: at };
            if (r.kind === 'data') return { source_type: 'data', source_id: r.id, ...(r.body.label ? { title: r.body.label } : {}), content: JSON.stringify(r.body.value, null, 1).slice(0, MAX_DATA), observed_at: at };
            return { source_type: 'note', source_id: r.id, content: r.body.text, observed_at: at };
        });
    }

    /** A topic when none is given: the first note's first line, else the first link's title. */
    function topicOf(rows) {
        const note = rows.find((r) => r.kind === 'note');
        if (note) return clean(note.body.text.split('\n')[0], 120);
        const link = rows.find((r) => r.kind === 'link' && r.body.title);
        return link ? clean(link.body.title, 120) : 'What is new';
    }

    async function draft(viewer, blog, { topic, ids: only, recent = [] } = {}) {
        await mayWrite(viewer, blog);
        if (!aiDrafts || !aiDrafts.enabled) throw new ApiError(503, 'ai.not_configured', 'Drafting with AI is not available on this blog right now');
        const picked = Array.isArray(only) && only.length;
        const live = () => db.prepare("SELECT 1 AS x FROM blog_notes WHERE blog_id = ? AND used_post_id LIKE 'pending:%' AND used_at >= ? LIMIT 1").get(blog.id, freeSince());
        // Claim them before the AI is paid, one claim at a time per blog (its row FOR UPDATE, across processes too). A
        // draft from what is waiting is one at a time on the blog: a repeat while one is being written is 409, so a
        // double-click never takes the next 50 notes (12-27). Chosen ids draft only those that nobody holds.
        const claim = `${PENDING}${crypto.randomUUID()}`;
        const { free, claimed } = await store.tx(async () => {
            await db.prepare('SELECT id FROM blogs WHERE id = ? FOR UPDATE').get(blog.id);
            if (!picked && await live()) throw drafting();
            let free = await db.prepare(`SELECT id FROM blog_notes WHERE blog_id = ? AND ${FREE} ORDER BY created_at ASC, seq ASC LIMIT 50`).all(blog.id, freeSince());
            if (picked) { const want = new Set(only.map(String)); free = free.filter((r) => want.has(r.id)); }
            if (!free.length) {
                if (await live()) throw drafting();
                throw new ApiError(422, 'notes.nothing_to_write', 'Feed the blog first: there are no unused notes to write from');
            }
            const marks = free.map(() => '?').join(', ');
            const claimed = await db.prepare(`UPDATE blog_notes SET used_post_id = ?, used_at = ? WHERE blog_id = ? AND id IN (${marks}) AND ${FREE} RETURNING *`)
                .all(claim, clock.now(), blog.id, ...free.map((r) => r.id), freeSince());
            return { free, claimed };
        });
        if (!claimed.length) throw drafting();
        const order = new Map(free.map((r, i) => [r.id, i]));
        const rows = claimed.sort((a, b) => order.get(a.id) - order.get(b.id)).map(view);
        const titles = (Array.isArray(recent) ? recent : []).map((t) => clean(t, 160)).filter(Boolean).slice(0, 5);
        const brief = [
            'Write one post from the numbered sources: notes, links and data the people of this blog fed it. Use only what they say; never invent a fact, a number or a quote.',
            'Open with two or three friendly sentences on the best of it; then one "## " section for each real thing, two to four short sentences each. No bullet walls, no "The short version", no sign-off.',
            'A title a person wants to click, 3 to 7 words, one idea, no technical words.',
            titles.length ? `Recent posts on this blog (do not repeat them): ${titles.join(' · ')}` : '',
        ].filter(Boolean).join('\n');
        let made;
        try {
            made = await aiDrafts.draft(viewer, blog, { topic: clean(topic, 300) || topicOf(rows), brief, tone: TONE, sources: sourcesOf(rows) }, {
                // The notes are marked with the post in the post's own transaction; a claim another request took over
                // after its lease leaves no second post.
                created: async (post) => {
                    const kept = await db.prepare('UPDATE blog_notes SET used_post_id = ?, used_at = ? WHERE used_post_id = ? RETURNING id').all(post.id, clock.now(), claim);
                    if (kept.length !== rows.length) throw drafting();
                },
            });
        } catch (err) {
            await db.prepare('UPDATE blog_notes SET used_post_id = NULL, used_at = NULL WHERE used_post_id = ?').run(claim).catch(() => {});
            throw err;
        }
        return { post: made.post, revision: made.revision, used: rows.map((r) => r.id) };
    }

    return { add, list, remove, draft, sourcesOf, MAX_UNUSED, CLAIM_LEASE };
}

module.exports = { createNotes, linkOf };
