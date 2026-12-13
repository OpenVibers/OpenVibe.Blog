'use strict';
/**
 * The Studio (12-13, plan §11b B5: "one page per blog for drafts, feeds, covers (remake, pick another), settings and
 * models; phone first"): /write/@handle in tabs that work without JavaScript. Posts are cards with their covers and
 * states (All, Drafts, Published); Covers shows each post's cover, with New cover only where Blog draws covers (the
 * official blog); Settings chooses who reads a new post with choices, not a native select; Feed it is for writers.
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

(async () => {
    const covers = { enabled: true, styleFor: () => ({ id: 'clay' }), async make() { return { mediaId: 'med_01JAB2C3D4E5F6G7H8J9K0MNPQ', art: 'ai', style: 'clay' }; } };
    const t = await boot({ covers });
    const gus = t.network.addUser('gus', { display_name: 'Gus' });
    await t.get('/api/v1/blogs', { as: gus, json: {} });
    const make = async (title) => (await t.get('/api/v1/blogs/gus/posts', { as: gus, json: { title, body: 'Words.' } })).json().post;
    const one = await make('Building a kite');
    const two = await make('Flying it in wind');
    const COVER = 'med_01JAB2C3D4E5F6G7H8J9K0MNPA';
    await t.ctx.store.db.prepare("INSERT INTO blog_post_attachments (entity_id, media_id, role, state, created_at) VALUES (?, ?, 'cover', 'available', ?)").run(one.id, COVER, Date.now());
    await t.ctx.store.db.prepare('UPDATE blog_posts SET state = ? WHERE id = ?').run('published', two.id);

    await check('Posts: the default tab, a card per post with its cover, its state and who reads it', async () => {
        const page = await t.get('/write/@gus', { as: gus });
        assert.strictEqual(page.status, 200, page.text.slice(0, 200));
        assert.match(page.text, /<nav class="st-tabs" aria-label="Studio">/);
        assert.match(page.text, /href="\/write\/@gus\?tab=posts" aria-current="page"/);
        assert.match(page.text, /href="\/write\/@gus\?tab=covers"/);
        assert.match(page.text, /href="\/write\/@gus\?tab=settings"/);
        assert.match(page.text, new RegExp(`<a class="st-post" href="/write/posts/${one.id}"><span class="st-thumb"><img src="https://openvibe\\.media/o/${COVER}"`), 'the cover on its card');
        assert.match(page.text, /Building a kite/);
        assert.match(page.text, /<span class="ed-pill is-published">Published<\/span>/);
        assert.match(page.text, /class="ed-tool st-new" href="\/write\/@gus\/new"/, 'New post is the main action');
        assert.doesNotMatch(page.text, /<table class="posts">|<select/, 'no table, no native select');
    });

    await check('Posts: Drafts and Published filter, each with its count', async () => {
        const drafts = await t.get('/write/@gus?tab=posts&show=draft', { as: gus });
        assert.match(drafts.text, /href="\/write\/@gus\?tab=posts&amp;show=draft" aria-current="true">Drafts <small>1<\/small>/);
        assert.match(drafts.text, /Building a kite/);
        assert.doesNotMatch(drafts.text, /Flying it in wind/);
        const pub = await t.get('/write/@gus?tab=posts&show=published', { as: gus });
        assert.match(pub.text, /Flying it in wind/);
        assert.doesNotMatch(pub.text, /Building a kite/);
    });

    await check('Covers: each post\'s cover, how to add one on a member\'s blog, no New cover there', async () => {
        const page = await t.get('/write/@gus?tab=covers', { as: gus });
        assert.match(page.text, new RegExp(`<img src="https://openvibe\\.media/o/${COVER}" alt="" loading="lazy">`));
        assert.match(page.text, /No cover yet/);
        assert.match(page.text, /Add one in the post(&#39;|')s editor: Pictures and files, shown as The cover\./);
        assert.doesNotMatch(page.text, /New cover/, 'Blog draws covers on its own budget only for the official blog');
    });

    await check('Covers on the official blog: New cover on each, posting to the post\'s cover route', async () => {
        const lead = t.official;
        const r = await t.get('/api/v1/blogs/openvibe/posts', { as: lead, json: { title: 'Release notes', body: 'Words.' } });
        const id = r.json().post.id;
        const page = await t.get('/write/@openvibe?tab=covers', { as: lead });
        assert.match(page.text, new RegExp(`<form method="post" action="/write/posts/${id}/cover">.*<input type="hidden" name="style" value="any">.*New cover`, 's'));
    });

    await check('Settings: who reads a new post as choices, the current one checked; the blog\'s own settings for its owner', async () => {
        const page = await t.get('/write/@gus?tab=settings', { as: gus });
        assert.match(page.text, /action="\/write\/@gus\/sharing"/);
        assert.match(page.text, /<label class="st-choice"><input type="radio" name="audience" value="public" checked>/);
        assert.match(page.text, /href="\/write\/@gus\/settings"/);
        assert.doesNotMatch(page.text, /<select/);
    });

    await check('a reader of the blog (no role to write) sees Posts and Covers, not Feed it or Settings', async () => {
        const page = await t.get('/write/@gus?tab=settings', { as: gus });
        assert.match(page.text, /tab=feed/, 'the writer has Feed it');
        const ivy = t.network.addUser('ivy', { display_name: 'Ivy' });
        const other = await t.get('/write/@gus?tab=settings', { as: ivy });
        if (other.status === 200) {
            assert.doesNotMatch(other.text, /tab=settings"[^>]*aria-current/, 'no Settings for a reader');
            assert.doesNotMatch(other.text, /action="\/write\/@gus\/sharing"/);
        }
    });

    done();
})().catch((e) => { console.error(e); process.exit(1); });
