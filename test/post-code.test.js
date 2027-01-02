'use strict';
// Code in a post (ask 170), through the API as the guide writes it: the page shows it in colour with its title, lines and notes, and
// links the look only when a post has code; the feed and the JSON twin keep plain code; a language nobody knows is said; the editor's
// preview draws the same; nothing in code becomes markup.
const assert = require('node:assert/strict');
const { boot, check, done } = require('./helpers/boot');
const guide = require('../server/render/api-guide');
const read = (r, status) => { assert.equal(r.status, status, r.text); return r.json(); };
(async () => {
    let tick = 0;
    const t = await boot({ entitlementCheck: async () => false, limitsNow: () => Date.now() + tick++ * 61000 });
    try {
        const writer = t.network.addUser('codemaker');
        read(await t.get('/api/v1/blogs', { as: writer, json: {} }), 201);
        const create = async (title, body) => read(await t.get('/api/v1/blogs/codemaker/posts', { as: writer, json: { title, body } }), 201);
        const publish = async (p) => read(await t.get('/api/v1/posts/' + p.id + '/publish', { as: writer, json: {} }), 200);
        const page = async (p) => { const r = await t.get('/@codemaker/' + p.slug); assert.equal(r.status, 200, r.text); return r.text; };

        const md = String(guide.markdown('https://openvibe.blog')), part = md.slice(md.indexOf('### Code'), md.indexOf('### Files'));
        const example = /~~~\n([\s\S]*?)\n~~~/.exec(part)[1];

        await check('the guide\'s own example: a title, a lit line, notes and a wavy line', async () => {
            const out = await create('Code as the guide says', `Words.\n\n${example}\n\nIt answers \`{ "ok": true }\`{json}, and that is ==the point==.`);
            assert.deepEqual(out.block_problems || [], []);
            await publish(out.post);
            const html = await page(out.post);
            assert.match(html, /<figure class="ovc[^"]*"[\s\S]*<b>send\.js<\/b>[\s\S]*is-lit[\s\S]*The title only, never the text[\s\S]*ovc-sq is-error[\s\S]*Did you mean send\?[\s\S]*One message for each post/);
            assert.match(html, /<code class="ovc-in" data-lang="json">/);
            assert.match(html, /<mark class="ov-hl">the point<\/mark>/);
            assert.match(html, /\/shared\/ov-code\.css/, 'its look is linked');
            assert.doesNotMatch(html.slice(html.indexOf('<article'), html.indexOf('</article>')), /\[!note|\[!error/);
            const twin = (await t.get('/@codemaker/' + out.post.slug + '.json')).text;
            assert.ok(!twin.includes('class=\\"ovc') && !twin.includes('class="ovc'), 'the JSON twin has plain code');
            const feed = await t.get('/@codemaker/feed.xml');
            if (feed.status === 200) assert.ok(!feed.text.includes('ovc-l'), 'and the feed');
        });

        await check('a post without code links nothing of it', async () => {
            const out = await create('Only words', 'Words with `a name` in them, and a == b.');
            await publish(out.post);
            assert.doesNotMatch(await page(out.post), /ov-code\.css/);
        });

        await check('a post that opens with a block is described by its words, and a key in a request stands nowhere on its page', async () => {
            const key = ['sk', 'live', 'notreal1'].join('_');
            const out = await create('A call', ':::request{method="POST" url="https://api.example.com/v1/x?token=' + key + '" status="201"}\n```json\nAuthorization: Bearer ' + key + '\n\n{ "a": 1 }\n```\n```json\n{ "token": "' + key + '" }\n```\n:::\n\nThis is how a picture is sent.');
            await publish(out.post);
            const html = await page(out.post);
            assert.match(html, /<meta name="description" content="This is how a picture is sent\./);
            assert.match(html, /class="ov-req"[\s\S]*YOUR_KEY/);
            assert.ok(!html.includes(key), 'not in the card, its copies, the description or the structured data');
            assert.match((await t.get('/@codemaker')).text, /This is how a picture is sent/, 'and the list says the same');
        });

        await check('a language nobody knows is said, and the code is shown', async () => {
            const out = await create('A slip', '```pyhton\nprint("<b>hi</b>")\n```');
            assert.match(JSON.stringify(out.block_problems), /pyhton.*near it: python/);
            await publish(out.post);
            assert.match(await page(out.post), /print\(&quot;&lt;b&gt;hi&lt;\/b&gt;&quot;\)/);
        });

        await check('code is never markup, whatever stands after the fence', async () => {
            const out = await create('Hostile', '```html title="<img src=x onerror=alert(1)>" "<svg onload=alert(1)>"\n<script>alert(1)</script> <!-- [!note <img src=x onerror=alert(2)>] -->\n```\n\n`<img src=x onerror=alert(3)>`{html} ==<img src=x onerror=alert(4)>==');
            await publish(out.post);
            assert.doesNotMatch(await page(out.post), /<(img|svg)[^>]*(onerror|onload)=alert|<script>alert/);
        });

        await check('the list of blocks has the ways of writing, with languages', async () => {
            const list = read(await t.get('/api/v1/blocks'), 200);
            assert.ok(list.writing.find((w) => w.name === 'code').languages.length > 25);
        });
    } finally { await t.close(); }
    done();
})().catch((e) => { console.error(e); process.exit(1); });
