'use strict';

/**
 * Account export and deletion → Blog (ADR-033; openvibe-sdk/account-data). What Blog holds about a person:
 *
 *   their own, deleted       drafts, the display-name cache (subject_projections) and their blog memberships
 *   their member blog        when no other owner runs it (even if they were demoted or removed after the last other
 *                            owner was deleted): every post in it is removed the way its owner would remove it
 *                            (posts.remove, acting as them: unpublished, out of Search and the feeds), then the blog is
 *                            suspended, loses its title, description and owner (the handle stays reserved). When
 *                            another owner runs it, it stays open and goes to the oldest remaining owner; a founderless
 *                            blog closes the same way when its last owner is deleted
 *   posts elsewhere          stay, made authorless: author_subject becomes 'deleted' (an official post a staff member
 *                            wrote stays published); added_by and purged_by become NULL; revisions and citations are
 *                            append-only, so only inside the erasure transaction (blog.account_erasure,
 *                            migrations/0002_account_erasure.sql) may a revision's author become NULL (and their id
 *                            leave meta.authorship.authors) or a citation's attached_by become NULL
 *   kept                     post reviews: a person's approval is what lets reviewed text stay published
 *                            (openvibe-publishing/authorship), counted as retained
 *
 * The changelog tables hold commit subjects and git authors, never an account; they are not touched.
 */
const { createAccountData, TOPICS } = require('openvibe-sdk/account-data');
const erasureGuard = require('./erasure-guard');

const anonymize = { anonymize: {} };

const TABLES = [
    { table: 'blog_post_drafts', subject: 'owner', file: 'drafts.json', columns: ['entity_id', 'base_revision', 'content', 'fields', 'created_at', 'updated_at'] },
    { table: 'subject_projections', subject: 'subject', file: 'profile.json', order: 'subject' },
    { table: 'blog_memberships', subject: 'added_by', file: null, erase: anonymize },
    { table: 'blog_post_revision_purges', subject: 'purged_by', file: null, erase: anonymize },
    { table: 'blog_post_citation_purges', subject: 'purged_by', file: null, erase: anonymize },
    // Remove staff attribution without breaking a still-public shortcut.
    { table: 'blog_short_links', subject: 'created_by', file: 'short-links.json', columns: ['slug', 'post_id', 'created_at'], order: 'created_at', erase: anonymize },
    // Blog keys (11-29): the export lists them by name and start, never the hash; deletion removes them, so a deleted
    // account's bots stop at once.
    // Feed your blog (12-13): what a person fed a blog, with the post it went into; deletion removes it.
    { table: 'blog_notes', subject: 'subject', file: 'notes.json', columns: ['id', 'blog_id', 'via', 'source', 'kind', 'body', 'created_at', 'used_post_id', 'used_at'], order: 'created_at' },
    { table: 'blog_api_keys', subject: 'subject', file: 'keys.json', columns: ['id', 'label', 'prefix', 'ai', 'created_at', 'last_used_at', 'revoked_at'], order: 'created_at' },
    // Publication receipts (SRC-04): who published which revision; deletion clears the name and keeps the receipt.
    { table: 'blog_publication_receipts', subject: 'published_by', file: 'publications.json', columns: ['post_id', 'revision', 'url', 'visibility', 'published_at'], order: 'published_at', erase: anonymize },
    // Who scheduled a publish, and whom a service scheduled it for (SRC-04): deletion clears both; the row stays, so the
    // job is refused when due (posts.scheduleStillAllowed). Writes still in flight are settled at the end of the
    // erasure (erasure-guard, extraErase).
    { table: 'blog_schedule_requesters', subject: 'scheduled_by', file: null, erase: anonymize },
    { table: 'blog_schedule_requesters', subject: 'acting_subject', file: null, erase: anonymize },
    { table: 'blog_post_reviews', subject: 'reviewer', file: 'reviews.json', columns: ['entity_id', 'revision', 'decision', 'note', 'reviewed_at'], order: 'reviewed_at', erase: { keep: 'a person\'s approval is what lets reviewed text stay published' } },
];


/** The sharing system's rows (openvibe-sdk/share): jsonb subjects, so the SDK's table map cannot name them. */
async function shareExport(db, subject) {
    const owned = await db.many("SELECT * FROM shares WHERE service = $1 AND owner_subject->>'id' = $2", ['blog', subject]);
    const member = await db.many("SELECT * FROM share_members WHERE service = $1 AND subject->>'id' = $2", ['blog', subject]);
    const asked = await db.many("SELECT * FROM share_access_requests WHERE service = $1 AND subject->>'id' = $2", ['blog', subject]);
    return owned.length || member.length || asked.length ? [{ name: 'shares.json', content: { owned, member_of: member, requests: asked } }] : [];
}
async function shareErase(t, subjects) {
    for (const subject of subjects) {
        await t.exec("DELETE FROM share_members WHERE service = $1 AND subject->>'id' = $2", ['blog', subject]);
        await t.exec("DELETE FROM share_access_requests WHERE service = $1 AND subject->>'id' = $2", ['blog', subject]);
        await t.exec("DELETE FROM share_transfers WHERE service = $1 AND (from_subject->>'id' = $2 OR to_subject->>'id' = $2)", ['blog', subject]);
        await t.exec("DELETE FROM shares WHERE service = $1 AND owner_subject->>'id' = $2", ['blog', subject]);
    }
}

async function extraExport(db, subject) {
    const files = [];
    const blogs = await db.many('SELECT id, kind, handle, title, description, theme, language, status, created_at FROM blogs WHERE owner_subject = $1', [subject]);
    if (blogs.length) files.push({ name: 'blogs.json', content: blogs });
    const memberships = await db.many('SELECT blog_id, role, created_at, updated_at FROM blog_memberships WHERE subject = $1 ORDER BY created_at DESC', [subject]);
    if (memberships.length) files.push({ name: 'memberships.json', content: memberships });
    const posts = await db.many(`SELECT id, blog_id, slug, state, visibility, series_id, published_revision, first_published_at, published_at, created_at, updated_at, deleted_at
        FROM blog_posts WHERE author_subject = $1 ORDER BY created_at DESC LIMIT 5000`, [subject]);
    if (posts.length) files.push({ name: 'posts.json', content: posts });
    const revisions = await db.many(`SELECT entity_id, number, kind, content, fields, message, created_at FROM blog_post_revisions
        WHERE author = $1 ORDER BY created_at DESC LIMIT 5000`, [subject]);
    if (revisions.length) files.push({ name: 'revisions.json', content: revisions });
    files.push(...await shareExport(db, subject));
    return files;
}

/** A unique index refused the write (PostgreSQL 23505). */
function uniqueViolation(err) {
    return Boolean(err) && (err.code || (err.cause && err.cause.code)) === '23505';
}

/** The account-data handle over Blog's database and posts (posts.remove for the person's own blog). */
function create({ db, posts, log = console } = {}) {
    async function extraErase(t, subjects, counts) {
        await shareErase(t, subjects);
        // A member blog that names them as its founder (owner_subject), or one with no founder that they own. It stays open
        // only while an owner who is not being deleted runs it (blog_memberships): it goes to the oldest such owner, and
        // their own posts there are left authorless like posts elsewhere. A blog left with no such owner closes, whether
        // or not they still own it themselves (demoted or removed after the last other owner was deleted): nobody could
        // manage it, and VIP refuses its members-only posts, so it must not stay open naming nobody.
        // Every member blog they own is locked, also one another person founded: an erasure of a co-owner that runs
        // beside this one, or an owner's membership change (blogs.setMember, removeMember), waits on the blog's row and
        // then reads what this one committed, instead of deciding on owners that are gone (a blog handed to a deleted
        // account, or left open with no owner).
        const own = (await t.many(`SELECT id, owner_subject FROM blogs b WHERE kind = 'member' AND (owner_subject = ANY($1::text[])
            OR EXISTS (SELECT 1 FROM blog_memberships m WHERE m.blog_id = b.id AND m.role = 'owner' AND m.subject = ANY($1::text[])))
            ORDER BY id FOR UPDATE`, [subjects])).filter((b) => !b.owner_subject || subjects.includes(b.owner_subject));
        const closing = [];
        const now = Date.now();
        for (const blog of own) {
            const owners = await t.many(`SELECT subject, NOT EXISTS (SELECT 1 FROM blogs b WHERE b.kind = 'member' AND b.owner_subject = m.subject) AS free
                FROM blog_memberships m WHERE m.blog_id = $1 AND m.role = 'owner' ORDER BY m.created_at, m.subject FOR UPDATE OF m`, [blog.id]);
            const others = owners.filter((o) => !subjects.includes(o.subject));
            if (!others.length) {
                // Closed as its owner would close it: by the founder, else by the deleted owner of a founderless blog.
                const actor = blog.owner_subject || owners.find((o) => subjects.includes(o.subject)).subject;
                // posts.remove asks for a role that may delete every post; one who was demoted or removed gets the owner
                // membership back for this, and loses it with the rest of theirs below, in this same transaction.
                if (!owners.some((o) => o.subject === actor)) {
                    await t.exec(`INSERT INTO blog_memberships (blog_id, subject, role, added_by, created_at, updated_at) VALUES ($1, $2, 'owner', NULL, $3, $3)
                        ON CONFLICT (blog_id, subject) DO UPDATE SET role = 'owner', updated_at = excluded.updated_at`, [blog.id, actor, now]);
                }
                closing.push({ ...blog, actor });
                continue;
            }
            if (!blog.owner_subject) continue;   // founderless and still run by another owner: nothing names them here
            // One member blog per owner_subject (blogs_owner): an owner who already has their own blog runs this one
            // through their membership, and the blog keeps no founder. `free` can be stale (that owner creating their own
            // blog commits first): the index refuses the move in a savepoint, and the next owner, or nobody, is tried.
            let moved = 0;
            for (const heir of others.filter((o) => o.free)) {
                try {
                    moved = await t.tx((s) => s.exec('UPDATE blogs SET owner_subject = $2, updated_at = $3 WHERE id = $1', [blog.id, heir.subject, now]));
                    break;
                } catch (err) {
                    if (!uniqueViolation(err)) throw err;
                }
            }
            if (!moved) moved = await t.exec('UPDATE blogs SET owner_subject = NULL, updated_at = $2 WHERE id = $1', [blog.id, now]);
            counts.add(counts.retained, 'blogs', moved);
        }
        for (const blog of closing) {
            const viewer = { kind: 'user', subject: blog.actor, staff: false };
            const live = await t.many("SELECT id FROM blog_posts WHERE blog_id = $1 AND state <> 'deleted' ORDER BY created_at", [blog.id]);
            for (const p of live) await posts.remove(viewer, await posts.get(p.id));
            counts.add(counts.erased, 'blog_posts', live.length);
        }
        if (closing.length) {
            counts.add(counts.retained, 'blogs', await t.exec(`UPDATE blogs SET status = 'suspended', owner_subject = NULL, title = 'Deleted blog', description = NULL, updated_at = $2
                WHERE id = ANY($1::text[])`, [closing.map((b) => b.id), now]));
        }
        counts.add(counts.erased, 'blog_memberships', await t.exec('DELETE FROM blog_memberships WHERE subject = ANY($1::text[])', [subjects]));
        counts.add(counts.retained, 'tombstones', await t.exec("UPDATE blog_posts SET author_subject = 'deleted' WHERE author_subject = ANY($1::text[])", [subjects]));
        // Only this transaction may take a person's id out of the append-only rows; the setting ends with it.
        await t.value("SELECT set_config('blog.account_erasure', 'on', true)");
        counts.add(counts.retained, 'tombstones', await t.exec('UPDATE blog_post_revisions SET author = NULL WHERE author = ANY($1::text[])', [subjects]));
        counts.add(counts.retained, 'tombstones', await t.exec(`UPDATE blog_post_revisions
            SET meta = jsonb_set(meta, '{authorship,authors}', COALESCE((SELECT jsonb_agg(a) FROM jsonb_array_elements(meta->'authorship'->'authors') a
                WHERE NOT ((a #>> '{}') = ANY($1::text[]))), '[]'::jsonb))
            WHERE jsonb_typeof(meta->'authorship'->'authors') = 'array' AND (meta->'authorship'->'authors') ?| $1::text[]`, [subjects]));
        counts.add(counts.retained, 'tombstones', await t.exec('UPDATE blog_post_citations SET attached_by = NULL WHERE attached_by = ANY($1::text[])', [subjects]));
        await t.value("SELECT set_config('blog.account_erasure', 'off', true)");
        // Last: a publish or schedule that was naming them commits first and is cleared here; one that comes later finds
        // them erased and names nobody (erasure-guard).
        counts.add(counts.retained, 'tombstones', await erasureGuard.settle(t, subjects));
    }
    return createAccountData({
        db, service: 'blog', tables: TABLES, extraExport, extraErase, log,
        note: 'Your own blog\'s posts are deleted and the blog closed, unless another owner runs it. Posts you wrote on other blogs stay without your name.',
    });
}

module.exports = { create, TABLES, TOPICS };
