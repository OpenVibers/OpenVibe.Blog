'use strict';
// Looks for a whole post (files plan 0102, C1): `look` in a revision's fields, a preset for the occasion with knobs over it.
// A post without a look renders byte for byte as it did before looks (six kinds below, hashed on main before looks landed);
// each preset draws its own page; the knobs are checked and kept or cleared as art is; the editor's Look card says them.
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs'), os = require('os'), path = require('path');
const pages = require('../server/render/pages');
const editor = require('../server/render/editor');
const looks = require('../server/domain/looks');

// Six kinds of posts without a look, as the test renders them.
const words = (n) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ');
const MED = 'med_01M8J8KRZZEZFYHP1Q4C0JKFFH', COVER = 'med_01M8J8KRZZEZFYHP1Q4C0JKFFJ';
const post = { id: 'pst_1', visibility: 'public', state: 'published', published_at: 1764288000000, first_published_at: 1764000000000 };
const base = {
    blog: { kind: 'member', title: 'Quinn', handle: 'quinn' }, blogUrl: '/@quinn', author: { name: 'Quinn', url: '/@quinn/authors/quinn' },
    tags: [], categories: [], attachments: [], citations: [], disclosure: null, decisionNote: null, comments: null, canEdit: false,
    urlFor: (id) => `/media/${id}`, breadcrumbs: [{ name: 'Quinn', url: '/@quinn' }, { name: 'A post' }], jsonUrl: '/x.json', series: null, post,
};
const rev = (fields, content) => ({ number: 2, fields: { title: 'A post <with> marks', summary: 'What it is about.', ...fields }, content, createdAt: new Date(1764288000000).toISOString() });
const long = `Opening words.\n\n## First part\n\n${words(200)}\n\n## Second part\n\n> A quote.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n## Third part\n\n\`\`\`\ncode here\n\`\`\`\n`;
const devblogText = `Signing in used to mean signing in again.\n\n## One sign-in, three sites\n\nActor, AI and Network share a sign-in.\n\n[[media:${MED}]]\n\n## Home on a desktop\n\nThe feed takes the whole row.\n`;
const KINDS = {
    'article-short': { ...base, rev: rev({}, 'Just one paragraph.') },
    'article-long': { ...base, canEdit: true, rev: rev({}, long), tags: [{ name: 'news', url: '/t/news' }], categories: [{ name: 'Audits', url: '/c/audits' }],
        attachments: [{ id: 1, role: 'cover', mediaId: COVER, alt: 'Cover', position: 0 }, { id: 2, role: 'gallery', mediaId: MED, alt: 'One', position: 1 }],
        citations: [{ url: 'https://example.org/a', title: 'Source A', quote: { text: 'It said so.' }, retrievedAt: '2026-11-01T00:00:00Z' }],
        series: { title: 'Weekly', url: '/@quinn/series/weekly', position: 2, total: 3, start: 1, prev: { title: 'One', url: '/1' }, next: { title: 'Three', url: '/3' }, items: [{ title: 'One', url: '/1' }, { title: 'Two', url: '/2', current: true }, { title: 'Three', url: '/3' }] } },
    'article-draft-members': { ...base, post: { ...post, state: 'draft', visibility: 'members', published_at: null, first_published_at: null }, rev: rev({ layout: 'article' }, long), decisionNote: 'preview · noindex' },
    'official-devblog': { ...base, blog: { kind: 'official', title: 'The OpenVibe blog', handle: 'openvibe' }, attachments: [{ id: 3, mediaId: MED, role: 'inline', alt: 'The home', caption: 'The home, after', position: 0 }], rev: rev({}, devblogText) },
    'official-article': { ...base, blog: { kind: 'official', title: 'The OpenVibe blog', handle: 'openvibe' }, rev: rev({ layout: 'article' }, devblogText) },
    'member-devblog-art': { ...base, rev: rev({ layout: 'devblog', site: 'quinn', art: { style: 'neon', hue: 280, kicker: 'Update 2' }, sections: [{ heading: 'Home on a desktop', author: { name: 'Arm team' } }] }, devblogText) },
};

// ── A post without a look: byte for byte as before looks (asset versions aside, they follow the files) ──
const BEFORE = {
    'article-short': '8b7dd8cd8b64aaa465f080e4e0001dbb684f07d92ca130f655e9ea9a4cfcd192',
    'article-long': 'de993885c60c17eef189173877bdf77f8bd16a638c1db9560b5fb0075d8939d1',
    'article-draft-members': '3b9532c042151e7b937cd39b0b9a4817893b36178a9e58ca1d60074c6dcda2f9',
    'official-devblog': 'cfbb46f34f3168000129f5e2f4e9e7b50b45d14313b35dea7106f9e7a00070d4',
    'official-article': 'f15d3de6840aaa5fd62cce4d0c30d83d41111b8a79df3a6045c3cfcbdb5d974a',
    'member-devblog-art': 'db8cd50a2c83ccdda10336f657df5e7ddd7d012e21fbf7e00e6d7f4217b1597e',
};
const unversioned = (html) => html.replace(/\?v=[0-9a-f]{10}|\?v=dev/g, '?v=');
for (const [kind, o] of Object.entries(KINDS)) {
    const html = unversioned(pages.postPage(o));
    const got = crypto.createHash('sha256').update(html).digest('hex');
    if (got !== BEFORE[kind]) {
        const file = path.join(os.tmpdir(), `blog-no-look-${kind}.html`);
        fs.writeFileSync(file, html);
        assert.fail(`${kind}: a post without a look renders differently (${got}, written to ${file}). If a change outside looks did this on purpose, put the new hash here.`);
    }
    assert.ok(!html.includes('looks.css') && !/\blook-/.test(html), `${kind}: no look stylesheet or look class without a look`);
}
// layout means the presets story and devblog: the same page shape as asking for them.
const shape = (html) => (html.includes('class="post post-devblog') ? 'devblog' : html.includes('class="post-wrap') ? 'article' : '?');
for (const [kind, preset] of [['official-article', 'story'], ['official-devblog', 'devblog'], ['member-devblog-art', 'devblog'], ['article-short', 'story']]) {
    const o = KINDS[kind];
    assert.strictEqual(shape(pages.postPage({ ...o, rev: { ...o.rev, fields: { ...o.rev.fields, look: { preset } } } })), shape(pages.postPage(o)), `${kind}: the preset ${preset} is the page its layout gives`);
}

// ── The rules: kept or cleared as art is ──
const thrown = (fn) => { try { fn(); } catch (e) { return `${e.status} ${e.code}`; } return 'no error'; };
assert.strictEqual(looks.clean(undefined, undefined), null, 'no look stays none');
assert.deepStrictEqual(looks.clean({ preset: 'report', accent: 570, width: 'full', contents: false, bogus: 1 }), { preset: 'report', accent: 210, width: 'full', contents: false }, 'unknown fields are dropped, the hue wraps');
const head = { preset: 'report', accent: 210, width: 'full' };
assert.deepStrictEqual(looks.clean(undefined, head), head, 'an edit that does not name the look keeps it');
assert.deepStrictEqual(looks.clean({ font: 'serif' }, head), { ...head, font: 'serif' }, 'a part changes only that part');
assert.deepStrictEqual(looks.clean({ width: null }, head), { preset: 'report', accent: 210 }, 'a knob sent as null goes back to the preset');
assert.deepStrictEqual(looks.clean({ preset: 'guide' }, head), { ...head, preset: 'guide' }, 'a new preset keeps the chosen knobs');
assert.strictEqual(looks.clean(null, head), null, 'null clears it');
assert.strictEqual(thrown(() => looks.clean({ accent: 20 })), '422 post.look', 'a first look names its preset');
assert.strictEqual(thrown(() => looks.clean({ preset: 'poster' })), '422 post.look');
assert.strictEqual(thrown(() => looks.clean({ preset: 'note', width: 'huge' })), '422 post.look');
assert.strictEqual(thrown(() => looks.clean({ preset: 'note', numbers: 'yes' })), '422 post.look');
assert.strictEqual(thrown(() => looks.clean(['report'])), '422 post.look');
assert.deepStrictEqual(looks.resolve({ look: { preset: 'note', font: 'mono' } }), { preset: 'note', ...Object.fromEntries(Object.entries(looks.PRESETS.note).filter(([k]) => !['name', 'about', 'short'].includes(k))), accent: null, font: 'mono' });
assert.strictEqual(looks.resolve({ layout: 'devblog' }), null, 'a layout alone is no look: the page stays as it was');
assert.deepStrictEqual(looks.fromForm({ look_preset: 'guide', look_accent: '40', look_width: '', look_numbers: 'no', look_contents: 'yes' }), { preset: 'guide', accent: '40', width: null, numbers: false, contents: true });
// The editor's empty Colour and "The preset's" go back to the preset's over a stored look; a knob the form lacks stays.
assert.deepStrictEqual(looks.clean(looks.fromForm({ look_preset: 'report', look_accent: '', look_width: '' }), head), { preset: 'report' }, 'a knob cleared in the editor goes back to the preset');
assert.deepStrictEqual(looks.clean(looks.fromForm({ look_preset: 'report', look_accent: '' }), head), { preset: 'report', width: 'full' }, 'a knob the form does not carry is kept');
assert.strictEqual(looks.fromForm({ look_preset: '' }), null, '"Usual" in the editor clears the look');
assert.strictEqual(looks.fromForm({ title: 'x' }), undefined, 'a form without the card leaves the look alone');

// ── Each preset draws its own page ──
const FILE = 'med_01M8J8KRZZEZFYHP1Q4C0JKFFK';
const withFiles = { ...KINDS['article-long'], attachments: [...KINDS['article-long'].attachments, { id: 9, role: 'file', mediaId: FILE, caption: 'accounts.csv', position: 2 }] };
const page = (look, o = withFiles) => pages.postPage({ ...o, rev: { ...o.rev, fields: { ...o.rev.fields, look } } });
for (const preset of Object.keys(looks.PRESETS)) {
    const html = page({ preset });
    assert.ok(html.includes('href="/css/looks.css?v='), `${preset}: loads the looks stylesheet`);
    assert.ok(html.includes(`look look-${preset}`), `${preset}: says its preset`);
    assert.ok(html.includes(`data-files="${FILE}"`), `${preset}: draws the shelf for a file`);
}
{
    const report = page({ preset: 'report', accent: 210 });
    const rail = report.match(/<aside class="toc-rail look-side"[\s\S]*?<\/aside>/)[0];
    assert.ok(/<dt>Published<\/dt><dd>November 24, 2025<\/dd>[\s\S]*<dt>Files<\/dt><dd>1<\/dd>/.test(rail) && rail.includes('href="#second-part"') && rail.includes('accounts.csv'), 'the report\'s side: facts, contents, files');
    const fold = report.match(/<details class="toc-fold look-fold">[\s\S]*?<\/details>/)[0];
    assert.ok(fold.includes('About this report <span>3 sections · 1 file</span>') && fold.includes('accounts.csv') && fold.includes('<dt>Reading</dt>'), 'the same side as one fold');
    assert.ok(report.indexOf('look-fold') < report.indexOf('class="post-body"'), 'the fold stands above the text');
    assert.ok(report.includes('data-look-numbers') && report.includes('style="--look-h:210"') && report.includes('data-look-width="wide"'), 'numbered, its colour, wide');
    assert.ok(!report.includes('<figure class="ov-figure'), 'a report opens plain: no cover at the top');
    assert.ok(!/<section class="look-shelf"[^>]*>[\s\S]*?<\/section>\n<div class="gallery">/.test(report) && (report.match(/data-look-shelf="side"/g) || []).length === 2, 'its files stand at the side, not after the text');
    assert.ok(!report.includes('<nav class="toc-rail"'), 'one side column, not the contents rail beside it');
}
{
    const story = page({ preset: 'story', opening: 'cover', shelf: 'none' });
    assert.ok(story.includes('data-media-id="med_01M8J8KRZZEZFYHP1Q4C0JKFFJ"') && !story.includes('look-shelf'), 'a story keeps its cover; shelf none draws no files');
    assert.ok(story.includes('<nav class="toc-rail"') && !story.includes('look-side'), 'its contents as before, three sections on');
    const note = page({ preset: 'note' }, KINDS['article-long']);
    assert.ok(!note.includes('toc-rail') && !note.includes('look-shelf'), 'a note has no contents, and no shelf without files');
    const guide = page({ preset: 'guide' }, { ...KINDS['article-short'], rev: { ...KINDS['article-short'].rev, content: '## Only step\n\nDo it.' } });
    assert.ok(guide.includes('class="post-wrap has-toc look look-guide"') && guide.includes('href="#only-step"'), 'a guide lists its contents from one section on');
    const side = page({ preset: 'data', shelf: 'side' });
    assert.ok(side.includes('About this post <span>1 file</span>') && !side.includes('<dt>'), 'a shelf at the side on another preset: files only, no facts');
    const bare = page({ preset: 'report', shelf: 'none' });
    const facts = bare.match(/<dl class="look-facts">[\s\S]*?<\/dl>/)[0];
    assert.ok(!facts.includes('<dt>Files</dt>') && facts.includes('<dt>Sections</dt>') && !bare.includes('look-shelf') && !bare.includes('accounts.csv'), 'a report with shelf none draws no files and its facts count none');
    assert.ok(bare.includes('About this report <span>3 sections</span>'), 'nor does its fold');
    const devblog = page({ preset: 'devblog', accent: 40 }, { ...KINDS['member-devblog-art'], attachments: withFiles.attachments });
    assert.ok(devblog.includes('class="post post-devblog look look-devblog"') && devblog.includes('--ovdb-h:40') && devblog.includes(`data-files="${FILE}"`), 'devblog takes the accent as its hue, and its shelf');
    const official = page({ preset: 'report' }, KINDS['official-devblog']);
    assert.ok(official.includes('look-report') && !official.includes('post-devblog'), 'a look wins over the official blog\'s devblog default');
}

// ── What the devblog page draws is what looks.TAKES says (the editor and the guide say it from there) ──
{
    const dev = { ...KINDS['member-devblog-art'], attachments: withFiles.attachments };
    const preset = looks.PRESETS.devblog;
    const other = (k) => (k === 'accent' ? 40 : looks.SWITCHES.includes(k) ? preset[k] !== true : k === 'shelf' ? 'none' : looks.CHOICES[k].find((v) => v !== preset[k]));
    const plain = page({ preset: 'devblog' }, dev);
    for (const k of looks.KNOBS) {
        const changed = page({ preset: 'devblog', [k]: other(k) }, dev) !== plain;
        assert.strictEqual(changed, looks.takes('devblog').includes(k), `devblog ${changed ? 'draws' : 'ignores'} ${k}: looks.TAKES must say so`);
    }
    assert.deepStrictEqual(looks.takes('report'), looks.KNOBS, 'the other presets take every knob');
}

// ── The editor's Look card ──
{
    const form = (fields) => editor.postForm({ blog: { handle: 'quinn' }, post: { id: 'pst_1', visibility: 'public', slug: 'x', allow_comments: 1 }, head: { number: 2, content: '', fields: { title: 'T', ...fields } }, terms: {}, series: null, csrf: 'c', action: '/write/posts/pst_1', split: true }).side;
    const card = form({ look: { preset: 'report', accent: 210, numbers: false } });
    assert.strictEqual((card.match(/name="look_preset"/g) || []).length, 1 + Object.keys(looks.PRESETS).length, 'a choice per preset, and the blog\'s usual');
    assert.ok(/value="report" form="post-form" checked>/.test(card) && card.includes('<span class="lk-pic lk-report"'), 'the chosen preset, with its picture');
    assert.ok(card.includes('style="--pick-h:210" data-accent') && /<option value="no" selected>Plain<\/option>/.test(card) && card.includes('name="look_accent" form="post-form" type="number" min="0" max="359" inputmode="numeric" value="210"'), 'the knobs say what was chosen');
    assert.ok(/value="" form="post-form" checked>/.test(form({})), 'a post without a look: Usual');
    const dev = form({ look: { preset: 'devblog' } });
    for (const k of looks.KNOBS) {
        const marked = new RegExp(`<div data-knob="${k}" data-ignored-by="devblog">`).test(dev);
        assert.strictEqual(marked, !looks.takes('devblog').includes(k), `${k}: marked as not drawn on a devblog page only when it is not`);
    }
    assert.ok(dev.includes('<p class="ed-help ed-look-takes">Devblog takes only Colour and Files.</p>'), 'the card says what devblog takes');
    const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'editor.css'), 'utf8');
    assert.ok(css.includes('.ed-look:has(input[name="look_preset"][value="devblog"]:checked) [data-ignored-by~="devblog"] { display: none; }'), 'and hides those knobs while devblog is picked');
}
console.log('Looks: posts without a look unchanged; presets, knobs, side fold, shelf, what devblog takes and the editor card');
