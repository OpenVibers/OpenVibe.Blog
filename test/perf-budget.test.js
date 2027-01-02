'use strict';
// Size budgets for openvibe.blog's home page (roadmap WS-T task 1, openvibe-shared/perf-budget): the server as
// it runs (a fresh database), measured without a browser. Budgets sit a little above the 2026-09-26
// measurement; raising one is a decision to state in the commit.
//   node test/perf-budget.test.js
const assert = require('assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { measure, check, format } = require('openvibe-shared/perf-budget');

// 2026-09-29: the home opens with the showcase hero and features (six inline ring icons) and links the cached
// /shared/showcase.css: measured html 26.2 KB (6.8 br), css 15.9 KB (4.0 br). Raised as a decision.
// 2026-11-08: openvibe-shared v4.152.0; CI measured JS 356.6 KB raw / 85.0 KB brotli.
// 2026-11-06: openvibe-shared v4.118.0; CI measured JS 340.4 KB raw / 81.5 KB brotli.
const BUDGETS = {
    htmlRawKB: 58.5, // 58.5 openvibe-shared v4.529.0 (2026-12-26: measured 58.2, raised by pin-bump from 57); 57 openvibe-shared v4.492.0 (2026-12-23: measured 56.8, raised by pin-bump from 56); 56 openvibe-shared v4.479.0 (2026-12-21: measured 55.6, raised by pin-bump from 52.7); 52.7 (2026-12-17, Blog #552: measured 52.7 after the signed-out Write sign-in nav); 52.5 (2026-12-17: measured 52.4 after the three footer developer links); 52 openvibe-shared v4.422.0 (2026-12-13: measured 51.6, raised by pin-bump from 48.5); 48.5 openvibe-shared v4.405.0 (2026-12-11: measured 48.5, raised by pin-bump from 47.5); 47.5 openvibe-shared v4.391.0 (2026-12-10: measured 47.5, raised by pin-bump from 47); 47 openvibe-shared v4.345.0 (2026-11-28: measured 46.6, raised by pin-bump from 46.5); 46.5 openvibe-shared v4.336.0 (2026-11-21: measured 46.3, raised by pin-bump from 45.5); 2026-11-11: openvibe-shared 4.190.0 (the site name's dropdown, the footer's online strip, the balances pill); 43.3: measured 41.3 with openvibe-shared 4.161.0, plus room for 4.162.0–4.163.0, 2026-11-09
    htmlBrotliKB: 12, // 12 openvibe-shared v4.529.0 (2026-12-26: measured 11.7, raised by pin-bump from 11.5); 11.5 openvibe-shared v4.479.0 (2026-12-21: measured 11.3, raised by pin-bump from 11); 11 openvibe-shared v4.422.0 (2026-12-13: measured 10.8, raised by pin-bump from 10.5); 2026-11-11: openvibe-shared 4.190.0 (the site name's dropdown, the footer's online strip, the balances pill); 9.2 with the short home (2026-10-30: the pick blocks' chips and the folds' scripts); 8.2 (2026-10-22 the richer home); 4.5
    jsFiles: 7, // 7 openvibe-shared v4.583.0 (2026-12-30: measured 7, raised by pin-bump from 6); 6 openvibe-shared v4.576.0 (2026-12-29: measured 6, raised by pin-bump from 5); 5 (theme-loader, web-runtime, navbar, footer, boost: openvibe-shared/shell adds web-runtime, 2026-10-04)
    jsRawKB: 394.5, // 394.5: measured 394.1 with openvibe-shared 4.197.0 (2026-11-10: the menu's row of places, the You tab's row, the Sign in mark, the tooltip); 2026-11-11: openvibe-shared 4.190.0 (the site name's dropdown, the footer's online strip, the balances pill); 376.4: measured 376.3 KB raw with openvibe-shared 4.186.0 (2026-11-10: the mark's Working and Thinking states, the Dock and the menu as one sheet, bare controls styled by the loader); 375.4: measured 375.3 with Shared 4.184.0; server-nav hydration marker and atomic replacement, 2026-11-10
    jsBrotliKB: 94, // 2026-11-11: openvibe-shared 4.190.0 (the site name's dropdown, the footer's online strip, the balances pill); 89.8: measured 89.7 KB brotli with openvibe-shared 4.186.0 (2026-11-10: the mark's Working and Thinking states, the Dock and the menu as one sheet, bare controls styled by the loader); 89.5: measured 87.5 with openvibe-shared 4.163.0, plus room for 4.162.0–4.163.0, 2026-11-09
    cssFiles: 6, // 6 openvibe-shared v4.576.0 (2026-12-29: measured 6, raised by pin-bump from 4); 4 openvibe-shared v4.547.0 (2026-12-27: measured 4, raised by pin-bump from 3); 3 the devblog look's devblog.css (2026-11-28); 2; 1
    // 2026-12-23: openvibe-shared 4.500.0 (titles made by hand, devblog.css) measures 89.3 KB raw, 17.2 KB compressed: 89 to 90.
    // 2026-12-24: openvibe-shared 4.505.0 (titles made by hand come alive on a post's page, devblog.css +1.4 KB) measures 90.2 KB raw, 17.4 KB compressed: 90 to 90.5.
    cssRawKB: 133, // 133: measured 132.5 with openvibe-shared v4.608.0 (2027-01-02, as the line below); 132.5 openvibe-shared v4.603.0 (2027-01-02: measured 132.1, raised by pin-bump from 132); 132 openvibe-shared v4.600.0 (2027-01-01: measured 132, raised by pin-bump from 131.5); 131.5 Blog #778 the home's cards as blocks of the fold, their first-visit place per width (2026-12-30: measured 131.1); 131 openvibe-shared v4.576.0 (2026-12-29: measured 130.6, raised by pin-bump from 121.5); 121.5 openvibe-shared v4.561.0 (2026-12-28: measured 121.2, raised by pin-bump from 121); 121 openvibe-shared v4.559.0 (2026-12-28: measured 121, raised by pin-bump from 119.5); 119.5 openvibe-shared v4.554.0 (2026-12-27: measured 119.4, raised by pin-bump from 119); 119 openvibe-shared v4.549.0 (2026-12-27: measured 118.9, raised by pin-bump from 118.5); 118.5 openvibe-shared v4.547.0 (2026-12-27: measured 118.2, raised by pin-bump from 92); 92 views on every post (2026-12-26: measured 91.6, the count's dot and chip rules); 91.5 openvibe-shared v4.518.0 (2026-12-25: measured 91.3, raised by pin-bump from 91); 91 openvibe-shared v4.515.0 (2026-12-24: measured 91, raised by pin-bump from 90.5); 90 openvibe-shared v4.500.0 (measured 89.3); 89 openvibe-shared v4.494.0 (2026-12-23: measured 88.9, raised by pin-bump from 87.7); 87.7 12-22, Blog #588 bold list lead-ins on phones (measured 87.6); 87.5 12-21, plan 133 devblog parts follow a light theme (measured 87.3); 86 openvibe-shared v4.472.0 (2026-12-19: measured 85.9, raised by pin-bump from 85.8); 85.8 12-18, Blog #563 devblog quote cards (measured 85.8 on the PR's CI); 84.5 12-18, Blog #555 inline citation 44px targets (measured 84.5 after main's 84.1 archive controls); 84.1 12-17, Blog #556 real archive 44px controls (measured after CSS additions); 83.6 12-17, Blog #550 mobile Sign in to write (measured 83.6 in CI); 83.5 UI notes 1216 (2026-12-16: measured 83.1 with softer .disclosure rule, raised from 83); 83 2026-12-16: measured 82.9 with the digest’s how-it-was-made details (#239); 82.5 UI notes 1216 (2026-12-16: measured 82.4, raised from 82); 82 openvibe-shared v4.433.0 (2026-12-14: measured 81.7, raised by pin-bump from 81.5); 81.5 Feed your blog's panel (2026-12-13: measured 81.2); 80 openvibe-shared v4.412.0 (2026-12-12: measured 79.8, raised by pin-bump from 79); 79 the API guide styles (2026-11-29: measured 78.7); 78 the devblog look (2026-11-28: measured 77.6 with devblog.css); 69.5 no-text-arrows-1123 (2026-11-23: measured 69, the breadcrumbs' drawn chevron); 68.5 openvibe-shared v4.291.0 (2026-11-17: measured 68.3, raised by pin-bump from 61.5); 61.5 openvibe-shared v4.284.0 (2026-11-16: measured 61.1, raised by pin-bump from 61); 61 openvibe-shared v4.256.0 (2026-11-14: measured 60.7, raised by pin-bump from 59.5); 59.5 openvibe-shared v4.248.0 (2026-11-14: measured 59.5, raised by pin-bump from 57.5); 57.5 openvibe-shared v4.228.0 (2026-11-12: measured 57.1, raised by pin-bump from 54.5); 54.5: measured 49.5 with openvibe-shared 4.161.0, plus room for 4.162.0–4.163.0, 2026-11-09
    cssBrotliKB: 25.8, // 25.8: measured 25.6 with openvibe-shared v4.608.0 (2027-01-02: the firm boxes and switches, our own number field, covers in view); 25.5 openvibe-shared v4.576.0 (2026-12-29: measured 25.2, raised by pin-bump from 23); 23 openvibe-shared v4.549.0 (2026-12-27: measured 22.6, raised by pin-bump from 22.5); 22.5 openvibe-shared v4.547.0 (2026-12-27: measured 22.5, raised by pin-bump from 18); 18 views on every post (2026-12-26: measured 17.6); 17.5 openvibe-shared v4.494.0 (2026-12-23: measured 17.1, raised by pin-bump from 17); 17 openvibe-contracts v0.490.0 (2026-12-23: measured 16.9, raised by pin-bump from 16.8); 16.8 12-21, plan 133 devblog parts follow a light theme (measured 16.7); 16.4 12-18, Blog #563 devblog quote cards (measured 16.4); 16.1 12-18, Blog #555 inline citation 44px targets (measured 16.1 after main's 84.1 controls); 16 UI notes 1216 (2026-12-16: measured 15.6, raised from 15.5); 15.5 openvibe-shared v4.412.0 (2026-12-12: measured 15.1, raised by pin-bump from 15); 15 the devblog look (2026-11-28: measured 14.7 with devblog.css); 13 openvibe-shared v4.345.0 (2026-11-28: measured 12.6, raised by pin-bump from 12.5); 12.5 openvibe-shared v4.291.0 (2026-11-17: measured 12.3, raised by pin-bump from 11.5); 11.5 openvibe-shared v4.284.0 (2026-11-16: measured 11.1, raised by pin-bump from 11); 11 openvibe-shared v4.248.0 (2026-11-14: measured 10.9, raised by pin-bump from 10.4); 10.1 with the post pages' reading layout (2026-10-30); 9.2 with the short home (2026-10-30: the pick block's and the fold's own rules); 7.3 openvibe-shared 4.26.1 (hero visual); 6.2 (2026-10-26, Shared 4.13's home kit); 5.1 (2026-10-22); 1.4
    externalFiles: 1,   // 0
};

const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

(async () => {
    // A database of its own (not the shared dev PGlite in data/pglite, and not whatever the caller's
    // DATABASE_URL names), so the measurement is the server on a fresh database and the run leaves nothing.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ov-budget-'));
    const pgliteDir = path.join(dir, 'pglite');
    const port = await freePort();
    const child = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'index.js')], {
        cwd: path.join(__dirname, '..'),
        env: {
            ...process.env, PORT: String(port), HOST: '127.0.0.1', NODE_ENV: 'test',
            DATABASE_URL: '', DATABASE_DIRECT_URL: '', VALKEY_URL: '', BLOG_PGLITE_DIR: pgliteDir,
        },
        stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
    const base = `http://127.0.0.1:${port}`;
    try {
        let up = false;
        // 45 s, not 15 (12-18: a loaded forge runner took longer than 15 s to boot the server with PGlite: a red with no bug)
        for (let i = 0; i < 450 && !up; i++) {
            up = await fetch(`${base}/api/health`).then((r) => r.ok).catch(() => false);
            if (!up) await new Promise((r) => setTimeout(r, 100));
        }
        assert.ok(up, `the server did not start:\n${stderr}`);
        assert.ok(fs.existsSync(pgliteDir), 'the server did not use the isolated database (BLOG_PGLITE_DIR)');
        const home = await fetch(`${base}/`).then((r) => r.text());
        const footer = (home.match(/<footer[^>]*id="ov-footer"[\s\S]*?<\/footer>/) || [''])[0];
        assert.ok(footer, 'the rendered home has footer#ov-footer');
        for (const href of ['/openapi.json', '/llms.txt', '/llms-full.txt']) {
            assert.ok(footer.includes(`href="${href}"`), `rendered Blog footer#ov-footer is missing ${href}`);
        }
        const m = await measure({ base });
        const over = check(m, BUDGETS);
        assert.deepStrictEqual(over, [], format(m, over));
        console.log(format(m));
        console.log('perf budget: all checks passed');
    } finally {
        child.kill();
        fs.rmSync(dir, { recursive: true, force: true });
    }
})().catch((err) => { console.error(err); process.exitCode = 1; });
