'use strict';
/**
 * The desk review retry columns (PR 534) upgrade a database that main already migrated: main had 0016 to 0025 applied
 * when it was written (0025 is main's schedule_acting_subject), so the review migration is 0026. A duplicate number is refused before anything runs, and a number
 * below an applied one is refused on upgrade; either way Blog would not boot. Both ends are pinned by number, so a later
 * migration (0027 and on) leaves this test as it is.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createDb } = require('openvibe-sdk/db');
const { MIGRATIONS } = require('../server/db');
const { check, done } = require('./helpers/boot');

const OURS = /_desk_review_retries\.sql$/;
const MAIN_THROUGH = 25;   // the last migration on main when the review migration was numbered
const REVIEW_AT = 26;
const numberOf = (f) => Number(f.split('_')[0]);
const sqlThrough = (n) => fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql') && numberOf(f) <= n).sort();
const quiet = { log() {}, warn() {}, error() {} };

(async () => {
    await check('migration numbers are unique and the review migration comes after main\'s', () => {
        const files = fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort();
        const numbers = files.map((f) => f.split('_')[0]);
        assert.deepStrictEqual(numbers.filter((n, i) => numbers.indexOf(n) !== i), [], 'no number is used twice');
        const ours = files.filter((f) => OURS.test(f));
        assert.deepStrictEqual(ours.map(numberOf), [REVIEW_AT], 'one review migration, numbered 0026');
        assert.strictEqual(sqlThrough(REVIEW_AT).pop(), ours[0], 'the last one through 0026');
        assert.ok(sqlThrough(MAIN_THROUGH).some((f) => numberOf(f) === MAIN_THROUGH), 'main\'s last migration is there');
    });

    await check('a database at main\'s migrations upgrades: the columns arrive with their defaults on existing digests', async () => {
        const mainDir = fs.mkdtempSync(path.join(os.tmpdir(), 'blog-main-migrations-'));
        const nextDir = fs.mkdtempSync(path.join(os.tmpdir(), 'blog-review-migrations-'));
        for (const f of sqlThrough(MAIN_THROUGH)) fs.copyFileSync(path.join(MIGRATIONS, f), path.join(mainDir, f));
        for (const f of sqlThrough(REVIEW_AT)) fs.copyFileSync(path.join(MIGRATIONS, f), path.join(nextDir, f));
        const db = createDb({ pglite: true, service: 'blog-upgrade-test', log: quiet });
        try {
            await db.migrate({ dir: mainDir, log: quiet });
            await db.query(`INSERT INTO blog_desk_posts (id, desk, slug, status, period_from, period_to, created_at, published_at, updated_at)
                VALUES ('dp_1', 'news', '2026-10-14', 'published', 1, 2, 3, 3, 3)`);
            const out = await db.migrate({ dir: nextDir, log: quiet });
            assert.deepStrictEqual(out.applied.map((m) => m.name), ['desk_review_retries'], 'only the review migration is new');
            const row = await db.maybe('SELECT review_failures, review_not_before, review_claim_id, review_round FROM blog_desk_posts WHERE id = $1', ['dp_1']);
            assert.deepStrictEqual({ ...row, review_not_before: Number(row.review_not_before) }, { review_failures: 0, review_not_before: 0, review_claim_id: null, review_round: 0 });
            const again = await db.migrate({ dir: nextDir, log: quiet });
            assert.deepStrictEqual(again.applied, [], 'a second boot applies nothing');
        } finally {
            await db.close();
            fs.rmSync(mainDir, { recursive: true, force: true });
            fs.rmSync(nextDir, { recursive: true, force: true });
        }
    });

    done();
})();
