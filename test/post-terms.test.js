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
        { id: 'whip', label: 'WHIP', url: 'https://openvibe.live/docs/whip', summary: 'WebRTC ingest' },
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
    await check('an unchanged registry version reuses the compiled matcher on refresh', async () => {
        let at = 1000, fetches = 0, version = 'v1';
        const linker = createTermsLinker({
            config: { networkUrl: 'http://terms.test' }, now: () => at,
            fetchImpl: async () => { fetches++; return { ok: true, status: 200, json: async () => ({ version, terms }) }; },
        });
        const first = await linker.matcher();
        assert.ok(first);
        assert.strictEqual(fetches, 1);
        at += 6 * 60_000;
        const same = await linker.matcher();
        assert.strictEqual(fetches, 2, 'the TTL refresh asks the registry again');
        assert.strictEqual(same, first, 'the same registry version is not compiled again');
        version = 'v2';
        at += 6 * 60_000;
        const next = await linker.matcher();
        assert.strictEqual(fetches, 3);
        assert.notStrictEqual(next, first, 'a new version compiles a new matcher');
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
            const api = (await t.get('/openapi.json')).json();
            const create = api.paths['/api/v1/blogs/{handle}/posts'].post;
            const patch = api.paths['/api/v1/posts/{id}'].patch;
            for (const operation of [create, patch]) {
                assert.strictEqual(operation.requestBody.content['application/json'].schema.properties.autolink.type, 'boolean');
            }
            assert.ok(patch.responses[428], 'published PATCH contract documents missing revision');
            assert.ok(patch.responses[412], 'published PATCH contract still documents stale revision');
            const missing = await t.get(`/api/v1/posts/${post.id}`, { as: alice, method: 'PATCH', json: { autolink: false } });
            assert.strictEqual(missing.status, 428, missing.text);
            const stale = await t.get(`/api/v1/posts/${post.id}`, { as: alice, method: 'PATCH', json: { expected_revision: 0, autolink: false } });
            assert.strictEqual(stale.status, 412, stale.text);
            const edit = await t.get(`/api/v1/posts/${post.id}`, { as: alice, method: 'PATCH', json: { expected_revision: 1, autolink: false } });
            assert.strictEqual(edit.status, 200, edit.text);
            assert.strictEqual(edit.json().revision, 2, 'autolink:false saves as a revision');
            for (const [label, value] of [['null', null], ['string', 'false'], ['number', 1]]) {
                const badCreate = await t.get('/api/v1/blogs/alice/posts', { as: alice, json: { title: `Bad autolink ${label}`, body: 'Body text', autolink: value } });
                assert.strictEqual(badCreate.status, 422, `create rejects autolink: ${label} — ${badCreate.text}`);
                const badEdit = await t.get(`/api/v1/posts/${post.id}`, { as: alice, method: 'PATCH', json: { expected_revision: 2, autolink: value } });
                assert.strictEqual(badEdit.status, 422, `PATCH rejects autolink: ${label} — ${badEdit.text}`);
            }
            const revisions = await t.get(`/api/v1/posts/${post.id}/revisions`, { as: alice });
            assert.strictEqual(revisions.json().revisions.length, 2, 'a rejected autolink creates no revision');
            const kept = await t.get(`/api/v1/posts/${post.id}`, { as: alice, method: 'PATCH', json: { expected_revision: 2, title: 'Hero terms, omitted autolink' } });
            assert.strictEqual(kept.status, 200, kept.text);
            assert.strictEqual(kept.json().revision, 3, 'a title edit that omits autolink keeps the saved choice');
            const keptRev = await t.get(`/api/v1/posts/${post.id}/revisions/3`, { as: alice });
            assert.strictEqual(keptRev.json().revision.fields.autolink, false, 'omitted autolink preserves the saved false');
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
        await check('devblog layout links visible hero prose when there is no summary, shares spacing with body, and claims only rendered links', async () => {
            const made = await t.get('/api/v1/blogs/alice/posts', { as: alice, json: {
                title: 'Devblog spacing', layout: 'devblog', visibility: 'public',
                body: `:::hero{kicker="Terms"}\n# Devblog hero\n\nWe use Connect here.\n:::\n\n## Body\n\n${'filler '.repeat(65)}Cloudflare Tunnel lives far enough later in the visible devblog body.\n`,
            } });
            assert.strictEqual(made.status, 201, made.text);
            const p = made.json().post;
            assert.strictEqual((await t.get(`/api/v1/posts/${p.id}/publish`, { as: alice, json: {} })).status, 200);
            const page = await t.get('/@alice/devblog-spacing');
            assert.strictEqual(page.status, 200, page.text);
            const summary = (page.text.match(/<p class="ovdb-hero-sum">([\s\S]*?)<\/p>/) || [])[1] || '';
            assert.match(summary, /data-ov-term="connect"[^>]*>Connect<\/a>/, 'visible hero prose in the devblog header links');
            assert.match(page.text, /data-ov-term="cloudflare"/, 'a term after the shared 60-word spacing budget links in the body');
            assert.ok(page.text.includes('connect.openvibe.link') && page.text.includes('"DefinedTerm"'), 'rendered hero mention is in JSON-LD');
            assert.strictEqual((page.text.match(/data-ov-term="connect"/g) || []).length, 1, 'hero term linked once');
        });
        const summaryOf = (html) => (html.match(/<p class="ovdb-hero-sum">([\s\S]*?)<\/p>/) || [])[1] || '';
        await check('devblog hero: a paragraph after a nested block stays in the banner and links; a list in the hero is not linked, claimed or counted', async () => {
            const stat = await t.get('/api/v1/blogs/alice/posts', { as: alice, json: {
                title: 'Hero after stat', layout: 'devblog', visibility: 'public',
                body: `:::hero{kicker="Terms"}\n# Hero after stat\n\nWe use Connect here.\n\n:::stat{value="2" label="facts"}\n:::\n\n${'a '.repeat(65)}WHIP links after the nested block.\n:::\n\n## Body\n\nBody text.\n`,
            } });
            assert.strictEqual(stat.status, 201, stat.text);
            const sp = stat.json().post;
            assert.strictEqual((await t.get(`/api/v1/posts/${sp.id}/publish`, { as: alice, json: {} })).status, 200);
            const statPage = await t.get('/@alice/hero-after-stat');
            assert.strictEqual(statPage.status, 200, statPage.text);
            const statSummary = summaryOf(statPage.text);
            assert.match(statSummary, /data-ov-term="connect"[^>]*>Connect<\/a>/, 'the first hero paragraph links in the banner');
            assert.match(statSummary, /data-ov-term="whip"[^>]*>WHIP<\/a>/, 'the paragraph after the nested block is in the banner and links');
            assert.match(statPage.text, /"https:\/\/openvibe\.live\/docs\/whip"/, 'the rendered WHIP link is in the JSON-LD mentions');

            const list = await t.get('/api/v1/blogs/openvibe/posts', { as: t.official, json: {
                title: 'Official hero list', visibility: 'public',
                body: `:::hero{kicker="Terms"}\n# Official hero list\n\nWe use Connect here.\n\n- ${'filler '.repeat(65)}Cloudflare Tunnel in a list\n:::\n\n## Body\n\nCloudflare Tunnel right after the list in the body.\n`,
            } });
            assert.strictEqual(list.status, 201, list.text);
            const lp = list.json().post;
            assert.strictEqual((await t.get(`/api/v1/posts/${lp.id}/publish`, { as: t.official, json: {} })).status, 200);
            const listPage = await t.get('/@openvibe/official-hero-list');
            assert.strictEqual(listPage.status, 200, listPage.text);
            const listSummary = summaryOf(listPage.text);
            assert.match(listSummary, /data-ov-term="connect"[^>]*>Connect<\/a>/, 'the visible hero paragraph links on the official devblog too');
            assert.ok(!listSummary.includes('in a list'), 'the hero list does not spill into the banner');
            assert.ok(!listPage.text.includes('data-ov-term="cloudflare"'), 'a term in the unrendered list is not linked');
            assert.ok(!listPage.text.includes('cloudflare-tunnel'), 'the unrendered list term is not claimed in JSON-LD');
            assert.ok(listPage.text.includes('<p>Cloudflare Tunnel right after the list in the body.</p>'), 'the near body term stays plain: the list spent no spacing budget');
        });
        await check('devblog hero: folded text stays out of the banner and links, with autolink on and off', async () => {
            const made = await t.get('/api/v1/blogs/alice/posts', { as: alice, json: {
                title: 'Hero fold', layout: 'devblog', visibility: 'public',
                body: `:::hero{kicker="Terms"}\n# Hero fold\n\nWe use Connect here.\n\n<details>\n<summary>More</summary>\n\nCloudflare Tunnel lives in the fold.\n\n</details>\n\n${'a '.repeat(65)}WHIP follows the fold.\n:::\n\n## Body\n\nBody text.\n`,
            } });
            assert.strictEqual(made.status, 201, made.text);
            const p = made.json().post;
            assert.strictEqual((await t.get(`/api/v1/posts/${p.id}/publish`, { as: alice, json: {} })).status, 200);
            const page = await t.get('/@alice/hero-fold');
            assert.strictEqual(page.status, 200, page.text);
            const summary = summaryOf(page.text);
            assert.match(summary, /data-ov-term="connect"[^>]*>Connect<\/a>/, 'visible hero prose still links');
            assert.match(summary, /data-ov-term="whip"[^>]*>WHIP<\/a>/, 'the paragraph after the fold is visible and links');
            assert.ok(!summary.includes('lives in the fold'), 'folded hero text does not spill into the banner');
            assert.ok(!page.text.includes('data-ov-term="cloudflare"'), 'folded text is not linked');
            assert.ok(!page.text.includes('cloudflare-tunnel'), 'folded text is not claimed in JSON-LD');

            const edit = await t.get(`/api/v1/posts/${p.id}`, { as: alice, method: 'PATCH', json: { expected_revision: 1, autolink: false } });
            assert.strictEqual(edit.status, 200, edit.text);
            assert.strictEqual((await t.get(`/api/v1/posts/${p.id}/publish`, { as: alice, json: {} })).status, 200);
            const plain = await t.get('/@alice/hero-fold', { as: alice });
            assert.strictEqual(plain.status, 200, plain.text);
            const plainSummary = summaryOf(plain.text);
            assert.ok(!plainSummary.includes('lives in the fold'), 'folded hero text does not spill into the banner with autolink off');
            assert.ok(plainSummary.includes('We use Connect here.'), 'visible hero prose stays in the banner');
            assert.ok(!plain.text.includes('class="ov-term"'), 'autolink:false keeps the text plain');
        });
        await check('devblog layout shares one spacing budget across the visible hero summary and body; an author summary hides the hero term', async () => {
            const shared = await t.get('/api/v1/blogs/alice/posts', { as: alice, json: {
                title: 'Devblog shared budget', layout: 'devblog', visibility: 'public',
                body: `:::hero{kicker="Terms"}\n# Devblog shared\n\nWe use Connect here.\n:::\n\n## Body\n\nCloudflare Tunnel is right after it in the body.\n`,
            } });
            assert.strictEqual(shared.status, 201, shared.text);
            const sp = shared.json().post;
            assert.strictEqual((await t.get(`/api/v1/posts/${sp.id}/publish`, { as: alice, json: {} })).status, 200);
            const sharedPage = await t.get('/@alice/devblog-shared-budget');
            assert.match(sharedPage.text, /<p class="ovdb-hero-sum">[\s\S]*data-ov-term="connect"/);
            assert.ok(!sharedPage.text.includes('data-ov-term="cloudflare"'), 'body term inside the 60-word budget stays plain');
            assert.ok(sharedPage.text.includes('connect.openvibe.link'), 'hero mention is claimed');
            assert.ok(!sharedPage.text.includes('cloudflare-tunnel'), 'unrendered body term is not claimed');

            const hidden = await t.get('/api/v1/blogs/alice/posts', { as: alice, json: {
                title: 'Devblog author summary', layout: 'devblog', visibility: 'public', summary: 'The author summary stays plain.',
                body: `:::hero{kicker="Terms"}\n# Devblog hidden hero\n\nConnect lives in the hidden hero prose.\n:::\n\n## Body\n\n${'filler '.repeat(65)}Cloudflare Tunnel lives in the visible body.\n`,
            } });
            assert.strictEqual(hidden.status, 201, hidden.text);
            const hp = hidden.json().post;
            assert.strictEqual((await t.get(`/api/v1/posts/${hp.id}/publish`, { as: alice, json: {} })).status, 200);
            const hiddenPage = await t.get('/@alice/devblog-author-summary');
            assert.match(hiddenPage.text, /<p class="ovdb-hero-sum">The author summary stays plain\.<\/p>/);
            assert.ok(!hiddenPage.text.includes('data-ov-term="connect"'), 'hidden hero prose is not linked in devblog');
            assert.ok(!hiddenPage.text.includes('connect.openvibe.link'), 'hidden hero term is not claimed in devblog JSON-LD');
            assert.match(hiddenPage.text, /data-ov-term="cloudflare"/, 'visible devblog body still links');
        });
    } finally { await t.close(); }
    done();
})().catch((e) => { console.error(e); process.exit(1); });
