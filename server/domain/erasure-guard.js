'use strict';

/**
 * Account erasure against attribution writes in flight (plan card 34, SRC-04). A write that names a person — a
 * publication receipt, the person who scheduled a publish — and that person's erasure take turns on one lock per person
 * (a transaction advisory lock), so neither can slip past the other:
 *
 *   the write first     the erasure waits for it to commit, then clears what it wrote (settle)
 *   the erasure first   the write waits, then finds the person recorded as erased and names nobody
 *
 * The record is a hash of the id (blog_erased_subjects, migrations/0021_erased_subjects.sql), never the id. Row locks
 * come before this lock everywhere (the post's row, then the person), so a publish and an erasure cannot deadlock.
 */
const crypto = require('crypto');

const LOCK = 'blog.account_erasure';
const LOCK_SQL = 'SELECT 1 AS x FROM (SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))) AS l';

const erasedKey = (subject) => crypto.createHash('sha256').update(`blog.erased:${subject}`).digest('hex');

/** In the caller's transaction: true when this person's account was erased here, so no write may name them. */
async function isErased(db, subject) {
    await db.value(LOCK_SQL, [LOCK, String(subject)]);
    return Boolean(await db.value('SELECT 1 AS x FROM blog_erased_subjects WHERE erased_key = $1', [erasedKey(String(subject))]));
}

/**
 * In the erasure transaction, last: take each person's lock (after any write that holds it commits), record them as
 * erased, and clear the names those writes committed. Returns how many rows lost a name.
 */
async function settle(t, subjects, now = Date.now()) {
    const people = [...new Set(subjects.map(String))].sort();
    for (const s of people) await t.value(LOCK_SQL, [LOCK, s]);
    for (const s of people) {
        await t.exec('INSERT INTO blog_erased_subjects (erased_key, erased_at) VALUES ($1, $2) ON CONFLICT (erased_key) DO NOTHING', [erasedKey(s), now]);
    }
    return (await t.exec('UPDATE blog_schedule_requesters SET scheduled_by = NULL WHERE scheduled_by = ANY($1::text[])', [people]))
        + (await t.exec('UPDATE blog_schedule_requesters SET acting_subject = NULL WHERE acting_subject = ANY($1::text[])', [people]))
        + (await t.exec('UPDATE blog_publication_receipts SET published_by = NULL WHERE published_by = ANY($1::text[])', [people]));
}

module.exports = { isErased, settle, erasedKey };
