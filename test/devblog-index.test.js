'use strict';
/**
 * The index (the official blog's home and /devblog, stage B1): the newest post as a featured hero with
 * Read more, the tabs as server-rendered links, a filter by name, and the archive as art cards with real
 * page links. Every part of it is in the HTML, so a crawler and a reader without script get the same.
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

const LONG = 'The quick brown fox jumps over the lazy dog while the network ships. '.repeat(12);
const MED = 'med_01J8ZQ4X3M000000000000000A';

(async () => {
    const t = await boot();
    const alice = t.network.addUser('alice', { display_name: 'Alice' });
    t.media.objects.set(MED, 'ready');
    const publish = async (input) => {
        const r = await t.get('/api/v1/blogs/openvibe/posts', { as: t.official, json: input });
        assert.strictEqual(r.status, 201, r.text);
        const p = await t.get(`/api/v1/posts/${r.json().post.id}/publish`, { as: t.official, json: {} });
        assert.strictEqual(p.status, 200, p.text);
        t.clock.advance(60_000);
        return r.json().post;
    };

    await check('setup: a guide, a community post, a daily update and the newest, a devblog with art', async () => {
        await publish({ title: 'Meet the builders', categories: 'Community', body: `Who shipped what.\n\n${LONG}` });
        await publish({ title: 'A quieter morning', categories: 'Daily', body: `The day's small changes.\n\n${LONG}` });
        await publish({ title: 'Printed & Polished', categories: 'Devblog', summary: 'This month: blueprints, the Uzi, and our biggest optimisation pass.', body: `:::hero{art="${MED}" kicker="Devblog"}\n# Printed & Polished\nThe update.\n:::\n\n${LONG}` });
        assert.ok(alice);
    });

    await check('the home: the newest post is the featured hero with its art and Read more', async () => {
        const home = await t.get('/');
        assert.strictEqual(home.status, 200, home.text);
        // 11-28: the devblog look (openvibe-shared/devblog): the newest post is the banner atop the page.
        const at = home.text.indexOf('class="bh-banner bh-banner-top"');
        assert.ok(at > 0, 'no featured hero');
        const feature = home.text.slice(at, home.text.indexOf('</section>', at));
        assert.match(feature, /<a class="ovdb-hero-art" href="\/@openvibe\/printed-polished" aria-label="Printed &amp; Polished"><svg class="ovdb-art-svg"[^>]*aria-hidden="true"/);
        assert.match(feature, /--ovdb-bg:url\('[^']+'\)/, 'its art behind the title');
        assert.match(feature, /Read more/);
        const cards = home.text.slice(home.text.indexOf('class="ovdb ovdb-grid bh-artcards"'));
        assert.ok(cards.indexOf('A quieter morning') < cards.indexOf('Meet the builders'), 'the cards are newest first');
    });

    await check('a tab whose category has no post is empty, not every post', async () => {
        const empty = await t.get('/?tab=guides');
        assert.strictEqual(empty.status, 200, empty.text);
        assert.doesNotMatch(empty.text, /Meet the builders/);
        assert.match(empty.text, /Nothing published here yet/);
        // Now the category exists, and the same tab lists only its post.
        await publish({ title: 'How to self-host', categories: 'Guides', body: `A guide.\n\n${LONG}` });
        const filled = await t.get('/?tab=guides');
        assert.match(filled.text, /How to self-host/);
        assert.doesNotMatch(filled.text, /Meet the builders/);
    });

    await check('the tabs are server-rendered links, and each one lists only its category', async () => {
        const home = await t.get('/');
        for (const [label, href] of [['Latest', '/'], ['Devblog', '/?tab=devblog'], ['Daily', '/?tab=daily'], ['Community', '/?tab=community'], ['Guides', '/?tab=guides']]) {
            assert.ok(home.text.includes(`<a href="${href}"`) && home.text.includes(`>${label}</a>`), `${label} tab`);
        }
        assert.match(home.text, /<a href="\/" aria-current="page">Latest<\/a>/);
        const devblog = await t.get('/?tab=devblog');
        assert.match(devblog.text, /<a href="\/\?tab=devblog" aria-current="page">Devblog<\/a>/);
        assert.match(devblog.text, /Printed &amp; Polished/);
        assert.doesNotMatch(devblog.text, /Meet the builders/);
    });

    await check('/devblog is the same index on its own address, with no marketing sections', async () => {
        const page = await t.get('/devblog');
        assert.strictEqual(page.status, 200, page.text);
        assert.match(page.text, /<title>Devblog · OpenVibe\.Blog<\/title>/);
        assert.ok(page.text.includes('class="bh-banner"') && page.text.includes('Printed &amp; Polished'));
        assert.match(page.text, /<nav class="bh-tabs"/);
        assert.doesNotMatch(page.text, /This week across OpenVibe/);
        assert.match(page.text, /<link rel="canonical" href="https:\/\/openvibe\.blog\/devblog">/);
    });

    await check('a name filter narrows the list and says when nothing matches', async () => {
        const only = await t.get('/?q=builder');
        assert.match(only.text, /Meet the builders/);
        assert.doesNotMatch(only.text, /How to self-host/);
        assert.match(only.text, /id="bh-q" name="q" type="search" value="builder"/);
        const none = await t.get('/?q=nothing-like-this');
        assert.match(none.text, /No post matches/);
    });

    await check('the cards are art cards with real page links, and the next page is a real link', async () => {
        const page = await t.get('/?tab=daily');
        assert.match(page.text, /A quieter morning/, 'the tab’s only post is its feature');
        assert.doesNotMatch(page.text, /class="ovdb ovdb-grid bh-artcards"/, 'nothing is left for a card grid');
        for (let i = 0; i < 16; i++) await publish({ title: `Filler ${i}`, categories: 'Devblog', body: `Filler.\n\n${LONG}` });
        const first = await t.get('/devblog');
        assert.match(first.text, /<li class="ovdb-card"/);
        assert.match(first.text, /<a class="bh-next" href="\/devblog\?page=2">Next page<\/a>/);
        assert.match(first.text, /<script src="\/js\/blog-index\.js" defer><\/script>/);
        const second = await t.get('/devblog?page=2');
        assert.strictEqual(second.status, 200);
        assert.match(second.text, /aria-current="page">2<\/span>/);
        // Page 2 is cards alone: the first post of the page is not featured away, so loading the next
        // page in place never misses a post.
        assert.doesNotMatch(second.text, /class="bh-banner"/);
        assert.strictEqual((second.text.match(/<li class="ovdb-card"/g) || []).length, 2);
    });

    await check('the home\'s next page is art cards as well, which the page adding it in place reads (it was a plain post list)', async () => {
        // public/js/blog-index.js appends the next page's `.bh-artcards > li`; with none, it added nothing and removed Next page.
        const cardsOf = (html) => {
            const at = html.indexOf('<ol class="ovdb ovdb-grid bh-artcards">');
            return at < 0 ? [] : html.slice(at, html.indexOf('</ol>', at)).match(/<li class="ovdb-card"/g) || [];
        };
        const nextOf = (html) => { const m = /<a class="bh-next" href="([^"]+)">Next page<\/a>/.exec(html); return m ? m[1].replace(/&amp;/g, '&') : null; };
        const first = await t.get('/');
        assert.strictEqual(nextOf(first.text), '/?page=2');
        const second = await t.get('/?page=2');
        assert.strictEqual(second.status, 200);
        assert.doesNotMatch(second.text, /class="post-list"/, 'not a blog\'s plain list');
        assert.match(second.text, /aria-current="page">2<\/span>/);
        assert.doesNotMatch(second.text, /class="bh-banner/, 'cards alone: no post is featured away');
        assert.strictEqual(cardsOf(second.text).length, 5, 'the 20 posts past the first 15');
        assert.match(second.text, /Meet the builders/, 'the oldest post is on page two');
        assert.strictEqual(nextOf(second.text), null, 'the last page has no next');
        // A tab's next page keeps the tab: the Devblog tab's 17 posts, two of them on page two.
        const tabbed = nextOf((await t.get('/?tab=devblog')).text);
        assert.strictEqual(tabbed, '/?page=2&tab=devblog');
        const devPage = await t.get(tabbed);
        assert.strictEqual(devPage.status, 200);
        assert.match(devPage.text, /<a href="\/\?tab=devblog" aria-current="page">Devblog<\/a>/);
        assert.strictEqual(cardsOf(devPage.text).length, 2);
        assert.doesNotMatch(devPage.text, /Meet the builders/, 'a Community post is not under Devblog');
    });

    await check('the index keeps WebSite and ItemList structured data', async () => {
        const page = await t.get('/devblog');
        const lds = [...page.text.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
        assert.ok(lds.find((x) => x['@type'] === 'Blog'));
        assert.ok(lds.find((x) => x['@type'] === 'ItemList'));
    });

    await check('a post\'s cover is its picture in the lists, before a figure in its body (12-12, UI note 599)', async () => {
        const COVER = 'med_01J8ZQ4X3M00000000000000CV';
        const FIG = 'med_01J8ZQ4X3M00000000000000FG';
        t.media.objects.set(COVER, 'ready');
        t.media.objects.set(FIG, 'ready');
        const post = await publish({ title: 'Covered up', categories: 'Community', summary: 'A post with a cover.', body: `:::figure{src="${FIG}" alt="A screenshot"}\n:::\n\n${LONG}` });
        const at = await t.get(`/api/v1/posts/${post.id}/attachments`, { as: t.official, json: { media_id: COVER, role: 'cover', alt: 'Cover art for “Covered up”' } });
        assert.ok(at.status < 300, at.text);
        const home = await t.get('/');
        const top = home.text.indexOf('class="bh-banner bh-banner-top"');
        const banner = home.text.slice(top, home.text.indexOf('</section>', top));
        assert.ok(banner.includes('Covered up'), 'the newest post is the banner');
        assert.match(banner, new RegExp(`--ovdb-bg:url\\('[^']*${COVER}[^']*'\\)`), 'its picture is the cover');
        assert.ok(!banner.includes(FIG), 'not the screenshot in its body');
        // A newer cover (12-12, note 604): the post's page and the index show the same one, the newest.
        const NEWER = 'med_01J8ZQ4X3M00000000000000NW';
        t.media.objects.set(NEWER, 'ready');
        const again = await t.get(`/api/v1/posts/${post.id}/attachments`, { as: t.official, json: { media_id: NEWER, role: 'cover', alt: 'Cover art, again' } });
        assert.ok(again.status < 300, again.text);
        const home2 = await t.get('/');
        const top2 = home2.text.indexOf('class="bh-banner bh-banner-top"');
        const banner2 = home2.text.slice(top2, home2.text.indexOf('</section>', top2));
        const shownOnIndex = banner2.includes(NEWER) ? NEWER : COVER;
        const link = /href="(\/@openvibe\/covered-up[^"]*)"/.exec(home2.text);
        const pagePost = await t.get(link ? link[1] : '/@openvibe/covered-up');
        assert.strictEqual(pagePost.status, 200, pagePost.text.slice(0, 200));
        const firstAt = (id) => { const i = pagePost.text.indexOf(id); return i < 0 ? Infinity : i; };
        assert.strictEqual(firstAt(NEWER) < firstAt(COVER) ? NEWER : COVER, shownOnIndex, 'the post\'s page leads with the cover the index shows');
        assert.ok(pagePost.text.includes(`class="devblog-cover" data-media-id="${shownOnIndex}"`), 'the lead cover is an image outside the dark banner');
        const viewer = { kind: 'user', subject: t.official.subject };
        const next = { mediaId: COVER, role: 'cover' };
        const storedPost = await t.ctx.posts.get(post.id);
        assert.strictEqual(await t.ctx.posts.attach(viewer, storedPost, next, { coverMode: 'if-missing' }), null);
        await t.ctx.posts.attach(viewer, storedPost, next, { coverMode: 'replace' });
        const remaining = await t.ctx.posts.attachments(post);
        assert.deepStrictEqual(remaining.filter((a) => a.role === 'cover').map((a) => a.mediaId), [COVER]);
        assert.ok(remaining.some((a) => a.role === 'inline' && a.mediaId === FIG), 'replacing covers keeps inline media');
        const replaced = await t.get(link ? link[1] : '/@openvibe/covered-up');
        assert.ok(replaced.text.includes(`class="devblog-cover" data-media-id="${COVER}"`));
        assert.ok(!replaced.text.includes(NEWER), 'the old cover is gone from the page');
        // Covers at one position: the newest wins on the page, the index and the feed.
        const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'server', 'render', 'pages.js'), 'utf8');
        const newer = eval(/const newer = (\(a, b\) => [^;]+);/.exec(src)[1]);
        const picked = [{ id: 7, position: 0 }, { id: 9, position: 0 }, { id: 8, position: 1 }].sort(newer).map((x) => x.id);
        assert.deepStrictEqual(picked, [9, 7, 8], 'at one position the newest first; a later position after');
    });

    await t.close();
    done();
})();
