'use strict';

const assert = require('node:assert/strict');
const terms = require('openvibe-shared/ov-terms');
const { postPage } = require('../server/render/pages');
const { openapi } = require('../server/http/openapi');

const defs = [
    { id: 'connect', label: 'Connect', bareStart: true, url: 'https://connect.openvibe.link/' },
    { id: 'whip', label: 'WHIP', bareStart: true, url: 'https://openvibe.live/docs/whip' },
    { id: 'clipped', label: 'Cloudflare Tunnel', url: 'https://openvibe.wiki/glossary/cloudflare-tunnel' },
];
const matcher = terms.compile(defs);
const author = { name: 'Fixture author', url: '/@fixture' };
const hero = (content, body = 'We use WHIP in the body.') => `:::hero{kicker="Terms"}\n# Fictional example\n\n${content}\n:::\n\n## Body\n\n${body}\n`;
const ids = (html) => [...html.matchAll(/data-ov-term="([^"]+)"/g)].map((m) => m[1]);
function page({ kind = 'member', layout, content, summary, autolink = true }) {
    const mentions = [];
    const html = postPage({
        blog: { kind, title: 'Fixture blog' }, blogUrl: '/@fixture',
        post: { id: 'pst_fixture', visibility: 'public', state: 'published' },
        rev: { number: 1, fields: { title: 'Fixture', ...(summary != null ? { summary } : {}), ...(layout ? { layout } : {}) }, content },
        tags: [], categories: [], attachments: [], citations: [], breadcrumbs: [],
        author, urlFor: () => null, jsonUrl: '/fixture.json',
        bodyOptions: autolink ? {
            linkTerms(fragment) {
                const linked = terms.linkHtml(fragment, { matcher, density: 60 });
                mentions.push(...linked.mentions.map((m) => m.id));
                return linked.html;
            },
        } : {},
    });
    const banner = /<p class="ovdb-hero-sum">([\s\S]*?)<\/p>/.exec(html)?.[1] ?? null;
    assert.deepEqual([...new Set(ids(html))].sort(), [...new Set(mentions)].sort(), 'only rendered anchors become mentions');
    return { html, banner, mentions };
}

const samples = {
    'no hero': null,
    'heading only': '',
    'list only': '- We use Connect in the list.\n- Another item.',
    'fold only': '<details><summary>Optional</summary>\n\nWe use Connect in a fold.\n\n</details>',
    'figure only': '[[media:med_01J8Z3Q4R5S6T7V8W9X0Y1Z2A3]]',
    'quote only': '> We use Connect in the quote.',
    'code only': '```text\nWe use Connect in the code.\n```',
};
const variants = [{ kind: 'member', layout: 'devblog' }, { kind: 'official' }];
for (const variant of variants) for (const autolink of [true, false]) {
    for (const [label, content] of Object.entries(samples)) {
        const result = page({
            ...variant, autolink,
            content: content == null ? 'We use WHIP in the body.' : hero(content),
        });
        assert.strictEqual(result.banner, null, `${variant.kind} ${label} must not manufacture a teaser`);
        assert.deepEqual(result.mentions, autolink ? ['whip'] : [], label);
    }
    const authored = 'Original & authored summary. ' + 'words '.repeat(45).trim();
    const authorSummary = page({ ...variant, autolink, summary: authored, content: hero(samples['fold only']) });
    assert.strictEqual(authorSummary.banner, authored.replace('&', '&amp;'), 'author-supplied text is escaped but not capped');
    assert.deepEqual(authorSummary.mentions, autolink ? ['whip'] : []);

    const figureBefore = page({ ...variant, autolink, content: hero(`${samples['figure only']}\n\nWe use Connect here.`) });
    assert.match(figureBefore.banner, /We use (?:<a [^>]+>)?Connect(?:<\/a>)? here\./);
    assert.deepEqual(figureBefore.mentions, autolink ? ['connect'] : [], 'visible hero and near body share one budget');

    const input = `We use [our example](https://example.test/article), **emphasis & text ${'Lorem words '.repeat(750).trim()}** and Cloudflare Tunnel.`;
    const result = page({ ...variant, autolink, content: hero(input, 'We use WHIP and give it room.') });
    const text = result.banner.replace(/<[^>]*>/g, '').replace(/&amp;/g, '&');
    assert.ok(text.length <= 240 && text.length >= 220, `the rendered cap is 240; got ${text.length}`);
    assert.match(text, /…$/);
    assert.match(result.banner, /<a href="https:\/\/example\.test\/article"[^>]*>our example<\/a>/);
    assert.match(result.banner, /<strong>[^]*<\/strong>…$/);
    assert.ok(!result.banner.includes('Cloudflare Tunnel'));
    assert.deepEqual(result.mentions, autolink ? ['whip'] : [], 'an unseen hero term cannot spend the body budget or appear in JSON-LD');

    const near = page({ ...variant, autolink, content: hero(`We use Connect here. ${'truly lengthy filler '.repeat(30)}We use WHIP far into the hero.`) });
    assert.deepEqual(near.mentions, autolink ? ['connect'] : [], 'a capped teaser with less than 60 words does not lend hidden words to a near body term');
    assert.ok(!near.banner.includes('WHIP'), 'the late hero occurrence was actually capped');

    const exact = page({ ...variant, autolink, content: hero('a'.repeat(240)) });
    assert.strictEqual(exact.banner, 'a'.repeat(240), 'an exact-length teaser is not clipped');
    const unicode = page({ ...variant, autolink, content: hero('🎥'.repeat(160)) });
    assert.strictEqual(unicode.banner, `<span data-ov-noterms>${'🎥'.repeat(119)}</span>…`, 'an overlong word preserves complete Unicode characters');
    const entity = page({ ...variant, autolink, content: hero(`We use ${'& '.repeat(123)}more words.`) });
    assert.ok(!/&(?:am|amp)?…$/.test(entity.banner), 'no serialized HTML entity is split');
    assert.ok(entity.banner.replace(/&amp;/g, '&').length <= 240, 'escaped entities cost one visible character');

    const clippedAlias = page({ ...variant, autolink, content: hero(`${'a '.repeat(114)}We use Cloudflare Tunnel-tail beyond the boundary.`) });
    assert.deepEqual(clippedAlias.mentions, autolink ? ['whip'] : [], 'do not link half a word from the cut suffix');
}
const article = page({ kind: 'member', layout: 'article', content: hero(`We use ${'ordinary words '.repeat(60)}Cloudflare Tunnel.`) });
assert.ok(article.html.includes('data-ov-term="clipped"'), 'ordinary article still renders/styles/links its complete hero');
assert.strictEqual(article.banner, null);

const create = openapi().paths['/api/v1/blogs/{handle}/posts'].post;
const edit = openapi().paths['/api/v1/posts/{id}'].patch;
for (const op of [create, edit]) assert.strictEqual(op.requestBody.content['application/json'].schema.properties.autolink.type, 'boolean');
assert.ok(edit.responses[428] && edit.responses[412]);
console.log('Devblog hero terms: both layouts, opt-out, omitted blocks, authored summaries, character budget, markup, ordinary article and API contract passed');
