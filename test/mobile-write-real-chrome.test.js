'use strict';

const assert = require('node:assert/strict');
const browser = require('openvibe-shared/browser-harness');
const { BUILTIN_THEMES } = require('openvibe-shared/builtin-themes');
const { boot } = require('./helpers/boot');
const { seedOfficialPost } = require('../server/seed');
const { homeBody } = require('../server/render/home');

if (process.env.OV_SKIP_BROWSER === '1' || !browser.findChrome()) {
    console.log('mobile-write-real-chrome: skipped (no Chrome)');
    process.exit(0);
}

(async () => {
    const signedOutHome = homeBody({ blog: { title: 'OpenVibe Blog' }, items: [], feeds: [] });
    assert.match(signedOutHome, /class="bh-start-mobile"><a class="sc-btn sc-primary" href="\/auth\/login\?next=%2Fwrite"/);
    const app = await boot();
    let chrome;
    try {
        const reviewer = app.network.addUser('reviewer');
        await seedOfficialPost(app.ctx, { publish: true, reviewer: reviewer.subject });
        chrome = await browser.launch({ args: ['--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
        for (const width of [390, 1280]) {
            const context = await chrome.newContext();
            const page = await browser.openPage(chrome, context, { width, height: 844, js: false });
            try {
                await page.goto(app.base + '/', { maxMs: 16000 });
                for (const { variables } of BUILTIN_THEMES.filter(({ id }) => ['paper', 'vibe'].includes(id))) {
                    const facts = await page.evaluate(`(() => {
                        for (const [name, color] of Object.entries(${JSON.stringify(variables)})) {
                            document.documentElement.style.setProperty(name, color);
                        }
                        const anchor = document.querySelector('.bh-start-mobile a');
                        const rect = anchor.getBoundingClientRect();
                        const documentWidth = document.documentElement;
                        return { href: anchor.getAttribute('href'), fill: getComputedStyle(anchor).backgroundImage,
                            width: rect.width, height: rect.height, left: rect.left, right: rect.right, top: rect.top,
                            bottom: rect.bottom, featured: document.querySelector('.bh-banner-top').getBoundingClientRect().top,
                            overflow: documentWidth.scrollWidth - documentWidth.clientWidth };
                    })()`);
                    assert.equal(facts.href, '/auth/login?next=%2Fwrite');
                    assert.equal(facts.overflow, 0);
                    if (width === 390) {
                        assert.match(facts.fill, /^linear-gradient/, 'uses the shared primary button styling');
                        assert.ok(facts.width >= 44 && facts.height >= 44, 'mobile tap target is at least 44×44');
                        assert.ok(facts.top >= 0 && facts.bottom <= facts.featured, 'button is visible above the featured post');
                        assert.ok(facts.left >= 0 && facts.right <= width, 'button fits the phone viewport');
                    } else {
                        assert.equal(facts.height, 0, 'the extra mobile link is hidden on desktop');
                    }
                }
                await page.goto(app.base + '/write', { maxMs: 16000 });
                const guestLink = "document.querySelector('.ovk-gone-ways a').getAttribute('href')";
                assert.equal(await page.evaluate(guestLink), '/auth/login?next=%2Fwrite', 'guest sign-in works without scripts');

                const themedPage = await browser.openPage(chrome, context, { width, height: 844, block: ['https://*'] });
                try {
                    for (const id of ['paper', 'vibe']) {
                        const { variables } = BUILTIN_THEMES.find(theme => theme.id === id);
                        await themedPage.goto(app.base + '/write?ov-try=' + id, { maxMs: 16000 });
                        const facts = await themedPage.evaluate(`(() => {
                            const root = document.documentElement;
                            const style = getComputedStyle(root);
                            return {
                                theme: root.dataset.ovTrying,
                                background: style.getPropertyValue('--bg-primary').trim(),
                                text: style.getPropertyValue('--text-primary').trim(),
                                href: ${guestLink},
                            };
                        })()`);
                        assert.deepEqual(facts, {
                            theme: id,
                            background: variables['--bg-primary'],
                            text: variables['--text-primary'],
                            href: '/auth/login?next=%2Fwrite',
                        }, `guest editor at ${width}px applies the ${id} palette`);
                    }
                } finally {
                    await themedPage.close();
                }
            } finally {
                await page.close();
                await context.dispose();
            }
        }
        const signedInHome = await app.get('/', { as: reviewer });
        assert.doesNotMatch(signedInHome.text, /class="bh-start-mobile"/);
        assert.match(signedInHome.text, /href="\/write"/);
        console.log('mobile-write-real-chrome: mobile CTA, guest sign-in without scripts, and Paper/Vibe on the guest editor');
    } finally {
        if (chrome) await chrome.close();
        await app.close();
    }
})().catch((err) => { console.error(err); process.exitCode = 1; });
