'use strict';
/**
 * Who may open a post's files in OpenVibe.Media follows the post (2027-01-02, ask 166). A file attached with the role
 * 'file' is public in Media while a post that has it is published for everyone (public or unlisted), and private
 * otherwise: a draft's file, a members-only or private post's, a deleted post's, one taken off every post.
 * The covered copy of a file is what is attached, so its original is never asked about and stays private.
 * A picture sent for a post (domain/post-images.js, any role) follows its post the same way from the moment it is kept
 * (kept() gives it its row): private for a draft, members-only or private post, open once the post is published for
 * everyone, closed again when it is taken back. An unlisted post's picture is 'unlisted' in Media (opened by its link,
 * never listed), a public one's 'public'; a file of either is 'public' as before. An object Blog did not keep for a
 * post (a shot of another service, an id attached by hand) has no row and is never touched.
 *
 * A change never waits for Media. Whatever changes a post's audience (publish, unpublish, members-only, delete, the
 * Share sheet, a file attached or taken off) calls queue() inside its own transaction; the worker's tick (run) then
 * reads what each file should be at that moment and tells Media (PUT /api/v2/blog/objects/:id/visibility, OpenVibe.Media
 * #1057), again and again with a longer wait while Media is slow or away. Until it is done, a page that shows the file
 * says it is on its way (comingOf), and a file Media will not open (a review closed it) says it is not available.
 *
 *   visibilityFor(post)        'public' | 'private'            a file
 *   pictureVisibilityFor(post) 'public' | 'unlisted' | 'private' a picture
 *   queue(mediaIds)            in the caller's transaction: tell Media again, whatever it was told before
 *   queuePost(postId)          queue every file and every kept picture of one post
 *   kept(mediaId, visibility, { blogId })  a file (or a picture, with its blog) just kept in Media, with the visibility
 *                              it was kept with (then queued)
 *   run({ limit })             the worker's part: due rows, leased, one Media call each at most
 *   stateOf(mediaIds)          Map id → 'coming' | 'closed', only for files a reader of an open post cannot open yet
 */
const LEASE_MS = 2 * 60_000;
const BACKOFF_MS = [15_000, 30_000, 60_000, 2 * 60_000, 5 * 60_000, 10 * 60_000, 30 * 60_000];
const BATCH = 20;

/** A post everybody may read, with its link or from a list. */
const openPost = (p) => Boolean(p && p.state === 'published' && (p.visibility === 'public' || p.visibility === 'unlisted'));
const visibilityFor = (post) => (openPost(post) ? 'public' : 'private');
/** A picture is never wider than its post: an unlisted post's stays unlisted in Media. */
const pictureVisibilityFor = (post) => (!openPost(post) ? 'private' : post.visibility === 'unlisted' ? 'unlisted' : 'public');

/** What Media's answer means for the job: 'gone' (nothing to open or close), 'refused' (asking again changes nothing), or 'retry'. */
function outcomeOf(err) {
    const status = err && err.status;
    // Only Media's own "no such object" is gone: a 404 without it (a Media without the route yet) is asked again.
    if ((status === 404 && err.code === 'media.object.not_found') || status === 410) return 'gone';
    if (status === 409 && err.code === 'media.object.changed') return 'retry';
    if (status === 400 || status === 403 || status === 409 || status === 422) return 'refused';
    return 'retry';
}

function createFileVisibility({ store, setVisibility = null, log = console }) {
    const db = store.db;
    const now = () => (store.now ? store.now() : Date.now());
    let started = false, running = null, again = false;

    async function queue(mediaIds) {
        const at = now();
        for (const id of new Set((mediaIds || []).filter(Boolean))) {
            await db.prepare(`INSERT INTO blog_file_visibility (media_id, seq, due_at, attempts, updated_at) VALUES (?, 1, ?, 0, ?)
                ON CONFLICT (media_id) DO UPDATE SET seq = blog_file_visibility.seq + 1, due_at = excluded.due_at, attempts = 0,
                error = NULL, updated_at = excluded.updated_at`).run(id, at, at);
        }
        if (mediaIds && mediaIds.length) db.afterCommit(() => { kick(); });
    }

    async function queuePost(postId) {
        const rows = await db.prepare(`SELECT DISTINCT a.media_id FROM blog_post_attachments a
            WHERE a.entity_id = ? AND (a.role = 'file' OR EXISTS (SELECT 1 FROM blog_file_visibility f WHERE f.media_id = a.media_id))`).all(postId);
        await queue(rows.map((r) => r.media_id));
    }

    /** Queue only the objects that follow a post already (a file or a kept picture taken off one). */
    async function requeue(mediaIds) {
        const ids = [...new Set((mediaIds || []).filter(Boolean))];
        if (!ids.length) return;
        const rows = await db.prepare('SELECT media_id FROM blog_file_visibility WHERE media_id = ANY(?::text[])').all(ids);
        await queue(rows.map((r) => r.media_id));
    }

    /** blogId: a picture's own blog (domain/post-images.js); only that blog's open posts open it. A file has none. */
    async function kept(mediaId, visibility, { blogId = null } = {}) {
        const at = now();
        await db.prepare(`INSERT INTO blog_file_visibility (media_id, visibility, seq, updated_at, blog_id) VALUES (?, ?, 0, ?, ?)
            ON CONFLICT (media_id) DO UPDATE SET visibility = excluded.visibility, updated_at = excluded.updated_at,
            blog_id = COALESCE(blog_file_visibility.blog_id, excluded.blog_id)`).run(mediaId, visibility, at, blogId);
        // Asked once more after it is attached: the post may have changed while the file was read and kept.
        await queue([mediaId]);
    }

    /**
     * What the object should be now. A file: public while any open post has it as a file. A picture (its row names its
     * blog): public while an open public post of that blog has it, unlisted while only unlisted ones do, else private;
     * a post of another blog that attached the id by hand counts for nothing.
     */
    async function wanted(mediaId) {
        const own = await db.prepare('SELECT blog_id FROM blog_file_visibility WHERE media_id = ?').get(mediaId);
        const blogId = own && own.blog_id;
        const open = blogId
            ? await db.prepare(`SELECT p.visibility FROM blog_post_attachments a JOIN blog_posts p ON p.id = a.entity_id
                WHERE a.media_id = ? AND p.blog_id = ? AND p.state = 'published' AND p.visibility IN ('public', 'unlisted')`).all(mediaId, blogId)
            : await db.prepare(`SELECT 'public' AS visibility FROM blog_post_attachments a JOIN blog_posts p ON p.id = a.entity_id
                WHERE a.media_id = ? AND a.role = 'file' AND p.state = 'published' AND p.visibility IN ('public', 'unlisted') LIMIT 1`).all(mediaId);
        if (!open.length) return 'private';
        return open.some((r) => r.visibility === 'public') ? 'public' : 'unlisted';
    }

    async function one(row) {
        const want = await wanted(row.media_id);
        let outcome = 'done', error = null;
        if (row.visibility !== want) {
            if (!setVisibility) { outcome = 'retry'; error = 'Media is not configured'; }
            else {
                try { await setVisibility(row.media_id, want); }
                catch (err) { outcome = outcomeOf(err); error = String((err && (err.code || err.message)) || err).slice(0, 300); }
            }
        }
        const at = now();
        // An ask that came in while this one ran keeps its due time: the row is read again for it.
        if (outcome === 'retry') {
            const wait = BACKOFF_MS[Math.min(row.attempts, BACKOFF_MS.length - 1)];
            await db.prepare(`UPDATE blog_file_visibility SET attempts = attempts + 1, error = ?, lease_until = NULL, updated_at = ?,
                due_at = CASE WHEN seq = ? THEN ? ELSE due_at END WHERE media_id = ?`).run(error, at, row.seq, at + wait, row.media_id);
            log.warn(`[Blog] file ${row.media_id} not yet ${want} in Media (${error}); asking again in ${Math.round(wait / 1000)} s`);
        } else {
            const visibility = outcome === 'done' ? want : outcome === 'gone' ? 'gone' : row.visibility;
            await db.prepare(`UPDATE blog_file_visibility SET visibility = ?, attempts = 0, error = ?, lease_until = NULL, updated_at = ?,
                due_at = CASE WHEN seq = ? THEN NULL ELSE due_at END WHERE media_id = ?`).run(visibility, error, at, row.seq, row.media_id);
            if (outcome === 'refused') log.warn(`[Blog] Media will not make file ${row.media_id} ${want}: ${error}`);
        }
        return { mediaId: row.media_id, visibility: want, outcome };
    }

    async function claim(limit) {
        const at = now();
        return await db.prepare(`UPDATE blog_file_visibility SET lease_until = ? WHERE media_id IN (
                SELECT media_id FROM blog_file_visibility WHERE due_at IS NOT NULL AND due_at <= ? AND (lease_until IS NULL OR lease_until <= ?)
                ORDER BY due_at, media_id LIMIT ? FOR UPDATE SKIP LOCKED)
            RETURNING media_id, visibility, seq, attempts`).all(at + LEASE_MS, at, at, limit);
    }

    /** One pass over what is due. Never throws: a row that fails waits for its next turn. */
    async function run({ limit = BATCH } = {}) {
        const out = [];
        for (const row of await claim(limit)) {
            try { out.push(await one(row)); }
            catch (err) { log.warn(`[Blog] file visibility ${row.media_id}: ${err.message}`); }
        }
        return out;
    }

    /** After a commit that queued something: run soon, once at a time, without waiting for the next tick. */
    function kick() {
        if (!started) return;
        if (running) { again = true; return; }
        running = (async () => {
            try { do { again = false; await run(); } while (again); }
            catch (err) { log.warn(`[Blog] file visibility: ${err.message}`); }
            finally { running = null; }
        })();
    }

    /** For a page of an open post: which of its files a reader cannot open yet ('coming'), or that Media keeps closed. */
    async function stateOf(post, mediaIds) {
        const out = new Map();
        const ids = [...new Set((mediaIds || []).filter(Boolean))];
        if (!openPost(post) || !ids.length) return out;
        const rows = await db.prepare(`SELECT media_id, visibility, due_at FROM blog_file_visibility
            WHERE media_id = ANY(?::text[]) AND visibility IS DISTINCT FROM 'public'`).all(ids);
        for (const r of rows) if (r.visibility !== 'gone') out.set(r.media_id, r.due_at != null ? 'coming' : 'closed');
        return out;
    }

    return {
        visibilityFor, pictureVisibilityFor, queue, queuePost, requeue, kept, run, kick, stateOf, enabled: Boolean(setVisibility),
        start() { started = true; },
        stop() { started = false; return running || Promise.resolve(); },
    };
}

module.exports = { createFileVisibility, visibilityFor, pictureVisibilityFor, openPost, outcomeOf, BACKOFF_MS };
