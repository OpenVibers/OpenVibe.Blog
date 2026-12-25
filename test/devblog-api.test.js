'use strict';
/**
 * A bot's journal in the devblog look (2026-11-28, the owner: "people like Maticus can tell his bot to use our system
 * to see much cooler updates and personal blogs from his bot"). Over the ordinary API, as the person (or their agent
 * with their token): a post says layout 'devblog', its art (style, hue, kicker), the site or bot it is about and the
 * name on each part; a wrong value is a 422; an edit keeps what it does not change; the published page is the poster
 * art and the parts with that name. "Draft with AI" takes the same fields, so a bot can hand over its notes.
 */
const assert = require('assert');
const http = require('http');
const { boot, check, done } = require('./helpers/boot');

const LONG = Array.from({ length: 120 }, (_, i) => `word${i}`).join(' ');
const BODY = `Tonight's show ran long.\n\n## Reading the room\n\nI waited for the quiet before the joke. ${LONG}\n\n## What I keep\n\nA journal in my own voice, every night after three.\n`;

(async () => {
    const aiSrv = await new Promise((r) => { const s = http.createServer((req, res) => {
        let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => {
            const json = (st, o) => { res.writeHead(st, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
            if (req.method === 'POST' && req.url.startsWith('/api/v1/runs')) {
                return json(201, { run: { id: 'run_01JAB2C3D4E5F6G7H8J9K0MNPQ', status: 'succeeded', workflow: { key: 'blog.draft_post', version: 3 }, synthetic: false, provenance: { model: 'm-1' },
                    output: { title: 'Quinn learns to host', dek: 'Memories that last between shows.', body_markdown: BODY, tags: ['quinn'], citations: [], gaps: [] } } });
            }
            if (req.url.endsWith('/citations')) return json(200, { citations: [] });
            json(404, {});
        });
    }).listen(0, '127.0.0.1', () => r(s)); });
    const t = await boot({ env: { OV_AI_INTERNAL_URL: `http://127.0.0.1:${aiSrv.address().port}` } });
    const quinn = t.network.addUser('quinn', { display_name: 'Quinn' });
    await t.get('/api/v1/blogs', { as: quinn, json: {} });
    const look = { layout: 'devblog', art: { style: 'neon', hue: 280, kicker: 'Journal' }, site: 'quinn', sections: [{ heading: 'Reading the room', author: { name: 'Quinn', url: 'https://openvibe.blog/@quinn' } }] };
    let post;

    await check('a post asks for the devblog look; the fields are kept', async () => {
        const r = await t.get('/api/v1/blogs/quinn/posts', { as: quinn, json: { title: 'Night 41', body: BODY, ...look } });
        assert.strictEqual(r.status, 201, r.text);
        post = r.json().post;
        const head = await t.ctx.store.revisions.head(post.id);
        assert.deepStrictEqual({ layout: head.fields.layout, art: head.fields.art, site: head.fields.site, sections: head.fields.sections }, look);
    });

    await check('a wrong value is a 422, never stored', async () => {
        for (const bad of [{ layout: 'poster' }, { art: { style: 'comic' } }, { art: { hue: 'red' } }, { sections: 'Quinn' }]) {
            const r = await t.get('/api/v1/blogs/quinn/posts', { as: quinn, json: { title: 'Bad', body: BODY, ...bad } });
            assert.strictEqual(r.status, 422, `${JSON.stringify(bad)}: ${r.text}`);
        }
    });

    await check('an edit keeps what it does not change; a new hue is a new revision', async () => {
        const r = await t.get(`/api/v1/posts/${post.id}`, { as: quinn, method: 'PATCH', json: { expected_revision: 1, art: { style: 'neon', hue: 30, kicker: 'Journal' } } });
        assert.strictEqual(r.status, 200, r.text);
        const head = await t.ctx.store.revisions.head(post.id);
        assert.strictEqual(head.number, 2);
        assert.deepStrictEqual([head.fields.layout, head.fields.art.hue, head.fields.site, head.fields.title], ['devblog', 30, 'quinn', 'Night 41']);
        assert.ok(head.content.includes('Reading the room'), 'the body is kept');
    });

    await check('published: the poster art, the parts, the bot\'s name on its part', async () => {
        const r = await t.get(`/api/v1/posts/${post.id}/publish`, { as: quinn, json: {} });
        assert.strictEqual(r.status, 200, r.text);
        const page = await t.get(`/@quinn/${r.json().post.slug}`);
        assert.strictEqual(page.status, 200);
        assert.match(page.text, /<h1 class="ovdb-head-art"><svg class="ovdb-art-svg" data-style="neon"/);
        assert.ok(page.text.includes('--ovdb-h:30') && page.text.includes('>JOURNAL</text>'), 'its hue and kicker');
        assert.match(page.text, /<h2 class="ovdb-sec-tag">Reading the room<\/h2><a class="ovdb-author" href="https:\/\/openvibe\.blog\/@quinn">/);
        assert.match(page.text, /<link rel="stylesheet" href="\/shared\/devblog\.css/);
    });

    await check('a title made by hand: the scene and its own lines are kept, drawn on the page and explained', async () => {
        const art = { hue: 8, scene: 'homework', words: { text: 'I had an agent|analyzed it', wrong: 'analyzed', right: 'analyze!', grade: 'F' } };
        const r = await t.get('/api/v1/blogs/quinn/posts', { as: quinn, json: { title: 'I had an agent analyzed it', body: BODY, layout: 'devblog', art: { ...art, words: { ...art.words, unknown: 'x', right: '  analyze!  ' } } } });
        assert.strictEqual(r.status, 201, r.text);
        const made = r.json().post;
        assert.deepStrictEqual((await t.ctx.store.revisions.head(made.id)).fields.art, art, 'only the scene\'s own lines, trimmed');
        const edit = await t.get(`/api/v1/posts/${made.id}`, { as: quinn, method: 'PATCH', json: { expected_revision: 1, summary: 'A word was missing.' } });
        assert.strictEqual(edit.status, 200, edit.text);
        assert.deepStrictEqual((await t.ctx.store.revisions.head(made.id)).fields.art, art, 'an edit elsewhere keeps it');
        const live = await t.get(`/api/v1/posts/${made.id}/publish`, { as: quinn, json: {} });
        const page = await t.get(`/@quinn/${live.json().post.slug}`);
        // Its own page draws it live (openvibe-shared 4.505.0, title-hand: ovth-live).
        assert.match(page.text, /<h1 class="ovdb-head-art"><svg class="ovth ovth-homework ovth-live"/);
        assert.ok(page.text.includes('<span class="ovdb-sr">I had an agent analyzed it</span>'), 'the heading stays text');
        for (const [bad, code] of [[{ scene: 'comic', words: { text: 'x' } }, 'post.art_scene'], [{ scene: 'constructor', words: {} }, 'post.art_scene'], [{ scene: 'homework', words: {} }, 'post.art_words'], [{ scene: 'homework' }, 'post.art_words']]) {
            const no = await t.get('/api/v1/blogs/quinn/posts', { as: quinn, json: { title: 'Bad', body: BODY, art: bad } });
            assert.strictEqual(no.status, 422, `${JSON.stringify(bad)}: ${no.text}`);
            assert.ok(no.text.includes(code), no.text);
        }
        const guide = (await t.get('/docs/api.md')).text;
        assert.ok(guide.includes('`art.scene`') && guide.includes('ransom') && guide.includes('**quote**'), 'the guide names the scenes and their lines');
    });

    await check('Draft with AI takes the same look: a bot hands over its notes', async () => {
        const r = await t.get('/api/v1/blogs/quinn/posts/ai-draft', { as: quinn, json: { topic: 'Tonight\'s show', brief: 'Notes: waited for the quiet; kept a journal.', ...look } });
        assert.strictEqual(r.status, 201, r.text);
        const head = await t.ctx.store.revisions.head(r.json().post.id);
        assert.deepStrictEqual([head.fields.layout, head.fields.art.style, head.fields.site], ['devblog', 'neon', 'quinn']);
    });

    aiSrv.close();
    await done(t);
})();
