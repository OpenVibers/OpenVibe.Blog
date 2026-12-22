'use strict';
/**
 * The desk review retry columns (PR 534) upgrade a database that main already migrated: main has 0016 (short links) and
 * 0018 (publication receipts) applied, so the review migration needs its own number after them. A duplicate number is
 * refused before anything runs, and a number below an applied one is refused on upgrade; either way Blog would not boot.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createDb } = require('openvibe-sdk/db');
const { MIGRATIONS } = require('../server/db');
const { check, done } = require('./helpers/boot');

const OURS = /_desk_review_retries\.sql$/;
const quiet = { log() {}, warn() {}, error() {} };

(async () => {
    await check('migration numbers are unique and the review migration comes after every other one', () => {
        const files = fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort();
        const numbers = files.map((f) => f.split('_')[0]);
        assert.deepStrictEqual(numbers.filter((n, i) => numbers.indexOf(n) !== i), [], 'no number is used twice');
        const ours = files.find((f) => OURS.test(f));
        assert.ok(ours, 'the review migration exists');
        assert.strictEqual(files[files.length - 1], ours, `numbered after ${files.filter((f) => !OURS.test(f)).pop()}`);
    });

    await check('a database at main\'s migrations upgrades: the columns arrive with their defaults on existing digests', async () => {
        const mainDir = fs.mkdtempSync(path.join(os.tmpdir(), 'blog-main-migrations-'));
        for (const f of fs.readdirSync(MIGRATIONS)) if (f.endsWith('.sql') && !OURS.test(f)) fs.copyFileSync(path.join(MIGRATIONS, f), path.join(mainDir, f));
        const db = createDb({ pglite: true, service: 'blog-upgrade-test', log: quiet });
        try {
            await db.migrate({ dir: mainDir, log: quiet });
            await db.query(`INSERT INTO blog_desk_posts (id, desk, slug, status, period_from, period_to, created_at, published_at, updated_at)
                VALUES ('dp_1', 'news', '2026-10-14', 'published', 1, 2, 3, 3, 3)`);
            const out = await db.migrate({ dir: MIGRATIONS, log: quiet });
            assert.deepStrictEqual(out.applied.map((m) => m.name), ['desk_review_retries'], 'only the review migration is new');
            const row = await db.maybe('SELECT review_failures, review_not_before, review_claim_id FROM blog_desk_posts WHERE id = $1', ['dp_1']);
            assert.deepStrictEqual({ ...row, review_not_before: Number(row.review_not_before) }, { review_failures: 0, review_not_before: 0, review_claim_id: null });
            const again = await db.migrate({ dir: MIGRATIONS, log: quiet });
            assert.deepStrictEqual(again.applied, [], 'a second boot applies nothing');
        } finally {
            await db.close();
            fs.rmSync(mainDir, { recursive: true, force: true });
        }
    });

    done();
})();
