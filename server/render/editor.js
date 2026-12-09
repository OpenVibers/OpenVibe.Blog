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
<p class="meta">Signed in as ${viewer.user && (viewer.user.display_name || viewer.user.username) ? (viewer.user.display_name || viewer.user.username) : viewer.subject}. · <a href="/write/voice">How I write</a> · <a href="/write/keys">Keys for your bots</a> · <a href="/docs/api">API guide</a></p>`);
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

function blogDashboard({ blog, posts, heads, role, csrf, message, publicUrl, defaultAudience = 'public' }) {
    const audienceWords = { public: 'Everyone', unlisted: 'Anyone with the link', private: 'Only me' };
    return String(h`<p><a href="/write">${raw(glyphs.svg('arrow-left', { size: 14 }))} All your blogs</a></p>
<h1>${blog.title}</h1>
<p class="meta">@${blog.handle} · your role: ${role} · <a href="${publicUrl}">View the blog</a>${role === 'owner' ? h` · <a href="/write/@${blog.handle}/settings">Settings</a>` : ''}</p>
${flash(message)}
<p><a class="button" href="/write/@${blog.handle}/new">New post</a></p>
${role === 'owner' || role === 'editor' || role === 'author' ? h`<details class="share-default"><summary>New posts: ${audienceWords[defaultAudience] || 'Everyone'}</summary>
<form method="post" action="/write/@${blog.handle}/sharing">${csrfField(csrf)}
<label for="default-audience">Who can read a new post</label>
${select('audience', [['public', 'Everyone'], ['unlisted', 'Anyone with the link'], ['private', 'Only me']], defaultAudience)}
<p class="meta">Specific people is chosen per post in its Share sheet. This is only the starting choice; each post can differ.</p>
<label><input type="checkbox" name="apply" value="1"> Apply it to all my existing posts on this blog too</label>
<button type="submit">Save</button>
</form></details>` : ''}
${posts.length ? h`<table class="posts"><thead><tr><th>Title</th><th>State</th><th>Visibility</th><th>Updated</th></tr></thead><tbody>
${posts.map((p) => h`<tr><td><a href="/write/posts/${p.id}">${(heads.get(p.id) || {}).title || p.slug}</a></td><td>${STATE_LABEL[p.state] || p.state}</td><td>${p.visibility}</td><td>${time(p.updated_at)}</td></tr>`)}
</tbody></table>` : h`<p class="empty">No posts yet.</p>`}`);
}

function select(name, options, current) {
    return h`<select id="${name}" name="${name}">${options.map(([v, label]) => (v === current ? h`<option value="${v}" selected>${label}</option>` : h`<option value="${v}">${label}</option>`))}</select>`;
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

/** New post and edit form (the same fields). */
function postForm({ blog, post, head, terms, series, csrf, message, action, defaultVisibility = 'public' }) {
    const f = head ? head.fields : {};
    const vis = post ? post.visibility : defaultVisibility;
    return String(h`<link rel="stylesheet" href="${asset('css/publishing-blocks.css')}">
<link rel="stylesheet" href="${asset('css/blocks.css')}">
${flash(message)}
<form method="post" action="${action}" class="post-form">${csrfField(csrf)}
${head ? h`<input type="hidden" name="expectedRevision" value="${head.number}">` : ''}
<label for="title">Title</label><input id="title" name="title" maxlength="200" required value="${f.title || ''}">
<label for="summary">Summary <span class="meta">(optional, shown in lists and feeds)</span></label><input id="summary" name="summary" maxlength="500" value="${f.summary || ''}">
<label for="body">Text <span class="meta">(Markdown and blocks; a line <code>[[media:med_…]]</code> places an attached Media object)</span></label>
<div class="ov-editor" data-ov-editor data-post="${post ? post.id : ''}" data-csrf="${csrf}" data-preview="/write/preview" data-image="/write/make-image" data-find="/write/find-images">
<div class="ov-editor-bar">
<button type="button" class="ov-editor-btn" data-ov-insert aria-expanded="false">Insert a block <kbd>/</kbd></button>
<button type="button" class="ov-editor-btn" data-ov-outline aria-pressed="false">Outline</button>
<span class="ov-editor-hint">Type “/” at the start of a line for the block menu; drag the outline to reorder.</span>
</div>
<div class="ov-editor-panel" data-ov-panel hidden></div>
<div class="ov-editor-outline" data-ov-outline-panel hidden></div>
<textarea id="body" name="body" rows="22">${head ? head.content : ''}</textarea>
</div>
<script src="/js/blog-editor.js" defer></script>
${post ? h`<label for="slug">URL slug</label><input id="slug" name="slug" value="${post.slug}" pattern="[a-z0-9][a-z0-9-]{0,79}"><p class="meta">Changing it keeps the old address working (301).</p>` : ''}
<label for="tags">Tags <span class="meta">(comma-separated)</span></label><input id="tags" name="tags" value="${(terms.tags || []).join(', ')}">
<label for="categories">Categories <span class="meta">(comma-separated; "Parent > Child" nests)</span></label><input id="categories" name="categories" value="${(terms.categories || []).join(', ')}">
<label for="series">Series <span class="meta">(title; empty for none)</span></label><input id="series" name="series" value="${series ? series.title : ''}">
<label for="seriesPosition">Part number in the series</label><input id="seriesPosition" name="seriesPosition" type="number" min="1" value="${post && post.series_position ? post.series_position : ''}">
<label for="visibility">Who can read it</label>
${select('visibility', [['public', 'Everyone'], ['unlisted', 'Anyone with the link (never listed, fed or indexed)'], ['members', 'Members only (the blog owner’s OpenVibe.VIP members)'], ['private', 'Only me']], vis)}
<p class="meta">The Share button above opens the same four choices for this one post, and can name specific people (“look at this before I post it”).</p>
<label for="entitlementKey">Gate label for members-only posts <span class="meta">(informational; OpenVibe.VIP decides who reads)</span></label><input id="entitlementKey" name="entitlementKey" value="${post && post.entitlement_key ? post.entitlement_key : `vip:${blog.handle}`}">
<p class="meta">Members-only posts are readable by this blog’s members and staff, and by active OpenVibe.VIP members of the blog’s owner. If the owner defines a perk bound to <code>blog gated_post</code>, members need a plan that includes it; a rule the owner sets for the post on openvibe.vip takes precedence. Everyone else sees the title, the summary above as a teaser, and a link to join — never the text. ${blog.kind === 'official' ? 'The official blog has no VIP owner, so here nobody else is admitted.' : ''}</p>
<label><input type="checkbox" name="allowComments" value="1"${raw(!post || post.allow_comments ? ' checked' : '')}> Comments (public posts only, hosted by OpenVibe.Community)</label>
<label><input type="checkbox" name="noindex" value="1"${raw(post && post.noindex ? ' checked' : '')}> Ask search engines not to index it</label>
<input type="hidden" name="allowComments" value="0">
<label for="message">Revision note <span class="meta">(optional)</span></label><input id="message" name="message" maxlength="200">
<button type="submit">${post ? 'Save revision' : 'Save draft'}</button>
</form>`);
}

function gateSummary(decision) {
    if (!decision) return '';
    if (decision.indexable) return h`<p class="meta">Search engines: indexable (${decision.robots}).</p>`;
    return h`<p class="meta">Search engines: <strong>${decision.robots}</strong> — ${decision.reasons.map((r) => `${r.code}${r.detail ? ` (${r.detail})` : ''}`).join('; ')}.</p>`;
}

function editPage(o) {
    const { blog, post, head, published, decision, jobs, attachments, csrf, disclosure, needsReview, publicUrl, canDelete, patchNotes } = o;
    return String(h`<p><a href="/write/@${blog.handle}">${raw(glyphs.svg('arrow-left', { size: 14 }))} ${blog.title}</a></p>
<h1>${head.fields.title}</h1>
<p class="meta">${STATE_LABEL[post.state] || post.state} · ${post.visibility} · revision ${head.number}${published ? h` · readers see revision ${published.number}` : ''} · <a href="/write/posts/${post.id}/revisions">History</a> · <a href="/write/posts/${post.id}/preview">Preview</a>${post.state === 'published' ? h` · <a href="${publicUrl}">View</a>` : ''}</p>
<p class="post-share">${raw(kit.share({ title: head.fields.title, url: publicUrl, text: head.fields.summary || '', kind: 'post', id: post.id }))}</p>
${disclosure ? h`<p class="disclosure" role="note"><strong>${disclosure.short}.</strong> ${disclosure.long}</p>` : ''}
${raw(gateSummary(decision))}
${patchNotes ? raw(patchNotesPanel({ post, draft: patchNotes, csrf })) : ''}
${needsReview ? h`<section class="card"><h2>Review needed</h2><p>Revision ${head.number} is AI-generated. A person must review it before it can be published or indexed.</p>
<form method="post" action="/write/posts/${post.id}/review">${csrfField(csrf)}<input type="hidden" name="revision" value="${head.number}">
<label for="note">Note</label><input id="note" name="note" maxlength="500">
<button name="decision" value="approved" type="submit">Approve revision ${head.number}</button> <button name="decision" value="rejected" type="submit">Reject</button></form></section>` : ''}
<section class="card actions"><h2>Publish</h2>
<form method="post" action="/write/posts/${post.id}/publish">${csrfField(csrf)}<input type="hidden" name="revision" value="${head.number}"><button type="submit">Publish revision ${head.number} now</button></form>
<form method="post" action="/write/posts/${post.id}/schedule">${csrfField(csrf)}<input type="hidden" name="revision" value="${head.number}">
<label for="at">Publish revision ${head.number} at (UTC)</label><input id="at" name="at" type="datetime-local" required><button type="submit">Schedule</button></form>
${jobs.length ? h`<p class="meta">Scheduled: ${jobs.map((j) => h`${j.action} of revision ${j.revision || '-'} at ${j.runAt} (${j.status}) `)}</p>
<form method="post" action="/write/posts/${post.id}/unschedule">${csrfField(csrf)}<button type="submit">Cancel schedule</button></form>` : ''}
${post.state === 'published' || post.state === 'scheduled' ? h`<form method="post" action="/write/posts/${post.id}/unpublish">${csrfField(csrf)}<button type="submit">Unpublish</button></form>` : ''}
${canDelete ? h`<form method="post" action="/write/posts/${post.id}/delete">${csrfField(csrf)}<label><input type="checkbox" name="confirm" value="1" required> I want to delete this post</label><button type="submit" class="danger">Delete</button></form>` : ''}
</section>
<section class="card"><h2>Media</h2>
${attachments.length ? h`<ul>${attachments.map((a) => h`<li><code>${a.mediaId}</code> · ${a.role}${a.broken ? h` · <strong>unavailable (${a.brokenReason})</strong>` : h` · ${a.state}`}${a.alt ? h` · alt: ${a.alt}` : ''}
<form method="post" action="/write/posts/${post.id}/media/${a.id}/remove" class="inline">${csrfField(csrf)}<button type="submit">Remove</button></form></li>`)}</ul>` : h`<p class="empty">No media attached.</p>`}
<form method="post" action="/write/posts/${post.id}/media">${csrfField(csrf)}
<label for="mediaId">OpenVibe.Media object id</label><input id="mediaId" name="mediaId" placeholder="med_…" required pattern="med_[0-9A-HJKMNP-TV-Z]{26}">
<label for="role">Role</label>${select('role', [['inline', 'Inline'], ['cover', 'Cover'], ['gallery', 'Gallery']], 'inline')}
<label for="alt">Alt text</label><input id="alt" name="alt" maxlength="1000">
<label for="caption">Caption</label><input id="caption" name="caption" maxlength="2000">
<button type="submit">Attach</button></form></section>
<h2>Edit</h2>
${raw(o.form)}`);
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
<ul>${members.map((m) => { const p = people.get(m.subject); return h`<li>${p ? p.name : m.subject} <span class="meta">${p && p.username ? `@${p.username}` : m.subject}</span> · ${m.role}
${m.role !== 'owner' || blog.kind === 'official' ? h`<form method="post" action="/write/@${blog.handle}/members/remove" class="inline">${csrfField(csrf)}<input type="hidden" name="subject" value="${m.subject}"><button type="submit">Remove</button></form>` : ''}</li>`; })}</ul>
<form method="post" action="/write/@${blog.handle}/members">${csrfField(csrf)}
<label for="member">Username (someone who has signed in to OpenVibe.Blog) or subject id (usr_…)</label><input id="member" name="member" required>
<label for="role">Role</label>${select('role', [['author', 'Author (own posts)'], ['editor', 'Editor (all posts)'], ['owner', 'Owner']], 'author')}
<button type="submit">Add member</button></form></section>`);
}

module.exports = { keysPage, keyMade, home, blogDashboard, postForm, aiDraftForm, editPage, revisionsPage, settingsPage, gateSummary, patchNotesPanel, voicePage };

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
