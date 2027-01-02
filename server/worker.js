'use strict';
/**
 * Background work in the Blog process (openvibe-shared has no job runner; this is three timers):
 *
 *   scheduled publication   every BLOG_SCHEDULE_INTERVAL_MS: claim due jobs (leased, so two
 *                           processes never run the same job at once) and apply them; the effect
 *                           is idempotent, so a job re-run after a crash changes nothing
 *   media verification      at most once a minute between batches: ask OpenVibe.Media whether the
 *                           objects attached to published posts still exist; gone → the explicit
 *                           broken-asset state; an outage changes nothing (check_failed)
 *   file visibility      with each schedule tick: the files whose post was published or taken back are opened or
 *                           closed in Media (domain/file-visibility.js), asked again later while Media is slow
 *   telemetry retention     openvibe-sdk/telemetry startTelemetryRetention(): a minute after start, then once a day,
 *                           telemetry_samples rows older than 14 days are deleted (a redeploy never pushes it a day out)
 */
const { pruneTelemetry, startTelemetryRetention } = require('openvibe-sdk/telemetry');

const MEDIA_WINDOW_MS = 60_000;
// Blog's resolver can make two object reads (the second tenant on a missing object).
// Reserve both, even when only one is used, to keep the verification worker under 60 reads/min.
const MEDIA_OBJECTS_PER_WINDOW = 30;

function createWorker({ config, store, posts, media, outbox, log = console, files = null }) {
    let scheduleTimer = null;
    let mediaTimer = null;
    let retention = null;
    let running = false;
    let verifying = false;
    const completedChecks = [];
    const failedChecks = new Map();
    const clock = store.now || Date.now;

    async function scheduleTick() {
        if (running) return null;
        running = true;
        try {
            // Files first: a failing schedule must not keep a taken-back post's files open.
            if (files) await files.run();
            const summary = await posts.runScheduled(config.worker.id);
            if (summary.done.length || summary.failed.length) await outbox.kick();
            return summary;
        } catch (err) {
            log.error('[Blog] schedule tick failed:', err.message);
            return null;
        } finally { running = false; }
    }

    /** Read distinct published objects, oldest successful check first. A failed check retains its state and checked_at. */
    async function verifyMedia({ limit = MEDIA_OBJECTS_PER_WINDOW } = {}) {
        if (!media.enabled || verifying) return [];
        verifying = true;
        try {
            // Count from completion, conservatively including slow checks straddling a minute boundary.
            const cutoff = clock() - MEDIA_WINDOW_MS;
            while (completedChecks.length && completedChecks[0] <= cutoff) completedChecks.shift();
            const count = Math.min(Math.max(0, Math.floor(Number(limit) || 0)), MEDIA_OBJECTS_PER_WINDOW - completedChecks.length);
            if (!count) return [];
            // A failing object remains oldest by checked_at, but a wide outage must not starve other
            // objects. Reserve at least half a full batch for other items when failures fill its head.
            // Retry failed items oldest-attempt first; never change the persisted last-known verdict.
            for (const [id, at] of failedChecks) if (at <= clock() - 60 * MEDIA_WINDOW_MS) failedChecks.delete(id);
            const candidates = await store.db.prepare(`SELECT a.media_id, array_agg(DISTINCT a.entity_id ORDER BY a.entity_id) AS posts
                FROM blog_post_attachments a JOIN blog_posts p ON p.id = a.entity_id
                WHERE p.state = 'published' GROUP BY a.media_id
                ORDER BY MIN(COALESCE(a.checked_at, -1)), a.media_id LIMIT ?`).all(count + failedChecks.size);
            const oldest = candidates.slice(0, count);
            const failed = candidates.filter((r) => failedChecks.has(r.media_id));
            const other = candidates.filter((r) => !failedChecks.has(r.media_id));
            const retries = Math.min(failed.length, Math.max(count - other.length,
                Math.min(Math.max(1, Math.floor(count / 2)), oldest.filter((r) => failedChecks.has(r.media_id)).length)));
            failed.sort((a, b) => failedChecks.get(a.media_id) - failedChecks.get(b.media_id));
            const chosen = new Set([...failed.slice(0, retries), ...other.slice(0, count - retries)]);
            const rows = candidates.filter((r) => chosen.has(r));
            // A page-shaped set of distinct ids, in the client's shared four-read pool. Keep the
            // same conservative budget and result order; each settled result affects only its own id.
            const results = typeof media.resolveMany === 'function' ? await media.resolveMany(rows.map(row => row.media_id)) : null;
            const byPost = new Map();
            for (const [index, row] of rows.entries()) {
                let verdict;
                try {
                    const settled = results && results[index];
                    if (settled && settled.status === 'rejected') throw settled.reason;
                    const result = settled ? settled.value : await media.resolve(row.media_id);
                    // A held public answer during 429 must not renew checked_at or resurrect an
                    // attachment that is already broken; its persisted last verdict still stands.
                    if (result?.stale) verdict = { mediaId: row.media_id, outcome: 'check_failed', error: 'Media rate limited; kept last verdict' };
                    else if (result && result.exists === true) verdict = { mediaId: row.media_id, outcome: 'available' };
                    else if (result && result.exists === false && ['not_found', 'deleted', 'forbidden'].includes(result.reason || 'not_found')) {
                        verdict = { mediaId: row.media_id, outcome: 'broken', reason: result.reason || 'not_found' };
                    } else verdict = { mediaId: row.media_id, outcome: 'check_failed', error: 'resolver returned no verdict' };
                } catch (err) {
                    verdict = { mediaId: row.media_id, outcome: 'check_failed', error: String(err && err.message || err) };
                } finally {
                    completedChecks.push(clock());
                }
                // The pinned Publishing store updates all attachments of the same object, as verify did.
                if (verdict.outcome === 'available') await store.attachments.markAvailable(row.media_id);
                else if (verdict.outcome === 'broken') await store.attachments.markBroken(row.media_id, verdict.reason);
                if (verdict.outcome === 'check_failed') failedChecks.set(row.media_id, clock());
                else failedChecks.delete(row.media_id);
                for (const post of row.posts) {
                    if (!byPost.has(post)) byPost.set(post, []);
                    byPost.get(post).push(verdict);
                }
            }
            return [...byPost].map(([post, results]) => ({ post, results }));
        } finally { verifying = false; }
    }

    async function pruneSamples() {
        try { return await pruneTelemetry({ db: store.db, olderThanDays: 14 }); } catch (err) { log.warn('[Blog] telemetry retention failed:', err.message); return null; }
    }

    return {
        scheduleTick,
        pruneSamples,
        verifyMedia,
        start() {
            if (!config.worker.enabled) return;
            if (files) files.start();
            scheduleTimer = setInterval(scheduleTick, config.worker.intervalMs);
            scheduleTimer.unref();
            if (media.enabled) {
                mediaTimer = setInterval(() => verifyMedia().catch((err) => log.warn('[Blog] media verification failed:', err.message)), Math.min(config.media.verifyIntervalMs, MEDIA_WINDOW_MS));
                mediaTimer.unref();
            }
            retention = startTelemetryRetention({ db: store.db, log, olderThanDays: 14 });
            setTimeout(scheduleTick, 1000).unref();
        },
        async stop() { clearInterval(scheduleTimer); clearInterval(mediaTimer); if (files) await files.stop(); if (retention) await retention.stop(); },
    };
}

module.exports = { createWorker };
