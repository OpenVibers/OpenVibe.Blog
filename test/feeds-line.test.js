'use strict';
// The blog's Follow line (11-29, a phone): "Follow: RSS Atom JSON Feed" read as one phrase; the feeds are apart now.
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

(async () => {
    const t = await boot({ env: { BLOG_WORKER: 'off' } });
    await check('the home names each feed apart', async () => {
        const r = await t.get('/');
        assert.strictEqual(r.status, 200);
        const line = (/<p class="feeds">([\s\S]*?)<\/p>/.exec(r.text) || [])[1] || '';
        assert.match(line, /^Follow: <a [^>]*>RSS<\/a> · <a [^>]*>Atom<\/a> · <a [^>]*>JSON Feed<\/a>$/, line);
    });
    done();
})().catch((err) => { console.error(err); process.exit(1); });
