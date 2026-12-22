#!/usr/bin/env node
/**
 * Runs every test/*.test.js in its own process and fails if any fails. They use temp PostgreSQL
 * databases (PGlite) and in-process mocks of OpenVibe.Network, Community, Media and Events; none needs the
 * network or a running site.
 *
 *   npm test                 # everything
 *   npm test -- schedule     # only files whose name contains one of the words
 *   npm test -- --strict     # a skipped test fails the run too
 *
 * A test that cannot run something here prints `<label>: skipped (<why>)`: that file is listed with
 * ○ and not counted as passed (openvibe-shared/test-runner).
 */
'use strict';
const { run } = require('openvibe-shared/test-runner');

// VERBOSE=1 also prints every file's output, then the summary again.
// 12-18 (speed audit): no `parallel: 1` pin. It was kept from the old runner ("one at a time as before") and made the
// forge run all 92 files back to back (14.5 min, the sum of the files). Each file has its own PGlite and its own free
// port, so the shared runner's default (min(4, cpus-1), or the forge's OV_TEST_PARALLEL) runs them safely side by side.
// 120 s a file (was 60): side by side on a busy runner the slowest (security-*, patch-notes: ~37 s alone) stretch.
run({ dir: __dirname, timeoutMs: 120000, pad: 34 }).then((r) => {
    if (process.env.VERBOSE) {
        for (const t of r.results) console.log(`\n── ${t.file} ──\n${t.output.trimEnd()}`);
        console.log(`\n${r.summary}`);
    }
    process.exit(r.exitCode);
}, (err) => { console.error(err); process.exit(1); });
