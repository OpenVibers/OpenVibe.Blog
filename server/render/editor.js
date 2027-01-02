'use strict';

/**
 * The editor: plain HTML forms that work without JavaScript. Every form posts to the same origin
 * with the per-session form token (_csrf); sign-in is Network SSO.
 */
const ssr = require('openvibe-publishing/ssr');
const { time } = require('./pages');
const kit = require('openvibe-shared/kit');
const glyphs = require('openvibe-shared/glyphs');
const { asset } = require('./layout');
const { markAttr } = require('./name-mark');
const looks = require('../domain/looks');

const { html: h, raw } = ssr;

const STATE_LABEL = { draft: 'Draft', scheduled: 'Scheduled', published: 'Published', unpublished: 'Unpublished' };
const csrfField = (csrf) => h`<input type="hidden" name="_csrf" value="${csrf}">`;

function flash(msg) {
    if (!msg) return '';
    return h`<p class="notice ${msg.kind === 'error' ? 'error' : ''}" role="${msg.kind === 'error' ? 'alert' : 'status'}">${msg.text}</p>`;
}

function home({ viewer, blogs, csrf, suggestedHandle, message }) {
    const own = blogs.find((b) => b.kind === 'member' && b.role === 'owner');
    return String(h`<h1>Write</h1>
${flash(message)}
${blogs.length ? h`<h2>Your blogs</h2><ul class="blog-list">${blogs.map((b) => h`<li><a href="/write/@${b.handle}">${b.title}</a> <span class="meta">@${b.handle} · ${b.role}</span></li>`)}</ul>` : ''}
${own ? '' : h`<section class="card"><h2>Start your blog</h2>
<p>Your blog lives at <code>/@handle</code> on openvibe.blog and belongs to your OpenVibe account.</p>
<form method="post" action="/write/start">${csrfField(csrf)}
<label for="handle">Handle</label><input id="handle" name="handle" value="${suggestedHandle || ''}" pattern="[a-z0-9][a-z0-9_-]{1,39}" required>
<label for="title">Blog title</label><input id="title" name="title" maxlength="120" value="${suggestedHandle ? `@${suggestedHandle}` : ''}">
<button type="submit">Start my blog</button></form></section>`}
<p class="meta">Signed in as <strong${markAttr({ subject: viewer.subject, username: viewer.user && viewer.user.username })}>${viewer.user && (viewer.user.display_name || viewer.user.username) ? (viewer.user.display_name || viewer.user.username) : viewer.subject}</strong>. · <a href="/write/voice">How I write</a> · <a href="/write/keys">Keys for your bots</a> · <a href="/docs/api">API guide</a></p>`);
}

/** Blog keys (11-29): a bot posts as you. Make, list, revoke; the key itself is shown once, on keyMade. */
function keysPage({ keys = [], csrf, message, baseUrl = 'https://openvibe.blog' }) {
    const when = (ms) => (ms ? time(new Date(Number(ms)).toISOString()) : 'never');
    return String(h`<p><a href="/write">${raw(glyphs.svg('arrow-left', { size: 14 }))} Write</a></p>
<h1>Keys for your bots</h1>
${flash(message)}
<p>A key lets a bot or an AI agent post on your blogs as you, through the <a href="/docs/api">Blog API</a>: drafts, devblog posts with art and sections, edits, publishing. Give it the key and the guide's address, <code>${baseUrl}/docs/api.md</code>. You can revoke a key at any time.</p>
<p class="meta">A key never makes keys and never approves for you: anything that needs a person's review waits for you here. Posts from a key made for an AI say "Written with AI assistance".</p>
<section class="card"><h2>Make a key</h2>
<form method="post" action="/write/keys">${csrfField(csrf)}
<label for="label">What will use it</label><input id="label" name="label" maxlength="60" placeholder="My release bot" required>
<label><input type="checkbox" name="ai" value="1" checked> It is an AI: mark its posts as written with AI assistance</label>
<button type="submit">Make the key</button></form></section>
${keys.length ? h`<h2>Your keys</h2><table class="posts"><thead><tr><th>Name</th><th>Starts with</th><th>Made</th><th>Last used</th><th></th></tr></thead><tbody>
${keys.map((k) => h`<tr><td>${k.label}${k.ai ? h` <span class="meta">AI</span>` : ''}</td><td><code>${k.prefix}…</code></td><td>${when(k.created_at)}</td><td>${when(k.last_used_at)}</td><td>${k.revoked_at ? h`<span class="meta">Revoked</span>` : h`<form method="post" action="/write/keys/${k.id}/revoke">${csrfField(csrf)}<button type="submit" class="secondary">Revoke</button></form>`}</td></tr>`)}
</tbody></table>` : h`<p class="empty">No keys yet.</p>`}`);
}

function keyMade({ key, record, baseUrl = 'https://openvibe.blog' }) {
    return String(h`<h1>Your new key</h1>
<p><strong>Copy it now: it is shown only this once.</strong> Anyone with it can post as you, so keep it where your bot keeps its secrets.</p>
<p><label for="key">${record.label}</label><input id="key" readonly value="${key}" spellcheck="false" autocomplete="off"></p>
<p>Give your bot the key and this guide: <code>${baseUrl}/docs/api.md</code>. It sends the key on every call:</p>
<pre><code>curl ${baseUrl}/api/v1/blogs/YOUR-HANDLE/posts -H "Authorization: Bearer ${key.slice(0, 11)}…"</code></pre>
<p><a class="button" href="/write/keys">Done</a></p>`);
}

const MEDIA_O = 'https://openvibe.media/o/';
const STUDIO_TABS = [['posts', 'Posts', 'list'], ['feed', 'Feed it', 'inbox'], ['covers', 'Covers', 'image'], ['settings', 'Settings', 'gear']];
const SHOW = [['all', 'All'], ['draft', 'Drafts'], ['scheduled', 'Scheduled'], ['published', 'Published']];
const VIS_SHORT = { public: 'Everyone', unlisted: 'Link only', members: 'Members', private: 'Only you' };

function studioViewQuery({ tab, show }) {
    const query = new URLSearchParams();
    if (STUDIO_TABS.some(([id]) => id === tab)) query.set('tab', tab);
    if ((!query.has('tab') || tab === 'posts') && SHOW.some(([id]) => id === show)) query.set('show', show);
    return query;
}

/**
 * The Studio (12-13, plan §11b B5: "one page per blog for drafts, feeds, covers … settings and models; phone first"): the
 * blog's name and its one main action (New post), then four tabs that work without JavaScript (?tab=):
 *   Posts     every post as a card with its cover, its state and who reads it; All, Drafts, Scheduled, Published
 *   Feed it   the notes and links waiting for a draft, and the models drafts and pictures use (notesHtml)
 *   Covers    each post's cover; a new one where Blog draws covers (the official blog), else how to add one
 *   Settings  who reads a new post, and the blog's own settings (title, theme, feeds, members) for its owner
 */
function blogDashboard({ blog, posts, heads, role, csrf, message, publicUrl, defaultAudience = 'public', notesHtml = '', covers = new Map(), coverStyles = null, tab = '', show = '' }) {
    const audienceWords = { public: 'Everyone', unlisted: 'Anyone with the link', private: 'Only me' };
    const writer = role === 'owner' || role === 'editor' || role === 'author';
    const tabs = STUDIO_TABS.filter(([id]) => (id === 'feed' ? Boolean(notesHtml) : id === 'settings' ? writer : true));
    const current = tabs.some(([id]) => id === tab) ? tab : 'posts';
    const icon = (name, size = 16) => raw(glyphs.svg(name, { size }));
    const base = `/write/@${blog.handle}`;
    const titleOf = (p) => (heads.get(p.id) || {}).title || p.slug;
    const coverOf = (p) => (covers.get(p.id) ? MEDIA_O + covers.get(p.id) : null);
    const count = (state) => (state === 'all' ? posts.length : posts.filter((p) => p.state === state).length);
    const tabCount = { posts: posts.length, covers: posts.filter((p) => covers.has(p.id)).length };

    const head = h`<header class="ed-head st-head">
<a class="ed-back" href="/write">${icon('arrow-left', 14)} All your blogs</a>
<div class="ed-titlebar"><h1 class="ed-heading">${blog.title}</h1>
<nav class="ed-tools" aria-label="This blog"><a class="ed-tool" href="${publicUrl}">${icon('eye', 15)}<span>View</span></a>${writer ? h`<a class="ed-tool st-new" href="${base}/new">${icon('plus', 15)}<span>New post</span></a>` : ''}${role === 'owner' && blog.kind === 'official' ? h`<a class="ed-tool title-review-link" href="${base}/title-revisions">Review titles</a>` : ''}</nav></div>
<p class="ed-status"><span>@${blog.handle}</span><span>Your role: ${role}</span>${writer ? h`<span>New posts: ${audienceWords[defaultAudience] || 'Everyone'}</span>` : ''}</p>
</header>`;

    const nav = h`<nav class="st-tabs" aria-label="Studio">${tabs.map(([id, label, glyph]) => h`<a class="st-tab" href="${base}?tab=${id}"${id === current ? raw(' aria-current="page"') : ''}>${icon(glyph, 16)}<span>${label}</span>${tabCount[id] ? h`<small>${tabCount[id]}</small>` : ''}</a>`)}</nav>`;

    let panel;
    if (current === 'feed') panel = raw(String(notesHtml || ''));
    else if (current === 'covers') {
        panel = posts.length ? h`<p class="st-lede">${coverStyles ? 'A new cover is an AI scene in one of the rotating styles, never any writing. It replaces the old one; pick a style in the post\'s editor.' : 'A cover is the picture a post shows in lists and when it is shared. Add one in the post\'s editor: Pictures and files, shown as The cover.'}</p>
<ul class="st-covers">${posts.map((p) => {
            const url = coverOf(p);
            return h`<li class="st-cover"><a class="st-cover-art" href="/write/posts/${p.id}">${url ? h`<img src="${url}" alt="" loading="lazy">` : h`<span class="st-noart">${icon('image', 22)}<span>No cover yet</span></span>`}</a>
<div class="st-cover-foot"><a class="st-cover-title" href="/write/posts/${p.id}">${titleOf(p)}</a>${coverStyles ? h`<form method="post" action="/write/posts/${p.id}/cover">${csrfField(csrf)}<input type="hidden" name="style" value="any"><button type="submit" class="ed-tool st-remake">${icon('spark', 15)}<span>New cover</span></button></form>` : ''}</div></li>`;
        })}</ul>` : h`<p class="empty">No posts yet, so no covers.</p>`;
    } else if (current === 'settings') {
        panel = h`<section class="ed-card st-card" aria-labelledby="st-aud-h"><h2 id="st-aud-h">Who reads a new post</h2>
<form method="post" action="${base}/sharing">${csrfField(csrf)}
<div class="st-choices" role="radiogroup" aria-labelledby="st-aud-h">${[['public', 'Everyone', 'Anyone, and search engines'], ['unlisted', 'Anyone with the link', 'Not listed or searched'], ['private', 'Only me', 'A draft only you see']].map(([v, label, line]) => h`<label class="st-choice"><input type="radio" name="audience" value="${v}"${v === defaultAudience ? raw(' checked') : ''}><span><b>${label}</b><small>${line}</small></span></label>`)}</div>
<label class="ed-check"><input type="checkbox" name="apply" value="1"><span>Apply it to all my existing posts on this blog too</span></label>
<p class="ed-help">This is where each new post starts. Specific people are chosen per post, in its Share sheet.</p>
<button type="submit">Save</button></form></section>
${role === 'owner' ? h`<section class="ed-card st-card" aria-labelledby="st-blog-h"><h2 id="st-blog-h">The blog</h2><p class="ed-help">Its title, theme, feeds and the people who write here.</p><a class="ed-tool" href="${base}/settings">${icon('gear', 15)}<span>Blog settings</span></a></section>` : ''}`;
    } else {
        const which = SHOW.some(([id]) => id === show) ? show : 'all';
        const shown = which === 'all' ? posts : posts.filter((p) => p.state === which);
        panel = posts.length ? h`<nav class="st-chips" aria-label="Show">${SHOW.filter(([id]) => id === 'all' || count(id)).map(([id, label]) => h`<a class="st-chip" href="${base}?tab=posts${id === 'all' ? '' : `&show=${id}`}"${id === which ? raw(' aria-current="true"') : ''}>${label} <small>${count(id)}</small></a>`)}</nav>
${shown.length ? h`<ul class="st-posts">${shown.map((p) => {
            const url = coverOf(p);
            return h`<li><a class="st-post" href="/write/posts/${p.id}"><span class="st-thumb">${url ? h`<img src="${url}" alt="" loading="lazy">` : icon('file', 20)}</span>
<span class="st-post-body"><b class="st-post-title">${titleOf(p)}</b><span class="st-post-meta"><span class="ed-pill is-${p.state}">${STATE_LABEL[p.state] || p.state}</span><span>${VIS_SHORT[p.visibility] || p.visibility}</span><span>${time(p.updated_at)}</span></span></span></a></li>`;
        })}</ul>` : h`<p class="empty">None here.</p>`}` : h`<div class="st-empty"><p><b>No posts yet.</b></p><p class="ed-help">Start one, or give the blog notes and links under Feed it and let AI write the first draft.</p>${writer ? h`<a class="ed-tool st-new" href="${base}/new">${icon('plus', 15)}<span>New post</span></a>` : ''}</div>`;
    }

    return String(h`<link rel="stylesheet" href="${asset('css/editor.css')}"><div class="st-page">${head}
${flash(message)}
${nav}
<section class="st-panel" aria-label="${(tabs.find(([id]) => id === current) || [])[1] || 'Posts'}">${panel}</section></div>`);
}

function titleRevisionsPage({ blog, rows, csrf, message }) {
    const base = `/write/@${blog.handle}/title-revisions`;
    const pending = rows.filter(row => row.draft);
    const ready = rows.filter(row => !row.waiting);
    return String(h`<link rel="stylesheet" href="${asset('css/editor.css')}"><div class="st-page title-revisions"><a class="ed-back" href="/write/@${blog.handle}">Back to the blog</a><h1>Review titles</h1>
${flash(message)}<p>Newest published automatic posts, up to 40. A new title is a draft revision; the published address and text stay as they are. Approval does not publish.</p>
<h2>Prepare draft titles</h2>
${ready.length ? h`<form method="post" action="${base}/prepare">${csrfField(csrf)}<ul class="st-posts">${ready.map(row => h`<li><label class="ed-check"><input type="checkbox" name="selected" value="${row.id}:${row.revision}"><span>${row.title}</span></label><label>Proposed title <input name="title_${row.id}" value="${row.proposed || ''}" maxlength="60" type="text"></label></li>`)}</ul><button class="ed-primary">Save selected drafts</button></form>` : h`<p>No posts ready for a new draft.</p>`}
<h2>Approve draft titles</h2>
${pending.length ? h`<form method="post" action="${base}/approve">${csrfField(csrf)}<ul class="st-posts">${pending.map(row => h`<li><label class="ed-check"><input type="checkbox" name="selected" value="${row.id}:${row.draft}"><span>${row.title} → ${row.proposed}</span></label><a class="ed-tool" href="/write/posts/${row.id}/preview?revision=${row.draft}">Read revision ${row.draft}</a></li>`)}</ul><button class="ed-primary">Approve selected drafts</button></form><form method="post" action="${base}/approve">${csrfField(csrf)}${pending.map(row => h`<input type="hidden" name="selected" value="${row.id}:${row.draft}">`)}<button class="ed-primary">Approve all ${pending.length} listed drafts</button></form>` : h`<p>No title drafts waiting for approval.</p>`}
${rows.some(row => row.waiting && !row.draft) ? h`<h2>Left alone</h2><ul>${rows.filter(row => row.waiting && !row.draft).map(row => h`<li>${row.title} — ${row.reviewed ? 'Already reviewed' : 'Another revision waits'}</li>`)}</ul>` : ''}</div>`);
}

function select(name, options, current) {
    return h`<select id="${name}" name="${name}">${options.map(([v, label]) => (v === current ? h`<option value="${v}" selected>${label}</option>` : h`<option value="${v}">${label}</option>`))}</select>`;
}

/**
 * Feed your blog (12-13, plan §11b B3; the owner: "feed it data or feed it random shit … and it makes its own blog post
 * based on that"): notes and links kept until a draft is written from them; what is waiting, each removable; the draft
 * button; and where a bot or an agent does the same (a key and the API). Works without JavaScript.
 */
/**
 * The two models a person's drafts and pictures use (12-13, plan §11b B4): Shared's model picker, on their own account
 * (Auto, every model with its cost and speed, their own keys and machines). The choice is theirs for that task
 * everywhere OpenVibe runs it.
 */
function modelChoices() {
    const aiChoice = require('openvibe-shared/ov-ai-choice');
    const one = (task, label, title) => h`<div class="feed-blog-model"><span class="meta">${title}</span>${raw(aiChoice.render({ task, label, endpoint: '/api/ai/choices', saveEndpoint: '/api/ai/choices' }))}</div>`;
    return h`<div class="feed-blog-models">${one('blog.draft_post', 'writing a post', 'Writes with')}${one('image.picture', 'pictures', 'Pictures with')}</div>
<link rel="stylesheet" href="/shared/ov-ai-choice.css"><script src="/shared/ov-ai-choice.js" defer></script>`;
}

function notesPanel({ blog, notes = [], csrf, aiOn = false }) {
    const line = (n) => {
        if (n.kind === 'link') return n.body.title ? `${n.body.title} (${n.body.url})` : n.body.url;
        if (n.kind === 'data') return `Data${n.body.label ? `: ${n.body.label}` : ''}`;
        return String(n.body.text || '').split('\n')[0];
    };
    const from = (n) => (n.via === 'key' ? `by ${n.source || 'a key'}` : n.via === 'service' ? `by ${n.source || 'a service'}` : '');
    return h`<section class="feed-blog" id="feed">
<h2>Feed your blog</h2>
<p class="muted">Drop in notes, links or numbers as things happen. When you are ready, OpenVibe.AI writes a post from them in a friendly voice, as a draft for you to review.</p>
${aiOn ? modelChoices() : ''}
<form method="post" action="/write/@${blog.handle}/notes">${csrfField(csrf)}
<label>Notes <textarea name="notes" maxlength="8000" rows="4" placeholder="What happened, what changed, what you want people to know"></textarea></label>
<label>Links <textarea name="links" rows="2" placeholder="One address a line (optional)"></textarea></label>
<div class="feed-blog-actions"><button type="submit" name="then" value="keep">Keep it</button>${aiOn ? h`<button type="submit" name="then" value="draft" class="quiet">Keep it and write a draft</button>` : ''}</div>
</form>
${notes.length ? h`<h3>Waiting to be written about (${notes.length})</h3>
<ul class="feed-blog-list">${notes.slice(0, 50).map((n) => h`<li><span>${line(n).slice(0, 160)}</span>${from(n) ? h` <span class="meta">${from(n)}</span>` : ''}
<form method="post" action="/write/@${blog.handle}/notes/${n.id}/remove" class="inline">${csrfField(csrf)}<button type="submit" class="link">Remove</button></form></li>`)}</ul>
${aiOn ? h`<form method="post" action="/write/@${blog.handle}/notes/draft">${csrfField(csrf)}<button type="submit">Write a draft from these</button></form>` : ''}` : ''}
<p class="meta">Bots and agents can feed it too: make a key at <a href="/write/keys">Keys</a> and send <code>POST /api/v1/blogs/${blog.handle}/notes</code> (<a href="/docs/api.md#7-feed-your-blog">how</a>).</p>
</section>`;
}

/** Draft with AI (only when OpenVibe.AI is configured): a topic, and optionally a brief, tone and audience. */
function aiDraftForm({ blog, csrf }) {
    return h`<details class="ai-draft"><summary>Draft with AI</summary>
<form method="post" action="/write/@${blog.handle}/ai-draft">${csrfField(csrf)}
<p class="muted">OpenVibe.AI writes a first draft. It is saved as a draft marked as AI-written, and is not published or shown to search engines until you review it.</p>
<label>Topic <input name="topic" maxlength="300" required placeholder="What should the post be about?"></label>
<label>Brief <textarea name="brief" maxlength="4000" rows="4" placeholder="Points to cover, links, what to avoid (optional)"></textarea></label>
<label>Tone <input name="tone" maxlength="200" placeholder="e.g. friendly, plain (optional)"></label>
<label>Audience <input name="audience" maxlength="300" placeholder="Who is it for? (optional)"></label>
<button type="submit">Write a draft</button>
</form>
<form method="post" action="/write/@${blog.handle}/devblog">${csrfField(csrf)}
<label>Site <input name="service" required maxlength="64" placeholder="e.g. live"></label>
<p class="muted">Site owners can draft a weekly devblog from meaningful merged changes. A person reviews and publishes it.</p>
<button type="submit">Draft a devblog</button>
</form></details>`;
}

/**
 * The Look card (files plan 0102, C1): a preset for the occasion, each with a small picture of itself, then the knobs
 * over it. Plain radios and selects (no script needed); blog-editor.js only turns the pictures as the knobs move.
 */
const KNOB_WORDS = {
    width: ['Width', { text: 'Text', wide: 'Wide', full: 'Full' }], font: ['Letters', { sans: 'Plain', serif: 'Book', mono: 'Code' }],
    density: ['Spacing', { calm: 'Calm', dense: 'Dense' }], opening: ['Opening', { art: 'Its picture', cover: 'Wide cover', plain: 'No picture' }],
    shelf: ['Files', { end: 'After the text', side: 'At the side', none: 'Not shown' }], backdrop: ['Backdrop', { plain: 'Plain', glow: 'Glow', grid: 'Grid', paper: 'Paper' }],
    contents: ['Contents', { yes: 'Shown', no: 'Hidden' }], numbers: ['Numbers', { yes: 'Numbered', no: 'Plain' }],
};
function lookCard(f, own) {
    const look = f.look || {};
    const pick = (value, name, about) => h`<label class="ed-look-pick"><input type="radio" name="look_preset" value="${value}"${own}${raw((look.preset || '') === value ? ' checked' : '')}>
<span class="lk-pic lk-${value || 'none'}" aria-hidden="true"><i class="lk-t">Aa</i><i class="lk-a"></i><i class="lk-s"></i><i class="lk-l"></i><i class="lk-l"></i><i class="lk-l"></i></span>
<span class="ed-look-name">${name}</span><span class="ed-look-about">${about}</span></label>`;
    // A knob a preset's page does not draw is marked, and hidden while that preset is picked (editor.css), so the card
    // never offers what would do nothing there; the note says it without CSS too.
    const ignoredBy = (k) => {
        const by = Object.keys(looks.TAKES).filter((p) => !looks.takes(p).includes(k));
        return by.length ? ` data-ignored-by="${by.join(' ')}"` : '';
    };
    const knobName = (k) => (k === 'accent' ? 'Colour' : KNOB_WORDS[k][0]);
    const notes = Object.entries(looks.TAKES).map(([p, list]) => `${looks.PRESETS[p].name} takes only ${list.map(knobName).join(' and ')}.`).join(' ');
    const knob = (k) => {
        const [label, words] = KNOB_WORDS[k];
        const now = looks.SWITCHES.includes(k) ? (look[k] === true ? 'yes' : look[k] === false ? 'no' : '') : (look[k] || '');
        return h`<div data-knob="${k}"${raw(ignoredBy(k))}><label for="look_${k}">${label}</label><select id="look_${k}" name="look_${k}"${own}><option value="">The preset's</option>${Object.entries(words).map(([v, w]) => (v === now ? h`<option value="${v}" selected>${w}</option>` : h`<option value="${v}">${w}</option>`))}</select></div>`;
    };
    const attrs = raw(['width', 'font', 'backdrop'].filter((k) => look[k]).map((k) => ` data-${k}="${ssr.escapeHtml(look[k])}"`).join('') + (look.accent != null ? ` style="--pick-h:${Number(look.accent)}" data-accent` : ''));
    return String(h`<section class="ed-card ed-look" aria-labelledby="ed-look-h"><h2 id="ed-look-h">Look</h2>
<fieldset class="ed-looks" data-look-picker${attrs}><legend class="ed-help">What kind of post is it? The whole page takes that look.</legend>
${pick('', 'Usual', "The blog's own")}${Object.entries(looks.PRESETS).map(([k, p]) => pick(k, p.name, p.short))}
</fieldset>
<details class="ed-more"><summary>Fine-tune the look</summary>
<p class="ed-help ed-look-takes">${notes}</p>
<div data-knob="accent"${raw(ignoredBy('accent'))}><label for="look_accent">Colour <span class="meta">0 to 359, empty for the theme's</span></label><input id="look_accent" name="look_accent"${own} type="number" min="0" max="359" inputmode="numeric" value="${look.accent != null ? String(look.accent) : ''}"></div>
<div class="ed-knobs">${Object.keys(KNOB_WORDS).map(knob)}</div>
</details>
</section>`);
}

/**
 * New post and edit form (the same fields). One column for a new post; for an existing post (split: true) the writing
 * stays in the form and the settings go to the editor's side rail as { main, side }, still saved by the same form
 * (HTML form="post-form" ties them to it), so the page works without JavaScript.
 * (12-10, the owner: "this interface is garbage and needs a complete overhaul redesign".)
 */
function postForm({ blog, post, head, terms, series, csrf, message, action, baseUrl = 'https://openvibe.blog', defaultVisibility = 'public', split = false }) {
    const f = head ? head.fields : {};
    const vis = post ? post.visibility : defaultVisibility;
    const owned = split ? ' form="post-form"' : '';
    const own = raw(owned);
    const main = h`<link rel="stylesheet" href="${asset('css/publishing-blocks.css')}">
<link rel="stylesheet" href="${asset('css/blocks.css')}">
<link rel="stylesheet" href="${asset('css/editor.css')}">
<script src="${asset('js/publishing-audio.js')}" defer></script>
${flash(message)}
<form method="post" action="${action}" class="post-form" id="post-form">${csrfField(csrf)}
${head ? h`<input type="hidden" name="expectedRevision" value="${head.number}">` : ''}
<label for="title">Title</label><input id="title" name="title" maxlength="200" required value="${f.title || ''}" class="ed-title-input">
<label for="summary">Summary <span class="meta">shown in lists, feeds and link previews</span></label><input id="summary" name="summary" maxlength="500" value="${f.summary || ''}">
<label for="body">Text</label>
<div class="ov-editor" data-ov-editor data-post="${post ? post.id : ''}" data-csrf="${csrf}" data-preview="/write/preview" data-image="/write/make-image" data-find="/write/find-images">
<div class="ov-editor-bar">
<button type="button" class="ov-editor-btn" data-ov-insert aria-expanded="false">Insert a block <kbd>/</kbd></button>
<button type="button" class="ov-editor-btn" data-ov-outline aria-pressed="false">Outline</button>
<span class="ov-editor-hint">Markdown. Type “/” at the start of a line for blocks; drag the outline to reorder.</span>
</div>
<div class="ov-editor-panel" data-ov-panel hidden></div>
<div class="ov-editor-outline" data-ov-outline-panel hidden></div>
<textarea id="body" name="body" rows="22">${head ? head.content : ''}</textarea>
</div>
<script src="${asset('js/blog-editor.js')}" defer></script>
${split ? '' : raw(settingsFields())}
<div class="ed-save">
<label for="message" class="ed-save-note"><span class="sr-only">What changed</span><input id="message" name="message" maxlength="200" placeholder="What changed? (optional)"></label>
<button type="submit" class="ed-primary">${raw(glyphs.svg('save', { size: 16 }))}<span>${post ? 'Save changes' : 'Save draft'}</span></button>
</div>
</form>`;

    function settingsFields() {
        const addressPath = `/@${blog.handle}/`;
        const addressBase = baseUrl.replace(/^https?:\/\//i, '') + addressPath;
        return String(h`<section class="ed-card" aria-labelledby="ed-read-h"><h2 id="ed-read-h">Who can read it</h2>
<label for="visibility" class="sr-only">Who can read it</label>
<select id="visibility" name="visibility"${own}>${[['public', 'Everyone'], ['unlisted', 'Anyone with the link'], ['members', 'Members only'], ['private', 'Only me']].map(([v, label]) => (v === vis ? h`<option value="${v}" selected>${label}</option>` : h`<option value="${v}">${label}</option>`))}</select>
<p class="ed-help">Anyone with the link: never listed, in feeds or in search. Members: the blog owner's OpenVibe.VIP members.</p>
<label class="ed-switch"><input type="checkbox" role="switch" name="allowComments" value="1"${own}${raw(!post || post.allow_comments ? ' checked' : '')}><span>Comments</span></label>
<input type="hidden" name="allowComments" value="0"${own}>
<label class="ed-switch"><input type="checkbox" role="switch" name="noindex" value="1"${own}${raw(post && post.noindex ? ' checked' : '')}><span>Hide from search engines</span></label>
<input type="hidden" name="noindex" value="0"${own}>
${post ? h`<input type="hidden" name="noindexWas" value="${post.noindex ? 1 : 0}"${own}>` : ''}
<details class="ed-more"><summary>Members-only label</summary>
<label for="entitlementKey" class="sr-only">Members-only label</label><input id="entitlementKey" name="entitlementKey"${own} value="${post && post.entitlement_key ? post.entitlement_key : `vip:${blog.handle}`}">
<p class="ed-help">Used only when the post is for members: OpenVibe.VIP decides who reads it; everyone else sees the title, the summary and a way to join.</p>
</details>
</section>
<section class="ed-card" aria-labelledby="ed-details-h"><h2 id="ed-details-h">Details</h2>
${post ? h`<label for="slug">Address</label>
<div class="ed-slug"><span class="ed-slug-base" title="${addressPath}" aria-hidden="true"><span class="ed-slug-base-text"><bdi dir="ltr">${addressPath}</bdi></span></span><input id="slug" name="slug"${own} value="${post.slug}" pattern="[A-Za-z0-9][A-Za-z0-9\\-]{0,79}" data-published="${post.first_published_at ? '1' : ''}" aria-describedby="ed-full-address"></div>
<p class="ed-full-address" id="ed-full-address"><span class="sr-only">Full address: </span><span data-slug-address="${addressBase}">${addressBase}${post.slug}</span></p>
<button type="button" class="ed-slug-match" data-slug-match hidden>Match the title</button><p class="ed-help">Every old address keeps working: it sends people here. An address another post has used can't be taken.${post.first_published_at ? '' : ' Until the post is published, the address follows the title.'}</p>` : ''}
<label for="tags">Tags</label><input id="tags" name="tags"${own} value="${(terms.tags || []).join(', ')}" placeholder="streaming, release notes">
<label for="categories">Categories</label><input id="categories" name="categories"${own} value="${(terms.categories || []).join(', ')}" placeholder="Devblog, Live > Playback">
<div class="ed-pair">
<div><label for="series">Series</label><input id="series" name="series"${own} value="${series ? series.title : ''}" placeholder="None"></div>
<div><label for="seriesPosition">Part</label><input id="seriesPosition" name="seriesPosition"${own} type="number" min="1" inputmode="numeric" value="${post && post.series_position ? post.series_position : ''}"></div>
</div>
</section>`) + lookCard(f, owned ? raw(owned) : '');
    }
    if (!split) return String(main);
    return { main: String(main), side: settingsFields() };
}

/** What search engines may do with the post, in plain words. */
function gateSummary(decision) {
    if (!decision) return '';
    if (decision.indexable) return 'Search engines can list it';
    const words = { noindex_requested: 'you chose to hide it', not_public: 'not public', members_only: 'members only', unlisted: 'link only',
        ai_generated_unreviewed: 'written with AI and not reviewed by a person yet' };
    const why = decision.reasons.map((r) => words[r.code] || r.detail || String(r.code || '').replace(/_/g, ' ')).filter(Boolean);
    return `Hidden from search engines${why.length ? ` (${why.join('; ')})` : ''}`;
}

const VIS_LABEL = { public: 'Everyone can read it', unlisted: 'Anyone with the link', members: 'Members only', private: 'Only you' };

/** The post's editor: a header with where it stands, the writing on the left, publishing and settings in the rail. */
function editPage(o) {
    const { blog, post, head, published, decision, jobs, attachments, csrf, disclosure, needsReview, publicUrl, canDelete, patchNotes } = o;
    const parts = typeof o.form === 'string' ? { main: o.form, side: '' } : o.form;
    const live = post.state === 'published';
    const behind = live && published && published.number !== head.number;
    const icon = (name) => raw(glyphs.svg(name, { size: 15 }));
    const publishCard = h`<section class="ed-card ed-publish" aria-labelledby="ed-pub-h"><h2 id="ed-pub-h">${live ? 'Live' : STATE_LABEL[post.state] || post.state}</h2>
${live && !behind ? h`<p class="ed-state">Readers see your latest version.</p>` : ''}
${behind ? h`<p class="ed-state">Readers see revision ${published.number}; your latest is revision ${head.number}.</p>` : ''}
${!live && post.state !== 'scheduled' ? h`<p class="ed-state">Not public yet.</p>` : ''}
${!live || behind ? h`<form method="post" action="/write/posts/${post.id}/publish">${csrfField(csrf)}<input type="hidden" name="revision" value="${head.number}"><button type="submit" class="ed-primary ed-wide">${icon('send')}<span>${behind ? 'Publish the latest version' : 'Publish now'}</span></button></form>` : ''}
${jobs.length ? h`<p class="ed-help">Scheduled: ${jobs.map((j) => h`${j.action} of revision ${j.revision || '-'} at ${j.runAt} UTC `)}</p>
<form method="post" action="/write/posts/${post.id}/unschedule">${csrfField(csrf)}<button type="submit" class="ed-quiet">Cancel the schedule</button></form>` : ''}
<details class="ed-more"><summary>${icon('calendar')} Schedule${live && !behind ? ' a republish' : ''}</summary>
<form method="post" action="/write/posts/${post.id}/schedule" class="ed-schedule">${csrfField(csrf)}<input type="hidden" name="revision" value="${head.number}">
<label for="at">Publish at (UTC)</label><input id="at" name="at" type="datetime-local" required><button type="submit" class="ed-quiet">Schedule</button></form>
</details>
${live || post.state === 'scheduled' ? h`<form method="post" action="/write/posts/${post.id}/unpublish">${csrfField(csrf)}<button type="submit" class="ed-quiet ed-wide">Unpublish</button></form>` : ''}
</section>`;
    const mediaCard = h`<section class="ed-card" aria-labelledby="ed-media-h"><h2 id="ed-media-h">Pictures and files</h2>
${attachments.length ? h`<ul class="ed-media">${attachments.map((a) => h`<li><span class="ed-media-name"><code>${a.mediaId}</code> <span class="ed-help">${a.role}${a.broken ? h` · unavailable (${a.brokenReason})` : ''}${a.alt ? h` · “${a.alt}”` : ''}</span></span>
<form method="post" action="/write/posts/${post.id}/media/${a.id}/remove">${csrfField(csrf)}<button type="submit" class="ed-quiet ed-small">Remove</button></form></li>`)}</ul>` : h`<p class="ed-help">Nothing attached. Put a picture in the text with “/” and Image, or attach one from OpenVibe Media.</p>`}
<details class="ed-more"><summary>${icon('image')} Attach from OpenVibe Media</summary>
<form method="post" action="/write/posts/${post.id}/media">${csrfField(csrf)}
<label for="mediaId">Media id</label><input id="mediaId" name="mediaId" placeholder="med_…" required pattern="med_[0-9A-HJKMNP-TV-Z]{26}">
<label for="role">Shown as</label>${select('role', [['inline', 'In the text'], ['cover', 'The cover'], ['gallery', 'A gallery']], 'inline')}
<label for="alt">Describe it (alt text)</label><input id="alt" name="alt" maxlength="1000">
<label for="caption">Caption</label><input id="caption" name="caption" maxlength="2000">
<button type="submit" class="ed-quiet">Attach</button></form>
</details>
</section>`;
    // 12-13 (Blog plan B5; the owner: covers "bland, boring"): the cover, and a new one in a chosen style.
    const coverNow = attachments.find((a) => a.role === 'cover' && !a.broken);
    const coverCard = o.coverStyles ? h`<section class="ed-card ed-cover" aria-labelledby="ed-cover-h"><h2 id="ed-cover-h">Cover</h2>
${coverNow ? h`<img class="ed-cover-img" src="https://openvibe.media/o/${coverNow.mediaId}" alt="The current cover" loading="lazy">` : h`<p class="ed-help">No cover yet.</p>`}
<form method="post" action="/write/posts/${post.id}/cover">${csrfField(csrf)}
<label for="cover-style">Style</label>${select('style', [['any', 'Surprise me'], ...o.coverStyles.map((x) => [x.id, x.name])], 'any')}
<button type="submit" class="ed-quiet ed-wide">${icon('image')} Make a new cover</button>
<p class="ed-help">An AI scene in that style with the post's first picture on it, never any writing. It replaces the cover.</p></form>
</section>` : '';
    const dangerCard = canDelete ? h`<details class="ed-card ed-danger"><summary>${icon('trash')} Delete this post</summary>
<form method="post" action="/write/posts/${post.id}/delete">${csrfField(csrf)}<p class="ed-help">Deleting removes the post and its history for good.</p>
<label class="ed-check"><input type="checkbox" name="confirm" value="1" required><span>I want to delete this post</span></label><button type="submit" class="danger">Delete</button></form>
</details>` : '';
    // Short link (12-17): staff only (o.shortLink is undefined for everyone else); openvibe.blog/<slug> → this post.
    const shortLinkCard = o.shortLink === undefined ? '' : h`<section class="ed-card ed-short"><h2>Short link</h2>
<p class="meta">${o.shortLink ? h`<a href="/${o.shortLink}">openvibe.blog/${o.shortLink}</a> sends people straight here.` : 'A short address on openvibe.blog that sends people straight to this post.'}</p>
<form method="post" action="/write/posts/${post.id}/short-link">${csrfField(csrf)}
<label for="short-slug">Address</label>
<div class="ed-row"><span class="meta">openvibe.blog/</span><input id="short-slug" name="slug" value="${o.shortLink || ''}" pattern="[A-Za-z0-9][A-Za-z0-9\\-]{0,79}" maxlength="80" placeholder="example123" autocomplete="off" spellcheck="false" required></div>
<div class="ed-row"><button type="submit" class="ed-primary">Save</button>${o.shortLink ? h`<button type="submit" name="remove" value="1" class="ed-quiet" formnovalidate>Remove</button>` : ''}</div>
</form></section>`;
    return String(h`<div class="ed-page">
<header class="ed-head">
<a class="ed-back" href="/write/@${blog.handle}">${raw(glyphs.svg('arrow-left', { size: 14 }))} ${blog.title}</a>
<div class="ed-titlebar"><h1 class="ed-heading">${head.fields.title}</h1>
<nav class="ed-tools" aria-label="This post"><a class="ed-tool" href="${publicUrl}">${icon('eye')}<span>View</span></a><a class="ed-tool" href="/write/posts/${post.id}/preview">${icon('search')}<span>Preview</span></a><a class="ed-tool" href="/write/posts/${post.id}/revisions">${icon('history')}<span>History</span></a>${raw(kit.share({ title: head.fields.title, url: publicUrl, text: head.fields.summary || '', kind: 'post', id: post.id }))}</nav></div>
<p class="ed-status"><span class="ed-pill is-${post.state}">${STATE_LABEL[post.state] || post.state}</span><span>${VIS_LABEL[post.visibility] || post.visibility}</span><span>Revision ${head.number}${published ? h`, readers see ${published.number}` : ''}</span>${decision ? h`<span>${gateSummary(decision)}</span>` : ''}</p>
</header>
${disclosure ? h`<p class="disclosure" role="note">${disclosure.long}</p>` : ''}
${needsReview ? h`<section class="ed-card ed-review"><h2>Review needed</h2><p>Revision ${head.number} was written with AI. A person reviews it before it is published or indexed.</p>
<form method="post" action="/write/posts/${post.id}/review">${csrfField(csrf)}<input type="hidden" name="revision" value="${head.number}">
<label for="note">Note</label><input id="note" name="note" maxlength="500">
<div class="ed-row"><button name="decision" value="approved" type="submit" class="ed-primary">Approve revision ${head.number}</button><button name="decision" value="rejected" type="submit" class="ed-quiet">Reject</button></div></form></section>` : ''}
${patchNotes ? raw(patchNotesPanel({ post, draft: patchNotes, csrf })) : ''}
<div class="ed-grid">
<div class="ed-main">${raw(parts.main)}</div>
<aside class="ed-rail" aria-label="Publishing and settings">
${publishCard}
${shortLinkCard}
${raw(parts.side)}
${coverCard}
${mediaCard}
${dangerCard}
</aside>
</div>
</div>`);
}

function revisionsPage({ post, head, revisions, diff, from, to, csrf }) {
    return String(h`<p><a href="/write/posts/${post.id}">${raw(glyphs.svg('arrow-left', { size: 14 }))} Back to the post</a></p>
<h1>History of “${head.fields.title}”</h1>
<form method="get" action="/write/posts/${post.id}/revisions" class="inline">
<label>Compare <input name="from" type="number" min="1" value="${from || ''}"></label> <label>with <input name="to" type="number" min="1" value="${to || ''}"></label> <button type="submit">Diff</button></form>
${diff ? h`<section><h2>Revision ${diff.from} to ${diff.to}</h2>${diff.fields.length ? h`<ul>${diff.fields.map((d) => h`<li>${d.field}: “${d.from}” to “${d.to}”</li>`)}</ul>` : ''}${raw(ssr.diffHtml(diff.content))}</section>` : ''}
<ol class="revisions" reversed>${revisions.map((r) => h`<li><strong>Revision ${r.number}</strong> · ${r.kind}${r.revertedTo ? h` of ${r.revertedTo}` : ''} · ${time(Date.parse(r.createdAt))} · ${(r.meta && r.meta.authorship && r.meta.authorship.mode) || 'human'}${r.message ? h` · ${r.message}` : ''}
${r.number !== head.number ? h`<form method="post" action="/write/posts/${post.id}/revert" class="inline">${csrfField(csrf)}<input type="hidden" name="toRevision" value="${r.number}"><input type="hidden" name="expectedRevision" value="${head.number}"><button type="submit">Restore as a new revision</button></form>` : ''}</li>`)}</ol>`);
}

function settingsPage({ blog, feed, members, people, themes, csrf, message }) {
    return String(h`<p><a href="/write/@${blog.handle}">${raw(glyphs.svg('arrow-left', { size: 14 }))} ${blog.title}</a></p>
<h1>Settings</h1>
${flash(message)}
<form method="post" action="/write/@${blog.handle}/settings" class="card">${csrfField(csrf)}
<h2>Blog</h2>
<label for="title">Title</label><input id="title" name="title" maxlength="120" value="${blog.title}" required>
<label for="description">Description</label><input id="description" name="description" maxlength="500" value="${blog.description || ''}">
<label for="language">Language (BCP 47)</label><input id="language" name="language" value="${blog.language}">
<h2>Theme</h2>
${select('theme', themes.map((t) => [t.id, `${t.name} (${t.mode})`]), blog.theme)}
<h2>Feeds</h2>
<label><input type="checkbox" name="rss" value="1"${raw(feed.rss ? ' checked' : '')}> RSS</label>
<label><input type="checkbox" name="atom" value="1"${raw(feed.atom ? ' checked' : '')}> Atom</label>
<label><input type="checkbox" name="json" value="1"${raw(feed.json ? ' checked' : '')}> JSON Feed</label>
<label for="itemCount">Items per feed</label><input id="itemCount" name="itemCount" type="number" min="1" max="50" value="${feed.item_count}">
<label><input type="checkbox" name="fullContent" value="1"${raw(feed.full_content ? ' checked' : '')}> Full text in feeds (otherwise summaries)</label>
<button type="submit">Save settings</button></form>
<section class="card"><h2>Members</h2>
<ul>${members.map((m) => { const p = people.get(m.subject); return h`<li><span${markAttr({ subject: m.subject, username: p && p.username })}>${p ? p.name : m.subject}</span> <span class="meta">${p && p.username ? `@${p.username}` : m.subject}</span> · ${m.role}
${m.role !== 'owner' || blog.kind === 'official' ? h`<form method="post" action="/write/@${blog.handle}/members/remove" class="inline">${csrfField(csrf)}<input type="hidden" name="subject" value="${m.subject}"><button type="submit">Remove</button></form>` : ''}</li>`; })}</ul>
<form method="post" action="/write/@${blog.handle}/members">${csrfField(csrf)}
<label for="member">Username (someone who has signed in to OpenVibe.Blog) or subject id (usr_…)</label><input id="member" name="member" required>
<label for="role">Role</label>${select('role', [['author', 'Author (own posts)'], ['editor', 'Editor (all posts)'], ['owner', 'Owner']], 'author')}
<button type="submit">Add member</button></form></section>`);
}

module.exports = { titleRevisionsPage, keysPage, keyMade, home, blogDashboard, studioViewQuery, notesPanel, postForm, aiDraftForm, editPage, revisionsPage, settingsPage, gateSummary, patchNotesPanel, voicePage };

/** The reviewer's panel for a Patch notes draft: the story map, the blockers, the warnings and the checklist. */
function patchNotesPanel({ post, draft, csrf }) {
    const checks = (draft && draft.checks) || { blocking: [], warnings: [], checklist: [] };
    const stories = (draft && draft.stories) || [];
    const slop = (checks.blocking || []).filter((b) => b.code === 'slop.phrase');
    const mark = (ok) => (ok ? '✓' : '✗');
    return String(h`<section class="card patch-notes"><h2>Patch notes review</h2>
<p class="meta">This is a draft for review. Publishing is blocked while a hard gate below fails; a person's approval of this revision is also required.</p>
${stories.length ? h`<h3>Story map</h3><ol>${stories.map((s) => h`<li><strong>${s.title}</strong> — ${s.kind}, ${s.sites.length} ${s.sites.length === 1 ? 'site' : 'sites'}${s.commits ? h` · ${s.commits.length} commits` : ''}</li>`)}</ol>` : ''}
${checks.blocking && checks.blocking.length ? h`<div class="notice error" role="alert"><h3>Blocking</h3><ul>${checks.blocking.map((b) => h`<li><code>${b.code}</code> ${b.message}${b.excerpt ? h` <span class="meta">“${b.excerpt}”</span>` : ''}</li>`)}</ul></div>` : h`<p class="notice" role="status">No hard gate is failing.</p>`}
${checks.warnings && checks.warnings.length ? h`<details><summary>${checks.warnings.length} warning${checks.warnings.length === 1 ? '' : 's'}</summary><ul>${checks.warnings.map((w) => h`<li><code>${w.code}</code> ${w.message}${w.detail ? h` <span class="meta">${w.detail}</span>` : ''}</li>`)}</ul></details>` : ''}
<h3>Checklist</h3>
<ul class="checklist">${(checks.checklist || []).map((c) => h`<li>${mark(c.ok)} ${c.label}${c.detail ? h` <span class="meta">(${c.detail})</span>` : ''}</li>`)}</ul>
${draft && draft.override ? h`<p class="meta">Override on record: ${draft.override.reason} (${(draft.override.phrases || []).join(', ')})</p>` : ''}
<form method="post" action="/write/posts/${post.id}/checks">${csrfField(csrf)}
<button type="submit">Run the checks again</button></form>
${slop.length ? h`<form method="post" action="/write/posts/${post.id}/checks">${csrfField(csrf)}
<h3>Override a banned phrase</h3>
<p class="meta">A blocking phrase may be overridden with a reason the reviewer can read. Looks, [TODO], links, alt text and the missing approval cannot.</p>
<label>Phrases</label><select name="phrases" multiple size="${Math.min(6, slop.length)}">${slop.map((b) => h`<option value="${b.phrase}">${b.phrase} — ${b.where}</option>`)}</select>
<label for="override-reason">Reason</label><input id="override-reason" name="reason" maxlength="500" required>
<button type="submit">Override and check again</button></form>` : ''}
</section>`);
}

/** Settings → How I write: the person's card, and the official card they inherit. */
function voicePage({ viewer, mine, official, csrf, message }) {
    const card = (mine && mine.card) || {};
    const field = (name, label, value, hint = '') => h`<label for="voice-${name}">${label}${hint ? h` <span class="meta">(${hint})</span>` : ''}</label><input id="voice-${name}" name="${name}" maxlength="300" value="${value || ''}">`;
    return String(h`<p><a href="/write">${raw(glyphs.svg('arrow-left', { size: 14 }))} Write</a></p>
<h1>How I write</h1>
${flash(message)}
<p class="meta">This card goes into the AI drafting prompt verbatim, with two samples of your writing. It is private unless you publish it on your author page.</p>
${mine && mine.starter ? h`<p class="notice">You have no card yet: this one starts from OpenVibe's way of writing. Change the words to how you write, add your name, and save.</p>` : ''}
<form method="post" action="/write/voice">${csrfField(csrf)}
<label for="voice-text">The card, in your own words</label><textarea id="voice-text" name="text" rows="6" maxlength="1200">${card.text || ''}</textarea>
${field('name', 'Name on the card', card.name)}
${field('role', 'Your role', card.role)}
${field('pov', 'Point of view', card.pov, 'I, we or you')}
${field('audience', 'Who you are talking to', card.audience)}
${field('sentenceLength', 'Sentences', card.sentenceLength)}
${field('humour', 'Humour', card.humour)}
${field('jargon', 'Jargon', card.jargon)}
${field('never', 'Never say', Array.isArray(card.never) ? card.never.join(', ') : card.never, 'comma-separated')}
${field('signoff', 'Sign-off', card.signoff)}
<label><input type="checkbox" name="public" value="1"${raw(mine && mine.public ? ' checked' : '')}> Show this card on my author page</label>
<button type="submit">Save my card</button>
</form>
<section class="card"><h2>The official card</h2><p class="meta">Patch notes use this card unless a developer claims a section with their own.</p><blockquote>${official.card.text}</blockquote></section>`);
}
