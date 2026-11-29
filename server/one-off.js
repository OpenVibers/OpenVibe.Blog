'use strict';
/**
 * For one-off scripts that build the whole app (scripts/patch-notes.js): close the store, but never wait on it longer
 * than `ms`. A pool's end waits for every borrowed connection, and one never given back held a finished
 * --rewrite-recent open for an hour on 11-29 while the app's loops logged against the closed pool.
 *   await closeWithin(() => ctx.store.close(), 5000)  → 'closed' | 'timed out' | 'failed'
 */
async function closeWithin(close, ms = 5000) {
    let timer;
    const late = new Promise((ok) => { timer = setTimeout(() => ok('timed out'), ms); if (timer.unref) timer.unref(); });
    const done = Promise.resolve().then(close).then(() => 'closed', () => 'failed');
    try { return await Promise.race([done, late]); } finally { clearTimeout(timer); }
}

module.exports = { closeWithin };
