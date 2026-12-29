'use strict';
/**
 * The AI activity receipts table (PR 598, item 172) upgrades a database that main already migrated: main had 0016 to
 * 0028 applied when it was numbered (0028 is main's switched_off_is_internal, #762), so the receipts migration is 0029.
 * A duplicate number is refused before anything runs (the SDK's parse() throws "two migrations numbered NNNN"), and a
 * number below an applied one is refused on upgrade; either way Blog would not boot. Both ends are pinned by number,
 * so a later migration (0030 and on) leaves this test as it is.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createDb } = require('openvibe-sdk/db');
const { MIGRATIONS } = require('../server/db');
const { check, done } = require('./helpers/boot');

const OURS = /_ai_activity_receipts\.sql$/;
const MAIN_THROUGH = 28;   // the last migration on main when the receipts migration was numbered
const RECEIPTS_AT = 29;
const numberOf = (f) => Number(f.split('_')[0]);
const sqlThrough = (n) => fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql') && numberOf(f) <= n).sort();
const quiet = { log() {}, warn() {}, error() {} };

(async () => {
    await check('migration numbers are unique and the receipts migration comes after main\'s', () => {
        const files = fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort();
        const numbers = files.map((f) => f.split('_')[0]);
        assert.deepStrictEqual(numbers.filter((n, i) => numbers.indexOf(n) !== i), [], 'no number is used twice');
        const ours = files.filter((f) => OURS.test(f));
        assert.deepStrictEqual(ours.map(numberOf), [RECEIPTS_AT], 'one receipts migration, numbered 0029');
        assert.strictEqual(sqlThrough(RECEIPTS_AT).pop(), ours[0], 'the last one through 0029');
        assert.ok(sqlThrough(MAIN_THROUGH).some((f) => numberOf(f) === MAIN_THROUGH), 'main\'s last migration is there');
    });

    await check('a fresh database boots on the whole migrations directory, as Blog does at start', async () => {
        const db = createDb({ pglite: true, service: 'blog-fresh-test', log: quiet });
        try {
            const out = await db.migrate({ dir: MIGRATIONS, log: quiet });
            assert.ok(out.applied.some((m) => m.name === 'ai_activity_receipts'), 'the receipts migration is applied');
            assert.ok(out.applied.some((m) => m.name === 'switched_off_is_internal'), 'main\'s 0028 is applied');
        } finally {
            await db.close();
        }
    });

    await check('a database at main\'s migrations upgrades: the receipts table arrives, a second boot applies nothing', async () => {
        const mainDir = fs.mkdtempSync(path.join(os.tmpdir(), 'blog-main-migrations-'));
        const nextDir = fs.mkdtempSync(path.join(os.tmpdir(), 'blog-receipts-migrations-'));
        for (const f of sqlThrough(MAIN_THROUGH)) fs.copyFileSync(path.join(MIGRATIONS, f), path.join(mainDir, f));
        for (const f of sqlThrough(RECEIPTS_AT)) fs.copyFileSync(path.join(MIGRATIONS, f), path.join(nextDir, f));
        const db = createDb({ pglite: true, service: 'blog-upgrade-test', log: quiet });
        try {
            await db.migrate({ dir: mainDir, log: quiet });
            const out = await db.migrate({ dir: nextDir, log: quiet });
            assert.deepStrictEqual(out.applied.map((m) => m.name), ['ai_activity_receipts'], 'only the receipts migration is new');
            await db.query('INSERT INTO ai_activity_receipts (post_id, event_id, created_at) VALUES ($1, $2, $3)', ['p_1', 'evt_1', 1]);
            await assert.rejects(db.query('INSERT INTO ai_activity_receipts (post_id, created_at) VALUES ($1, $2)', ['p_1', 2]), 'one receipt per post');
            const row = await db.maybe('SELECT post_id, event_id FROM ai_activity_receipts WHERE post_id = $1', ['p_1']);
            assert.deepStrictEqual({ ...row }, { post_id: 'p_1', event_id: 'evt_1' });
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
