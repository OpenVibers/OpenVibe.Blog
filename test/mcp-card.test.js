'use strict';
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');
(async () => {
    const t = await boot();
    try {
        await check('MCP discovery card names Blog’s server and the network server', async () => {
            const r = await t.get('/.well-known/mcp.json');
            assert.strictEqual(r.status, 200, r.text);
            assert.match(r.headers.get('content-type') || '', /json/);
            const card = r.json();
            assert.strictEqual(card.network, 'OpenVibe');
            assert.ok(Array.isArray(card.servers) && card.servers.some((s) => /\/mcp$/.test(s.url)), 'Blog owns /mcp');
            assert.ok(card.servers.some((s) => /openvibe\.services\/mcp/.test(s.url)), 'the network MCP server is named');
        });
    } finally { await t.close(); }
    done();
})().catch((e) => { console.error(e.stack || e); process.exit(1); });
