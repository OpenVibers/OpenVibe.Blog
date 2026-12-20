'use strict';
// Blog consumer (plan-link-graph-1218, piece 5): a public post links our terms after Markdown and before the
// cache, carries the mentions as DefinedTerm JSON-LD, and leaves quotes, code and the page's own subject alone.
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');
const { createTermsLinker } = require('../server/domain/terms');

(async () => {
    const terms = [
        { id: 'connect', label: 'OpenVibe Connect', aliases: ['Connect'], url: 'https://connect.openvibe.link/', summary: 'Your computer, on the web', site: 'connect' },
        { id: 'cloudflare', label: 'Cloudflare Tunnel', url: 'https://openvibe.wiki/glossary/cloudflare-tunnel', summary: 'A tunnel from a machine', sameAs: 'https://www.wikidata.org/wiki/Q0' },
    ];
    // Unit: the linker caches by registry version, keeps a stale answer when the registry fails, and bounds retries.
    let calls = 0, clock = 1000;
    const fake = createTermsLinker({
        config: { networkUrl: 'http://terms.test' }, now: () => clock,
        fetchImpl: async () => { calls++; return { ok: true, status: 200, json: async () => ({ version: 'v1', terms }) }; },
    });
    await check('the registry matcher is fetched once per TTL and links only our safe terms', async () => {
        const m = await fake.matcher();
        assert.ok(m);
        const out = fake.linkHtml(`<p>We use Connect ${'word '.repeat(65)}and Cloudflare Tunnel here. Connect again.</p>`, { matcher: m });
        assert.match(out.html, /class="ov-term" href="https:\/\/connect\.openvibe\.link\//);
        assert.match(out.html, /class="ov-term" href="https:\/\/openvibe\.wiki\/glossary\/cloudflare-tunnel"/);
        assert.strictEqual(out.mentions.length, 2, 'one link per term');
        await fake.matcher();
        assert.strictEqual(calls, 1, 'second read inside the TTL is cached');
    });
    await check('a failed refresh keeps the last good matcher and a missing first answer is null', async () => {
        clock += 10 * 60_000;
        let failing = true, tries = 0;
        const fresh = createTermsLinker({ config: { networkUrl: 'http://terms.test' }, now: () => clock, fetchImpl: async () => { tries++; return { ok: !failing, status: failing ? 503 : 200, json: async () => ({ version: 'v2', terms }) }; } });
        assert.strictEqual(await fresh.matcher(), null, 'no stale answer: rendering continues unlinked');
        assert.strictEqual(fresh.linkHtml('<p>Connect</p>').html, '<p>Connect</p>');
        clock += 31_000; // past the failed-read cooldown
        failing = false;
        const good = await fresh.matcher();
        assert.ok(good);
        assert.strictEqual(tries, 2);
        clock += 10 * 60_000;
        failing = true;
        await fresh.matcher();
        assert.ok(await fresh.matcher(), 'stale matcher kept after a failed refresh');
        assert.strictEqual(tries, 3, 'failed refresh is not retried inside the cooldown');
    });

    const t = await boot();
    try {
        t.network.setTerms({ version: 'v1', terms });
        const alice = t.network.addUser('alice', { display_name: 'Alice Writer' });
        await t.get('/api/v1/blogs', { as: alice, json: {} });
        let post = null;
        await check('a public post gets linked terms and DefinedTerm mentions JSON-LD, quotes/code untouched', async () => {
            const r = await t.get('/api/v1/blogs/alice/posts', { as: alice, json: {
                title: 'Terms in a post',
                body: `We use Connect ${'helps people reach their machines every day and keep the network open for everyone. '.repeat(7)}and Cloudflare Tunnel stays linked after enough words.\n\n> Cloudflare Tunnel stays verbatim in a quote.\n\n\`Cloudflare Tunnel\` stays code.`,
            } });
            assert.strictEqual(r.status, 201, r.text);
            post = r.json().post;
            const pub = await t.get(`/api/v1/posts/${post.id}/publish`, { as: alice, json: {} });
            assert.strictEqual(pub.status, 200, pub.text);
            const page = await t.get('/@alice/terms-in-a-post');
            assert.strictEqual(page.status, 200, page.text);
            assert.match(page.text, /class="ov-term"[^>]*>Connect<\/a>/);
            assert.match(page.text, /class="ov-term"[^>]*>Cloudflare Tunnel<\/a>/);
            assert.ok(page.text.includes('<blockquote><p>Cloudflare Tunnel stays verbatim in a quote.</p></blockquote>'), 'quotes stay');
            assert.match(page.text, /<code>Cloudflare Tunnel<\/code>/);
            assert.ok(page.text.includes('"mentions"') && page.text.includes('"DefinedTerm"'), 'mentions JSON-LD');
            assert.ok(page.text.includes('https://openvibe.wiki/glossary/cloudflare-tunnel'));
        });
        await check('autolink:false saves on an author edit and previews/private/public stay unlinked; visible hero prose links', async () => {
            const hero = await t.get('/api/v1/blogs/alice/posts', { as: alice, json: {
                title: 'Hero terms', layout: 'article', visibility: 'public', autolink: true,
                body: `:::hero{kicker="Terms"}\n# Hero terms\n\nWe use Connect in the visible hero prose right here on the page.\n:::\n\n## Body\n\nCloudflare Tunnel appears in the body text.\n`,
            } });
            assert.strictEqual(hero.status, 201, hero.text);
            const heroPost = hero.json().post;
            assert.strictEqual((await t.get(`/api/v1/posts/${heroPost.id}/publish`, { as: alice, json: {} })).status, 200);
            const heroPage = await t.get('/@alice/hero-terms');
            assert.strictEqual(heroPage.status, 200, heroPage.text);
            const beforeBody = heroPage.text.split('<div class="post-body">')[0];
            assert.match(beforeBody, /class="ov-term"[^>]*>Connect<\/a>/, 'hero prose links');
            assert.ok(heroPage.text.includes('"mentions"') && heroPage.text.includes('"DefinedTerm"'), 'hero mentions JSON-LD');
            const edit = await t.get(`/api/v1/posts/${post.id}`, { as: alice, method: 'PATCH', json: { expected_revision: 1, autolink: false } });
            assert.strictEqual(edit.status, 200, edit.text);
            assert.strictEqual(edit.json().revision, 2, 'autolink:false saves as a revision');
            const preview = await t.get(`/write/posts/${post.id}/preview?revision=2`, { as: alice });
            assert.ok(preview.status === 200, preview.text.slice(0, 200));
            assert.ok(!preview.text.includes('class="ov-term"'), 'draft preview stays unlinked');
            const republish = await t.get(`/api/v1/posts/${post.id}/publish`, { as: alice, json: {} });
            assert.strictEqual(republish.status, 200, republish.text);
            const after = await t.get('/@alice/terms-in-a-post', { as: alice });
            assert.ok(!after.text.includes('class="ov-term"'), 'edited autolink:false persists on the public page');
            const priv = await t.get(`/api/v1/posts/${post.id}`, { as: alice, method: 'PATCH', json: { visibility: 'private' } });
            assert.strictEqual(priv.status, 200, priv.text);
            const privateView = await t.get('/@alice/terms-in-a-post', { as: alice });
            assert.ok(!privateView.text.includes('class="ov-term"'), 'private view stays unlinked');
        });
        await check('only published public pages autolink; private, members, unlisted, drafts and previews stay plain', async () => {
            const made = await t.get('/api/v1/blogs/alice/posts', { as: alice, json: {
                title: 'Public only terms', visibility: 'public',
                body: `We use Connect ${'for people and their machines with enough words to pass the spacing rule. '.repeat(4)}`,
            } });
            assert.strictEqual(made.status, 201, made.text);
            const p = made.json().post;
            const preview = await t.get(`/write/posts/${p.id}/preview`, { as: alice });
            assert.strictEqual(preview.status, 200, preview.text.slice(0, 200));
            assert.ok(!preview.text.includes('data-ov-term="connect"'), 'draft preview does not autolink by default');
            assert.strictEqual((await t.get(`/api/v1/posts/${p.id}/publish`, { as: alice, json: {} })).status, 200);
            const pub = await t.get('/@alice/public-only-terms');
            assert.ok(pub.text.includes('data-ov-term="connect"'), 'published public page links');
            for (const visibility of ['members', 'private', 'unlisted']) {
                const changed = await t.get(`/api/v1/posts/${p.id}`, { as: alice, method: 'PATCH', json: { visibility } });
                assert.strictEqual(changed.status, 200, changed.text);
                const view = await t.get('/@alice/public-only-terms', { as: alice });
                assert.ok(!view.text.includes('data-ov-term="connect"'), `${visibility} view stays unlinked`);
                assert.ok(!view.text.includes('"mentions"') || !view.text.includes('connect.openvibe.link'), `${visibility} claims no mentions`);
            }
        });
        await check('hero prose and body share one 60-word spacing budget', async () => {
            const made = await t.get('/api/v1/blogs/alice/posts', { as: alice, json: {
                title: 'Shared spacing', layout: 'article', visibility: 'public',
                body: `:::hero{kicker="Terms"}\n# Shared spacing\n\nWe use Connect in the hero.\n:::\n\n## Body\n\nCloudflare Tunnel is right after it. ${'filler '.repeat(75)}Cloudflare Tunnel comes back later.\n`,
            } });
            assert.strictEqual(made.status, 201, made.text);
            const p = made.json().post;
            assert.strictEqual((await t.get(`/api/v1/posts/${p.id}/publish`, { as: alice, json: {} })).status, 200);
            const page = await t.get('/@alice/shared-spacing');
            assert.strictEqual(page.status, 200, page.text);
            assert.ok(page.text.includes('data-ov-term="connect"'), 'hero term links once');
            const cloudLinks = (page.text.match(/data-ov-term="cloudflare"/g) || []).length;
            assert.strictEqual(cloudLinks, 1, `only the later Cloudflare Tunnel links (got ${cloudLinks})`);
            assert.ok(page.text.includes('Cloudflare Tunnel is right after it.'), 'near term stays text');
        });
        await check('devblog layout neither links the hidden hero nor claims its term in JSON-LD', async () => {
            const made = await t.get('/api/v1/blogs/alice/posts', { as: alice, json: {
                title: 'Devblog spacing', layout: 'devblog', visibility: 'public',
                body: `:::hero{kicker="Terms"}\n# Devblog hero\n\nConnect lives in the devblog hero prose.\n:::\n\n## Body\n\nCloudflare Tunnel lives in the visible devblog body.\n`,
            } });
            assert.strictEqual(made.status, 201, made.text);
            const p = made.json().post;
            assert.strictEqual((await t.get(`/api/v1/posts/${p.id}/publish`, { as: alice, json: {} })).status, 200);
            const page = await t.get('/@alice/devblog-spacing');
            assert.strictEqual(page.status, 200, page.text);
            assert.ok(!page.text.includes('data-ov-term="connect"'), 'hidden hero prose is not linked in devblog');
            assert.ok(!page.text.includes('connect.openvibe.link'), 'hidden hero term is not claimed in devblog JSON-LD');
            assert.ok(page.text.includes('data-ov-term="cloudflare"'), 'visible devblog body still links');
        });
    } finally { await t.close(); }
    done();
})().catch((e) => { console.error(e); process.exit(1); });
