'use strict';
// Task AZ: Blog MCP discovery, command-line recipes run on fixtures, and llms agent links.
const assert = require('assert');
const { execFileSync } = require('child_process');
const { boot, check, done } = require('./helpers/boot');
const { seedOfficialPost, SLUG } = require('../server/seed');

const jq = (selector, body) => JSON.parse(execFileSync('jq', ['-c', selector], { input: body, encoding: 'utf8' }).trim());

(async () => {
    const t = await boot();
    try {
        const reviewer = t.network.addUser('reviewer');
        const out = await seedOfficialPost(t.ctx, { publish: true, reviewer: reviewer.subject });
        assert.strictEqual(out.published, true);

        await check('MCP card and agent descriptor advertise Blog MCP and the network server', async () => {
            const agent = await t.get('/.well-known/agent.json');
            assert.strictEqual(agent.status, 200);
            const manifest = agent.json();
            assert.strictEqual(manifest.id, 'blog');
            assert.strictEqual(manifest.mcp.url, 'https://openvibe.blog/mcp');
            const mcp = await t.get('/.well-known/mcp.json');
            assert.strictEqual(mcp.status, 200);
            const card = mcp.json();
            assert.strictEqual(card.site, 'openvibe.blog');
            assert.ok(card.servers.some((s) => s.url === 'https://openvibe.blog/mcp'));
            assert.ok(card.servers.some((s) => s.url === 'https://openvibe.services/mcp'));
            assert.strictEqual(card.agentCard, 'https://openvibe.blog/.well-known/agent.json');
        });

        await check('documented CLI recipes run on changelog, feed, post JSON and home Markdown fixtures', async () => {
            const changelogRes = await t.get('/api/v1/changelog?limit=5');
            assert.strictEqual(changelogRes.status, 200);
            const changelog = changelogRes.json();
            assert.ok(Array.isArray(changelog.entries));
            assert.strictEqual(jq('.entries | length', changelogRes.text), changelog.entries.length, 'changelog recipe selector matches fixture');

            const feedRes = await t.get('/feed.json');
            assert.strictEqual(feedRes.status, 200);
            const feed = feedRes.json();
            assert.ok(Array.isArray(feed.items));
            assert.ok(feed.items.length > 0, 'published official post appears in the JSON feed');
            assert.strictEqual(jq('.items | length', feedRes.text), feed.items.length, 'feed recipe selector matches fixture');

            const postRes = await t.get(`/@openvibe/${SLUG}.json`);
            assert.strictEqual(postRes.status, 200);
            const post = postRes.json();
            assert.deepStrictEqual(jq('{title, revision}', postRes.text), { title: post.title, revision: post.revision }, 'post recipe selector extracts fixture fields');

            const md = await t.get('/', { headers: { accept: 'text/markdown' } });
            assert.strictEqual(md.status, 200);
            assert.match(md.headers.get('content-type') || '', /^text\/markdown/);
            assert.match(md.text, /^---\ntitle: /);
            assert.ok(md.text.includes('OpenVibe'), 'home Markdown twin answers');
        });

        await check('llms.txt has one Command line block, agent links and Optional last', async () => {
            const r = await t.get('/llms.txt');
            assert.strictEqual(r.status, 200);
            const text = r.text;
            assert.strictEqual((text.match(/## Command line/g) || []).length, 1, 'one Command line section');
            assert.ok(text.includes('curl -fsS "https://openvibe.blog/api/v1/changelog" | jq \'.entries | length\''), 'changelog recipe');
            assert.ok(text.includes('curl -fsS "https://openvibe.blog/feed.json" | jq \'.items | length\''), 'feed recipe');
            assert.ok(text.includes(`curl -fsS "https://openvibe.blog/@openvibe/${SLUG}.json" | jq`), 'post recipe');
            assert.ok(text.includes('-H "Accept: text/markdown" "https://openvibe.blog/"'), 'Markdown recipe');
            assert.ok(text.includes('https://openvibe.blog/.well-known/agent.json'), 'agent descriptor linked');
            assert.ok(text.includes('https://openvibe.blog/.well-known/mcp.json'), 'MCP card linked');
            assert.ok(text.includes('https://openvibe.blog/openapi.json'), 'OpenAPI linked');
            assert.ok(text.includes('https://openvibe.network/agents'), 'network front door linked');
            assert.ok(text.includes('\n## Optional\n') && text.lastIndexOf('\n## ') === text.indexOf('\n## Optional\n'), 'Optional remains last');
            assert.ok(!text.includes('https://openvibe.blog/auth/'), 'private auth path absent');
        });
    } finally {
        await t.close();
    }
    done();
})().catch((e) => { console.error(e); process.exit(1); });
