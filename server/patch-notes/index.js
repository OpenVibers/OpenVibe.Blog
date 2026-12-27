'use strict';
const { build } = require('./stories');
const shotsMod = require('./shots');
const { briefFor, mergeAi, writerBody, fullList, changeListOf } = require('./draft');
const { hasNarrative, templateIssues } = require('./slop');
const { headline, sentenceCase, titleIssue } = require('./text');
const review = require('./review');
const { createVoiceCards } = require('./voice');
const { sectionsOf } = require('./credits');

const clean = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
const MAX_PROSE_ATTEMPTS = 4;
const PROSE_RETRY_MS = 60 * 60 * 1000;
const asJson = (v) => (v && typeof v === 'object' ? JSON.stringify(v) : v);

function createPatchNotes({ config, store, blogs, posts, publication, aiDrafts = null, voiceCards = null, changelog = null, media = null, covers = null, fetchImpl = globalThis.fetch, log = console }) {
    const db = store.db;
    const voice = voiceCards || createVoiceCards({ store });
    const maxStories = Math.max(2, Math.min(8, (config.patchNotes && config.patchNotes.maxStories) || 6));
    const sampleCount = Math.max(0, Math.min(4, (config.patchNotes && config.patchNotes.samples) ?? 2));
    const q = {
        reserveProse: db.prepare(`INSERT INTO blog_patch_prose_attempts (day, attempts, retry_after)
            VALUES (?, 1, ?) ON CONFLICT (day) DO UPDATE SET
                attempts = blog_patch_prose_attempts.attempts + 1, retry_after = excluded.retry_after
            WHERE blog_patch_prose_attempts.attempts < ? AND blog_patch_prose_attempts.retry_after <= ? RETURNING attempts`),
        archive: db.prepare(`SELECT p.id FROM blog_patch_note_drafts d JOIN blog_posts p ON p.id = d.post_id
            WHERE d.blog_id = ? AND p.state = 'published' AND p.visibility = 'public' AND p.id > ? ORDER BY p.id LIMIT ?`),
        get: db.prepare('SELECT * FROM blog_patch_note_drafts WHERE post_id = ?'),
        put: db.prepare(`INSERT INTO blog_patch_note_drafts (post_id, blog_id, stories, entries, checks, voice_card, override, created_at, updated_at)
            VALUES (@post_id, @blog_id, @stories, @entries, @checks, @voice_card, @override, @now, @now)
            ON CONFLICT (post_id) DO UPDATE SET stories = excluded.stories, entries = excluded.entries, checks = excluded.checks,
                voice_card = excluded.voice_card, override = COALESCE(excluded.override, blog_patch_note_drafts.override), updated_at = excluded.updated_at`),
        checks: db.prepare('UPDATE blog_patch_note_drafts SET checks = ?, updated_at = ? WHERE post_id = ?'),
        override: db.prepare('UPDATE blog_patch_note_drafts SET override = ?, updated_at = ? WHERE post_id = ?'),
        waiting: db.prepare(`SELECT d.post_id FROM blog_patch_note_drafts d JOIN blog_posts p ON p.id = d.post_id
            WHERE d.blog_id = ? AND p.state = 'draft' ORDER BY d.created_at DESC LIMIT 200`),
        reviewed: db.prepare('SELECT 1 AS x FROM blog_post_reviews WHERE entity_id = ? LIMIT 1'),
        // A review by anyone but OpenVibe's AI editor (auto-publish's own approval does not take a draft out of its hands).
        reviewedByOthers: db.prepare("SELECT 1 AS x FROM blog_post_reviews WHERE entity_id = ? AND NOT (reviewer = 'svc:blog-editor') LIMIT 1"),
        editorApproved: db.prepare("SELECT 1 AS x FROM blog_post_reviews WHERE entity_id = ? AND reviewer = 'svc:blog-editor' AND revision = ? AND decision = 'approved' LIMIT 1"),
    };
    const parse = (v) => (v == null ? null : typeof v === 'string' ? JSON.parse(v) : v);

    function attach({ changelog: cl }) { changelog = cl; return api; }

    const ownerSubject = () => (config.official.owners || []).find((s) => /^usr_/.test(s)) || null;

    /** The two newest published posts of the blog, cut to a source's size: the voice samples in the prompt. */
    async function samplesOf(blog) {
        if (!sampleCount || !posts.listPublished) return [];
        const { posts: rows } = await posts.listPublished({ blogId: blog.id, limit: sampleCount, order: 'recent' });
        const out = [];
        for (const p of rows) {
            const rev = p.published_revision ? await posts.revision(p, p.published_revision) : null;
            if (!rev || templateIssues({ title: rev.fields.title, dek: rev.fields.summary, body: rev.content }).length) continue;
            out.push({ title: rev.fields.title, dek: rev.fields.summary || '', body: String(rev.content || '').slice(0, 3000), url: publication.postUrl(blog, p) });
        }
        return out;
    }

    /** The titles of the latest published posts (11-29: six November updates in a row were "Sign-in lands …"; the writer
     *  copied the samples' titles). The brief asks for a title that shares none of their words' framing. */
    async function recentTitles(blog, n = 10) {
        if (!posts.listPublished) return [];
        const { posts: rows } = await posts.listPublished({ blogId: blog.id, limit: n, order: 'recent' }).catch(() => ({ posts: [] }));
        const out = [];
        for (const p of rows || []) {
            const rev = p.published_revision ? await posts.revision(p, p.published_revision).catch(() => null) : null;
            const title = rev && rev.fields && String(rev.fields.title || '').trim();
            if (title) out.push(title);
        }
        return out;
    }

    const entryView = (e) => ({ service: e.service, repo: e.repo, sha: e.sha, subject: e.subject, url: e.url || `https://github.com/${e.repo}/commit/${e.sha}`, deployed_at: e.deployed_at });

    /** The prompt's numbered sources: the commits (with their bodies) and the voice samples. */
    function sourcesFor(entries, samples) {
        const out = [];
        for (const e of entries) {
            out.push({
                source_type: 'git.commit', source_id: String(e.sha || ''), url: String(e.url || `https://github.com/${e.repo}/commit/${e.sha}`).slice(0, 2048),
                title: clean(e.subject, 500), author: clean(e.author, 200) || undefined,
                published_at: e.committed_at || e.deployed_at || undefined,
                content: String(e.body || e.message_body || e.subject || '').slice(0, 20000),
            });
        }
        for (const s of samples) {
            out.push({ source_type: 'blog.post.sample', url: String(s.url || '').slice(0, 2048), title: clean(s.title, 500), snippet: String(s.body || '').slice(0, 4000) });
        }
        return out.filter((s) => s.source_type !== 'blog.post.sample' || s.url);
    }

    const writerAvailable = (useAi = true) => useAi && config.patchNotes.ai !== false && aiDrafts?.enabled && typeof aiDrafts.rawDraft === 'function';

    async function plan({ entries, blog, account = 'official', useAi = true, traceparent = null, originalList = null, automaticDay = null, given = null }) {
        const list = entries || [];
        if (!list.length) return null;
        const owner = ownerSubject();
        if (!owner) throw Object.assign(new Error('BLOG_OFFICIAL_OWNERS names no usr_ owner to file the draft as'), { code: 'patch_notes.author_required' });
        if (!given && !writerAvailable(useAi)) return { reason: 'writer_unavailable' };

        const map = build(list, { maxStories });
        const card = await voice.get(account);
        const samples = await samplesOf(blog);
        const brief = {
            topic: map.stories[0]?.title || 'What changed in OpenVibe',
            brief: briefFor({ map, voice: card, blog, recent: await recentTitles(blog) }),
            tone: 'Plain and specific. Say what changed and stop. First person plural.',
            audience: 'OpenVibe members and contributors, many on a phone', sources: sourcesFor(list, samples),
        };
        if (!given && !writerAvailable(useAi)) return { reason: 'writer_unavailable' };
        let waiting = false;
        const beforeDispatch = automaticDay ? async () => {
            const now = store.now();
            const reservation = await q.reserveProse.get(automaticDay, now + PROSE_RETRY_MS, MAX_PROSE_ATTEMPTS, now);
            waiting = !reservation;
            if (waiting) throw new Error('Automatic patch notes draft is waiting for its next attempt');
        } : undefined;
        let ai;
        try {
            // Prose an agent wrote and hands in is checked like the writer's own, and is recorded as AI writing too.
            ai = given ? { workflow: { id: 'blog.patch_notes.given', runId: given.runId }, output: given } : await aiDrafts.rawDraft({ kind: 'user', subject: owner, staff: false }, blog, brief, { traceparent, beforeDispatch, automaticKey: automaticDay });
        } catch {
            return { reason: waiting ? 'writer_retry_wait' : 'writer_failed' };
        }
        if (ai?.synthetic || !ai?.workflow?.runId) return { reason: 'writer_missing_prose' };
        const output = ai.output || {};
        const title = sentenceCase(headline(clean(output.title, 200)), list);
        const dek = clean(output.dek, 400);
        const tags = ['patch-notes', ...(Array.isArray(output.tags) ? output.tags.map((t) => clean(t, 50)).filter(Boolean) : [])].slice(0, 8);
        if (!title || !dek || !hasNarrative(writerBody(output.body_markdown))) return { reason: 'writer_missing_prose' };
        // A title a visitor would not say (a commit said again, a developer's word, a label, over 60 letters) is refused.
        const titleProblem = titleIssue(title, list);
        if (titleProblem) return { reason: titleProblem === 'title.commit' ? 'writer_commit_title' : 'writer_title', blocking: [titleProblem] };
        const body = mergeAi(output.body_markdown, originalList || fullList(map), card);

        const authorship = { mode: 'ai', workflow: ai.workflow, source: { label: 'Commit messages from the OpenVibers repositories on GitHub' } };
        const checks = await review.evaluate({
            title, dek, body, tags, entries: list,
            storyMap: storyMapOf(map), authorship,
        });
        const blocking = contentBlocks(checks);
        if (blocking.length) return { reason: 'writer_rejected', blocking };
        return { doc: { title, dek, body, tags }, map, card, samples, usedAi: true, ai, authorship, checks, owner, entries: list };
    }

    const contentBlocks = (result) => [...new Set((result?.blocking || []).filter((b) => !/^review\./.test(b.code)).map((b) => b.code))];
    const storyMapOf = (map) => map.stories.map((s) => ({ key: s.key, title: s.title, kind: s.kind, sites: s.sites, commits: s.entries.map((e) => e.sha) }));

    function logWaiting(day, result) {
        if (result.reason !== 'writer_retry_wait' && result.reason !== 'writer_unavailable') {
            log.warn?.(`[patch-notes] ${day} prose waiting: ${result.reason}${result.blocking ? ` (${result.blocking.join(', ')})` : ''}`);
        }
    }

    /**
     * The screenshot pass (plan L9, devblog §3.3): for every story, the shots Host captured of the pages
     * that story names — the newest one taken before the release and the first one taken after it. When the
     * two differ by more than 0.5 % of the pixels, both are attached (before, after); when they do not, only
     * the one after is attached; when there is no shot, the draft keeps its "No screenshot" line.
     *
     * Nothing is published here: the shots go on the draft, and a person still reviews it.
     */
    async function attachShots(viewer, post, { entries = [], stories = [] } = {}) {
        if (!media || typeof media.listShots !== 'function') return { attached: [], reason: 'the shot index is not configured' };
        let shots = [];
        try { shots = await media.listShots(); } catch (err) {
            log.warn && log.warn(`[patch-notes] the shots were not read: ${err.message}`);
            return { attached: [], reason: 'the shots could not be read' };
        }
        if (!shots.length) return { attached: [], reason: 'no shot yet' };
        const groups = new Map();
        for (const s of shots) {
            const key = shotsMod.groupKey(s);
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push(s);
        }
        const attached = [];
        let firstShot = null;   // the cover frames the first page a story changed (12-11, covers.js)
        // 11-29: up to two pages a story (shotsMod.pickStoryShots), and at most 16 pictures a post.
        const MAX_PICTURES = 16;
        for (const story of stories || []) {
            if (attached.length >= MAX_PICTURES) break;
            const at = (story.entries || []).map((e) => Date.parse(e.deployed_at || 0)).filter(Boolean).sort((a, b) => b - a)[0] || null;
            const cands = [];
            for (const [key, list] of groups) {
                const service = String(key).split('|')[0];
                if (!story.sites || !story.sites.includes(service)) continue;
                if (!shotsMod.relevantPage(story, key)) continue;   // only a page this story is about (12-13)
                const pair = shotsMod.pickPair(list, at);
                if (!pair.after) continue;
                let ratio = 1;
                if (pair.before) {
                    try {
                        const [a, b] = await Promise.all([media.download(pair.before.id), media.download(pair.after.id)]);
                        ratio = shotsMod.diffRatio(a, b);
                    } catch (err) {
                        log.warn && log.warn(`[patch-notes] the shots of ${key} were not compared: ${err.message}`);
                        continue;
                    }
                }
                cands.push({ key, ...pair, ratio, mode: shotsMod.decide(pair.before, pair.after, ratio) });
            }
            for (const best of shotsMod.pickStoryShots(cands, 2)) {
                if (attached.length >= MAX_PICTURES) break;
                const meta = (best.after.metadata || {});
                const date = String(meta.captured_at || new Date().toISOString()).slice(0, 10);
                const whatChanged = (story.title || 'the page changed');
                // Nothing says what was wrong: the caption names what changed, where and when, never a filler "before".
                const caption = shotsMod.captionFor({ before: best.mode === 'both' ? best.before : null, after: best.after, viewport: meta.viewport, date, whatChanged });
                const alt = shotsMod.altFor({ mode: best.mode, whatWasWrong: best.mode === 'both' ? 'the page before this release' : null, whatChanged, viewport: meta.viewport });
                if (!firstShot) firstShot = { mediaId: best.after.id, app: null };
                if (best.mode === 'both' && best.before) {
                    attached.push(await posts.attach(viewer, post, { mediaId: best.before.id, role: 'inline', alt, caption, position: 0 }));
                    attached.push(await posts.attach(viewer, post, { mediaId: best.after.id, role: 'inline', alt, caption, position: 1 }));
                } else {
                    attached.push(await posts.attach(viewer, post, { mediaId: best.after.id, role: 'inline', alt, caption, position: 0 }));
                }
            }
        }
        return { attached, shot: firstShot };
    }

    // ── One waiting draft per day (11-02) ──────────────────────────────────────────────────────────────────
    // A person reviews every Patch notes post (devblog §3.6). Filed every few hours, the drafts piled up faster than
    // anyone could read them (27 waiting on 11-02, none published since v2). So a day has one waiting draft: a batch
    // whose day already has one nobody has touched is folded into it. The fold writes a fresh draft from all of the
    // day's commits and soft-deletes the old one (posts.remove); rewriting the old one in place would record the
    // pipeline's second pass as a person's edit. A draft someone edited or reviewed is never folded.
    const citationsOf = (p) => (p.usedAi && p.ai ? (p.ai.citations || []).filter((c) => c && (c.url || c.title)).map((c) => ({
        url: c.url || null, title: c.title || null, retrievedAt: c.retrieved_at || null, quote: c.snippet ? { text: String(c.snippet).slice(0, 1000) } : null,
    })) : undefined);
    const dayOf = (list) => {
        const t = (list || []).reduce((m, e) => Math.max(m, Date.parse(e.deployed_at) || Number(e.deployed_at) || 0), 0);
        return t ? new Date(t).toISOString().slice(0, 10) : null;
    };
    const pipelineAuthor = (rev) => /^svc:patch-notes( |$)/.test(String((rev && rev.author) || ''));

    /** The waiting drafts nobody has touched (one revision, the pipeline's; no review), newest first, with their day. */
    async function waitingDrafts(blog, { editorOk = false } = {}) {
        if (!changelog || !changelog.entriesOf) return [];
        const out = [];
        for (const r of await q.waiting.all(blog.id)) {
            const post = await posts.get(r.post_id);
            if (!post || post.state !== 'draft') continue;
            const head = await posts.head(post);
            if (!pipelineAuthor(head)) continue;
            // 11-29: auto-publish's own approval keeps a draft in its hands (a publish that failed after it, as the 50
            // sources did, is tried again); any other review gives it to that person.
            if (await (editorOk ? q.reviewedByOthers : q.reviewed).get(post.id)) continue;
            const owned = await changelog.entriesOf(post.id);
            if (!owned.length) continue;
            out.push({ post, entries: owned, day: dayOf(owned) });
        }
        return out;
    }

    /**
     * Auto-publish (config.patchNotes.autoPublish, 2026-11-28): each finished day's waiting draft (today's is still being
     * folded) from the last `autoPublishDays` days is checked by the gate; when nothing but a person's approval blocks
     * it, OpenVibe's AI editor approves it and the blog's owner publishes it. Anything else that blocks (a banned
     * phrase, sex acts or porn, a broken link, a missing alt text, a [TODO]) keeps it a draft for a person.
     * Returns [{ post, day, published, blocking? }].
     */
    async function autoPublish({ days = config.patchNotes.autoPublishDays, force = false } = {}) {
        if (!config.patchNotes.autoPublish && !force) return [];
        const blog = await blogs.byHandle(config.changelog.blogHandle);
        const owner = ownerSubject();
        if (!blog || !owner) return [];
        const today = new Date(store.now()).toISOString().slice(0, 10);
        const since = new Date(store.now() - Math.max(1, Math.min(60, Number(days) || 3)) * 86400000).toISOString().slice(0, 10);
        const out = [];
        const latest = new Map();
        for (const d of await waitingDrafts(blog, { editorOk: true })) {
            if (!d.day || d.day >= today || d.day < since) continue;
            if (!latest.has(d.day)) latest.set(d.day, d);
        }
        for (const [day, d] of latest) {
            let rev = await posts.head(d.post);
            let left = contentBlocks(await api.gate(d.post, rev));
            if (left.some((code) => /^slop\.patch_|^draft\.patch_writer$/.test(code))) {
                const rewritten = await rewrite(d.post.id, { bounded: true });
                if (rewritten.rewritten) {
                    rev = await posts.head(await posts.get(d.post.id));
                    left = contentBlocks(await api.gate(d.post, rev));
                }
            }
            if (left.length) { out.push({ post: d.post.id, day, published: false, blocking: left }); continue; }
            if (!await q.editorApproved.get(d.post.id, rev.number)) {
                await posts.reviewAsEditor(d.post, { revision: rev.number, decision: 'approved', note: 'Automatic: the voice, links, alt text and content checks passed (BLOG_AUTO_PUBLISH).' });
            }
            // Dated to the end of its own day (11-29): the 21 November updates published at once were not all "today".
            const at = Math.min(store.now(), Date.parse(`${day}T23:59:00.000Z`) || store.now());
            try { await posts.publish({ kind: 'user', subject: owner }, d.post, { revision: rev.number, at }); }
            catch (err) {
                log.warn && log.warn(`[patch-notes] auto-publish of ${d.post.id} (${day}) failed: ${err.code || err.message}`);
                out.push({ post: d.post.id, day, published: false, error: err.code || err.message });
                continue;
            }
            log.log && log.log(`[patch-notes] auto-published ${d.post.id} (${day})`);
            out.push({ post: d.post.id, day, published: true });
        }
        return out;
    }

    const archivedIssues = (rev) => templateIssues({ body: rev?.content }, { patchNotes: true });
    const legacyTemplate = (rev) => pipelineAuthor(rev) && publication.authorshipOf(rev)?.mode === 'imported';

    /** Page through the published pipeline posts. Report only the affected URLs. */
    async function templateArchive({ after = '', limit = 50 } = {}) {
        const blog = await blogs.byHandle(config.changelog.blogHandle);
        if (!blog) return { posts: [], next: null };
        const size = Math.max(1, Math.min(100, Number.parseInt(limit, 10) || 50));
        const rows = await q.archive.all(blog.id, String(after).slice(0, 120), size + 1);
        const affected = [];
        for (const row of rows.slice(0, size)) {
            const post = await posts.get(row.id);
            if (!post?.published_revision) continue;
            const rev = await posts.revision(post, post.published_revision);
            const issues = archivedIssues(rev);
            if (issues.length) affected.push({ post: post.id, url: publication.postUrl(blog, post), revision: rev.number, phrases: [...new Set(issues.map((issue) => issue.phrase || issue.code))] });
        }
        return { posts: affected, next: rows.length > size ? rows[size - 1].id : null };
    }

    /** Prepare an in-place revision. A published post keeps serving the live revision until approved. */
    async function rewrite(postId, { useAi = true, traceparent = null, bounded = false, given = null } = {}) {
        const blog = await blogs.byHandle(config.changelog.blogHandle);
        const post = await posts.get(postId);
        const unchanged = (reason, details = {}) => ({ post: postId, rewritten: false, reason, ...details });
        if (!blog || !post || post.blog_id !== blog.id || !['draft', 'published'].includes(post.state)) return unchanged('no such post');
        if (!await q.get.get(post.id)) return unchanged('not a Patch notes post');
        const head = await posts.head(post);
        if (!head) return unchanged('no revision on record');
        if (post.state === 'draft' && !pipelineAuthor(head)) return unchanged('a person edited it');
        if (post.state === 'published') {
            const live = await posts.revision(post, post.published_revision);
            if (!archivedIssues(live).length) return unchanged('published prose is already clean');
            // Prose handed in may replace the writer's own waiting revision, never one a person touched.
            if (head.number !== live.number && !(given && pipelineAuthor(head))) return unchanged('a revision already waits for review', { revision: head.number });
        }
        const originalList = changeListOf(head.content);
        if (!originalList) return unchanged('no collapsible change list on record');
        let entries = changelog?.entriesOf ? await changelog.entriesOf(post.id) : [];
        if (!entries.length) return unchanged('no commits on record');
        if (!given && !writerAvailable(useAi)) return unchanged('writer_unavailable');
        const day = dayOf(entries);
        if (changelog.enrich) {
            try { entries = await changelog.enrich(entries); } catch { log.warn?.('[patch-notes] enrichment skipped'); }
        }
        const p = await plan({ entries, blog, useAi, traceparent, originalList, automaticDay: bounded ? day : null, given });
        if (!p.doc) {
            logWaiting(day, p);
            return unchanged(p.reason, { blocking: p.blocking });
        }
        const viewer = { kind: 'service', service: 'svc:patch-notes', origin: 'ai', subject: p.owner };
        const out = await posts.update(viewer, post, {
            title: p.doc.title, summary: p.doc.dek, body: p.doc.body, sections: sectionsOf(p.doc.body, p.map.stories),
            authorship: p.authorship, citations: citationsOf(p), expectedRevision: head.number,
            message: 'Rewrite the patch notes prose from the original changes',
        }, { traceparent });
        log.log?.(`[patch-notes] prepared rewrite of ${post.id}, revision ${out.revision.number}`);
        return { post: post.id, rewritten: true, revision: out.revision.number, url: publication.postUrl(blog, out.post), title: p.doc.title, dek: p.doc.dek, prose: p.doc.body.split(originalList)[0].trim() };
    }

    /** Publish a prepared archive rewrite after a named person approves its exact revision. */
    async function publishRewrite(postId, revision) {
        const blog = await blogs.byHandle(config.changelog.blogHandle);
        const owner = ownerSubject();
        if (!blog || !owner) return false;
        return await store.tx(async () => {
            const post = await posts.get(postId);
            if (!post || post.blog_id !== blog.id || post.state !== 'published' || !await q.get.get(post.id)) return false;
            const head = await posts.head(post);
            const live = await posts.revision(post, post.published_revision);
            if (!head || head.number !== revision || head.number === live?.number || !archivedIssues(live).length ||
                !changeListOf(live.content) || changeListOf(live.content) !== changeListOf(head.content)) return false;
            const approval = await publication.reviewOf(post, head);
            if (approval?.decision !== 'approved' || !/^usr_/.test(String(approval.reviewer))) return false;
            await posts.publish({ kind: 'user', subject: owner }, post, { revision, at: Number(post.published_at) });
            return true;
        });
    }

    /** A fresh draft from the drafts' commits and any new ones; the drafts it replaces are soft-deleted. */
    async function fold(drafts, extra = [], opts = {}) {
        const seen = new Set();
        const all = [...drafts.flatMap((d) => d.entries), ...extra].filter((e) => (e.id == null || !seen.has(e.id)) && (e.id == null || seen.add(e.id)))
            .sort((a, b) => (Date.parse(a.deployed_at) || 0) - (Date.parse(b.deployed_at) || 0) || Number(a.id || 0) - Number(b.id || 0));
        const out = await draftPending({ ...opts, entries: all, reason: opts.reason || 'folded', noFold: true });
        if (!out || !out.created) return out;
        const owner = ownerSubject();
        for (const d of drafts) {
            await changelog.moveEntries(d.post.id, out.post.id);
            await posts.remove({ kind: 'service', service: 'svc:patch-notes', origin: 'patch-notes', subject: owner }, d.post);
        }
        log.log && log.log(`[patch-notes] folded ${drafts.length} waiting draft(s) of ${dayOf(all)} into ${out.post.id} (${all.length} commits)`);
        return { ...out, folded: drafts.map((d) => d.post.id) };
    }

    /** The backlog: every day with more than one untouched waiting draft becomes one. Returns the days folded. */
    async function compact() {
        const blog = await blogs.byHandle(config.changelog.blogHandle);
        if (!blog) return [];
        const byDay = new Map();
        for (const d of await waitingDrafts(blog)) {
            if (!byDay.has(d.day)) byDay.set(d.day, []);
            byDay.get(d.day).push(d);
        }
        const done = [];
        for (const [day, list] of byDay) {
            if (list.length < 2) continue;
            const out = await fold(list, [], { bounded: true });
            if (out && out.created) done.push(day);
        }
        return done;
    }

    /** Write the draft (never publish). Returns { created, post, url, checks, doc }. */
    async function draftPending({ entries = null, reason = 'manual', account = 'official', useAi = true, traceparent = null, noFold = false, bounded = false } = {}) {
        const blog = await blogs.byHandle(config.changelog.blogHandle) || await blogs.ensureOfficial();
        let list = entries;
        if (!list) list = changelog ? await changelog.pendingEntries() : [];
        if (!noFold && list.length) {
            const same = (await waitingDrafts(blog)).filter((d) => d.day === dayOf(list));
            if (same.length) return await fold(same, list, { reason, account, useAi, traceparent, bounded });
        }
        if (!list.length) return { created: false, reason: 'nothing pending' };
        if (!writerAvailable(useAi)) return { created: false, reason: 'writer_unavailable' };
        const day = dayOf(list);
        if (changelog?.enrich && list.some((e) => e.id != null)) {
            try { list = await changelog.enrich(list); } catch { log.warn?.('[patch-notes] enrichment skipped'); }
        }
        const p = await plan({ entries: list, blog, account, useAi, traceparent, automaticDay: bounded ? day : null });
        if (!p.doc) {
            logWaiting(day, p);
            return { created: false, reason: p.reason, blocking: p.blocking };
        }
        const viewer = { kind: 'service', service: 'svc:patch-notes', origin: 'ai', subject: p.owner };
        const citations = citationsOf(p);
        const sections = sectionsOf(p.doc.body, p.map.stories);
        const { post, revision } = await posts.create(viewer, blog, {
            // Devblog (11-29): the network's update posts are its devblog, in the Devblog tab and the /devblogs list.
            title: p.doc.title, summary: p.doc.dek, body: p.doc.body, tags: p.doc.tags, series: 'Patch notes', categories: ['Devblog'],
            ...(sections.length ? { sections } : {}),
            authorship: p.authorship, citations, message: `Patch notes draft from ${list.length} commits (${reason})`,
        }, { traceparent });
        await q.put.run({
            post_id: post.id, blog_id: blog.id, stories: asJson(storyMapOf(p.map)),
            entries: asJson(list.map(entryView)), checks: asJson(p.checks), voice_card: asJson(p.card.card), override: null, now: store.now(),
        });
        const shotResult = await attachShots(viewer, post, { entries: list, stories: p.map.stories });
        // The cover (12-11, the owner: "use the screenshots and the AI image gen … to generate … a cover"): art for the
        // post's subject with its first screenshot framed on it. A cover that cannot be made leaves the draft as it is.
        let coverResult = null;
        if (covers && covers.enabled) {
            const site = (p.map.stories[0] && p.map.stories[0].sites && p.map.stories[0].sites[0]) || null;
            try { coverResult = await covers.make(viewer, post, { title: p.doc.title, dek: p.doc.dek, site, shot: shotResult && shotResult.shot }); } catch (err) {
                coverResult = { skipped: err.message };
                log.warn && log.warn(`[patch-notes] no cover for ${post.id}: ${err.message}`);
            }
        }
        if (changelog && changelog.markEntries) await changelog.markEntries(list, post.id);
        log.log && log.log(`[patch-notes] drafted ${post.id} from ${list.length} commits${p.usedAi ? ' (AI prose)' : ''}`);
        return { created: true, post, revision, url: publication.postUrl(blog, post), doc: p.doc, checks: p.checks, usedAi: p.usedAi, stories: p.map.stories, shots: shotResult, cover: coverResult };
    }

    async function load(postId) {
        const row = await q.get.get(String(postId));
        if (!row) return null;
        return { ...row, stories: parse(row.stories) || [], entries: parse(row.entries) || [], checks: parse(row.checks), voice_card: parse(row.voice_card), override: parse(row.override) };
    }

    /** Run the checks on the head revision and store them for the reviewer. */
    async function check(postId, { verifyLinks = null } = {}) {
        const row = await load(postId);
        if (!row) return null;
        const post = await posts.get(postId);
        if (!post) return null;
        const rev = await posts.head(post);
        const rec = rev ? publication.authorshipOf(rev) : null;
        const revReview = await publication.reviewOf(post, rev);
        const attachments = await posts.attachments(post);
        const result = await review.evaluate({
            title: rev.fields.title, dek: rev.fields.summary || '', body: rev.content, tags: (await publication.termsOf(post)).tags || [],
            captions: attachments.map((a) => a.caption).filter(Boolean), attachments,
            entries: row.entries, storyMap: row.stories, review: revReview, authorship: rec, override: row.override, verifyLinks,
        });
        if (legacyTemplate(rev)) result.blocking.push({ code: 'draft.patch_writer', message: 'This draft uses the old patch notes template. Rewrite it before publishing.' });
        await q.checks.run(asJson(result), store.now(), postId);
        return { row, post, rev, result, review: revReview };
    }

    /** The publish gate for posts.applyPublish: null for anything that is not a Patch notes draft. */
    async function gate(post, rev) {
        const row = await load(post.id);
        if (!row) return null;
        const rec = rev ? publication.authorshipOf(rev) : null;
        const revReview = await publication.reviewOf(post, rev);
        const attachments = await posts.attachments(post);
        const result = await review.evaluate({
            title: rev.fields.title, dek: rev.fields.summary || '', body: rev.content, tags: (await publication.termsOf(post)).tags || [],
            captions: attachments.map((a) => a.caption).filter(Boolean), attachments,
            entries: row.entries, storyMap: row.stories, review: revReview, authorship: rec, override: row.override,
        });
        if (legacyTemplate(rev)) result.blocking.push({ code: 'draft.patch_writer', message: 'This draft uses the old patch notes template. Rewrite it before publishing.' });
        await q.checks.run(asJson(result), store.now(), post.id);
        return result;
    }

    async function setOverride(postId, { reason, phrases = [], by = null } = {}) {
        const row = await load(postId);
        if (!row) return null;
        const text = clean(reason, 500);
        if (!text) throw Object.assign(new Error('An override needs a reason the reviewer can read'), { status: 422, code: 'patch_notes.override_reason' });
        const override = { reason: text, phrases: phrases.map((p) => String(p).toLowerCase()).slice(0, 20), by, at: store.now() };
        await q.override.run(asJson(override), store.now(), postId);
        return override;
    }

    async function storyMap(postId) { const row = await load(postId); return row ? row.stories : []; }
    async function isPatchNotes(postId) { return Boolean(await q.get.get(String(postId))); }

    const api = { plan, draftPending, compact, autoPublish, rewrite, templateArchive, publishRewrite, waitingDrafts, check, gate, load, setOverride, storyMap, isPatchNotes, attach, voice, ownerSubject, samplesOf };
    return api;
}

module.exports = { createPatchNotes, MAX_PROSE_ATTEMPTS };
