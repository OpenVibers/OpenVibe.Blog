'use strict';
/**
 * Patch notes v2, step 7 and §3.1: the post template, written from the story map.
 *
 * compose() writes the deterministic draft: title (5–9 words, no counts), dek (one sentence for the feed), the
 * short version (three player outcomes), one H2 per top workstream with what changed, why and how to see it,
 * Under the hood for chores, What's next from open PRs (at most three, each linked), and the full list in a
 * collapsible block — the only place commit subjects appear. When OpenVibe.AI is configured, the same material
 * goes to blog.draft_post as numbered sources plus the voice card and the two newest published posts, and the
 * answer replaces the story prose; the tail (list, next, sign-off) stays deterministic. Either way the result is
 * a DRAFT: this module never publishes.
 *
 * v3 (11-29, the owner: "shows like old news … these features have been part of the site for a long time"): no canned
 * October prose. v2 wrote the same paragraphs about the sign-in rollout and the 42-home tap audit for any day whose
 * commits said "auth" or "touch", and the AI rewrote them as that day's news. Every section now comes from the day's
 * commits, and the AI brief lists each story's actual changes with the rule that an existing feature is never news.
 */
const { siteLabel, normaliseSubject } = require('./text');
const { sitesSentence } = require('./stories');

const cap = (s) => String(s || '').charAt(0).toUpperCase() + String(s || '').slice(1);
const lowerFirst = (s) => (s ? s.charAt(0).toLowerCase() + s.slice(1) : s);
const sentence = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const forPost = (stories) => [...stories];

/** The deterministic title: the top story, or the top two when both are short. */
function titleFor(stories) {
    const [a, b] = forPost(stories).map((s) => String(s.title || '').replace(/[.…]+$/, '').split(':').pop().trim());
    if (a && b && `${a} and ${lowerFirst(b)}`.split(/\s+/).length <= 9) return cap(`${a}, and ${lowerFirst(b)}`);
    return cap(a || 'What changed this round');
}

function dekFor(stories) {
    const top = forPost(stories).slice(0, 2).map((s) => lowerFirst(String(s.title || '').replace(/[.…]+$/, '')));
    const text = top.length === 2 ? `${top[0]}; and ${top[1]}` : top[0] || 'The changes this round, with the numbers and the links';
    return `${cap(text)}.`;
}

function introFor(stories) {
    const n = stories.length;
    return `${cap(n === 1 ? 'one change' : `${n} changes`)} worth a look this round. The short version, then the details.`;
}

function shortVersionFor(stories) {
    return forPost(stories).slice(0, 3).map((s) => `${String(s.title).replace(/[.…]+$/, '')}.`);
}

function movedAndPinned(entries) {
    const pinned = entries.filter((e) => /^pin\b/i.test(String(e.subject || '').trim()));
    const moved = entries.length - pinned.length;
    return { moved, pinned: pinned.length };
}

/** The first sentences of a commit body that carry the reason or a measurement. */
function factsOf(entry, max = 2) {
    const lines = String(entry.body || entry.message_body || '')
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l && !/^[-*]\s/.test(l) && !/^(what this buys|the site's own copy|move the site's own copy)/i.test(l) && l.length > 40)
        // A squash merge's body starts with the subject again: that is the list's line, not a fact.
        .filter((l) => !/\(#\d+\)\s*$/.test(l) && !l.toLowerCase().startsWith(normaliseSubject(entry).toLowerCase().slice(0, 30)))
        // A line the phrase check would stop (a commit's own jargon: "entry", "fleet audit") is not quoted to readers
        // (11-29: the 7 November update could not be rewritten, AI or not, because its facts carried "entry").
        .filter((l) => !require('./slop').scan({ body: l }).blocking.length);
    return lines.slice(0, max).map(sentence);
}

function sectionFor(story) {
    const sites = sitesSentence(story.entries);
    const n = story.entries.length;
    // Commit subjects stay in the full list (they carry jargon the story must not): the section says what the commit
    // bodies say, and where to see it.
    const facts = [...new Set(story.entries.flatMap((e) => factsOf(e, 1)))].slice(0, 3);
    return [
        facts.length ? facts.join(' ') : `${n === 1 ? 'One change' : `${cap(String(n))} changes`} on ${sites}; each is in the full list below.`,
        '',
        story.sites.length <= 3 ? `To see it, open ${sites}.` : `On ${story.sites.length} sites: ${sites}.`,
    ];
}

function underTheHood(chores) {
    if (!chores.length) return '';
    const versions = new Map();
    let docs = 0;
    for (const e of chores) {
        const subject = String(e.subject || '');
        const v = subject.match(/openvibe-(shared|sdk|contracts|publishing)\s+(v\d+\.\d+\.\d+)/i);
        if (/in the docs|documentation|readme/i.test(subject)) { docs++; continue; }
        if (v) {
            const key = `openvibe-${v[1].toLowerCase()} ${v[2].toLowerCase()}`;
            versions.set(key, (versions.get(key) || 0) + 1);
        }
    }
    const parts = [...versions.entries()].map(([v, n]) => `${v} on ${n} ${n === 1 ? 'site' : 'sites'}`);
    if (docs) parts.push(`docs on ${docs} ${docs === 1 ? 'site' : 'sites'}`);
    const what = parts.length ? parts.join(', ') : `${chores.length} housekeeping ${chores.length === 1 ? 'commit' : 'commits'}`;
    return `## Under the hood\n\nThe batch also carried ${what}. Lockfiles, version strings and docs only: no new user-facing change, so they get this paragraph instead of a heading each.\n`;
}

function labelForPull(p) {
    const m = String(p.title || '').match(/^([A-Za-z][A-Za-z .-]{1,24}):\s+(.+)$/);
    if (m) return { label: m[1].trim(), text: m[2].trim() };
    return { label: 'Next', text: String(p.title) };
}

/** The open PRs worth naming: user-facing work, never a version bump, at most `max`. */
function nextItems(pulls = [], max = 3) {
    const pin = /^(?:openvibe-(?:shared|sdk|contracts|publishing)\s+v?\d|pin\b|bump\b)|openvibe-(?:shared|sdk|contracts|publishing)\s+v?\d+(?:\.\d+)*\s*\((?:was|from)\b/i;
    const seen = new Set();
    return pulls
        .filter((p) => p && p.url && /^https:\/\/github\.com\/OpenVibers\/[^/]+\/pull\/\d+$/.test(p.url))
        .filter((p) => !pin.test(String(p.title || '')))
        .filter((p) => { const k = String(p.title || '').toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; })
        .slice(0, max);
}

function whatsNext(pulls) {
    const items = nextItems(pulls);
    if (!items.length) return '';
    const lines = items.map((p) => {
        const { label, text } = labelForPull(p);
        const cleanText = text.replace(/^v?\d+\.\d+\.\d+:\s*/, '').replace(/\.$/, '');
        return `- **${label}, open PR:** ${cleanText} ([#${p.number}](${p.url})).`;
    });
    return `## What's next\n\n${lines.join('\n')}\n`;
}

/** The user-visible changes outside the top stories: one line each, no commit subjects. */
function alsoShipped(also = []) {
    if (!also.length) return '';
    const lines = [...also]
        .sort((a, b) => siteLabel(a).localeCompare(siteLabel(b)) || String(a.subject).localeCompare(String(b.subject)))
        .map((e) => `- **${siteLabel(e)}:** ${lowerFirst(normaliseSubject(e)).replace(/\.$/, '')}.`);
    return `## Also shipped\n\n${lines.join('\n')}\n`;
}

function fullList(map, stories) {
    const link = (e) => `- [${sentence(e.subject)}](${e.url || `https://github.com/${e.repo}/commit/${e.sha}`})`;
    const bySite = (list) => [...list].sort((a, b) => siteLabel(a).localeCompare(siteLabel(b)) || String(a.subject).localeCompare(String(b.subject)));
    const out = ['## The full list', '', '<details>', '<summary>The commits behind these stories</summary>', ''];
    for (const s of stories) {
        out.push(`**${s.title}**`);
        out.push(...bySite(s.entries).map(link));
        out.push('');
    }
    if (map.also.length) {
        out.push('**Also shipped**');
        out.push(...bySite(map.also).map(link));
        out.push('');
    }
    if (map.internal.length) {
        out.push('**Internal**');
        out.push(...bySite(map.internal).map(link));
        out.push('');
    }
    if (map.chores.length) {
        out.push('**Under the hood**');
        out.push(...bySite(map.chores).map(link));
        out.push('');
    }
    out.push('</details>');
    return out.join('\n');
}

/** The whole post, deterministically. */
function compose({ map, voice, pulls = [] }) {
    const stories = map.stories;
    const signoff = (voice && voice.card && voice.card.signoff) || '— the OpenVibe crew';
    if (!stories.length) {
        const body = [map.also.length ? alsoShipped(map.also) : underTheHood(map.chores), fullList(map, []), '', signoff].filter((x) => x != null).join('\n');
        return {
            title: map.also.length ? cap(normaliseSubject(map.also[0])) : 'The package versions moved',
            dek: map.also.length ? 'The smaller changes this round, one line each, with the links below.' : 'Housekeeping only this round: package versions, lockfiles and docs, with no new user-facing change.',
            body: body.replace(/\n{3,}/g, '\n\n').trim(), tags: ['patch-notes'],
        };
    }
    const title = titleFor(stories);
    const dek = dekFor(stories);
    const body = [
        introFor(stories), '',
        '## The short version', '',
        ...shortVersionFor(stories).map((b) => `- ${b}`), '',
        ...forPost(stories).flatMap((s) => [`## ${s.title}`, '', ...sectionFor(s, {}), '']),
        alsoShipped(map.also),
        underTheHood(map.chores),
        whatsNext(pulls),
        fullList(map, stories),
        '',
        (voice && voice.card && voice.card.signoff) || '— the OpenVibe crew',
    ].filter((line) => line !== null && line !== undefined).join('\n');
    return { title, dek, body: body.replace(/\n{3,}/g, '\n\n').trim(), tags: ['patch-notes'] };
}

/** The brief the AI gets: the template, the voice card and the story map (4,000 chars is the workflow's limit). */
function briefFor({ map, voice, blog, recent = [] }) {
    // Each story with its own changes: the AI writes from what the commits say changed, not from a cluster's name.
    const storyLines = map.stories.map((s, i) => {
        const facts = [...new Set(s.entries.flatMap((e) => factsOf(e, 1)))].slice(0, 2).join(' ');
        const changes = [...new Set(s.entries.map((e) => normaliseSubject(e).replace(/\s+/g, ' ')))].slice(0, 4).map((c) => `"${c.slice(0, 110)}"`).join('; ');
        return `${i + 1}. ${s.title} (${s.kind}; ${s.sites.length} ${s.sites.length === 1 ? 'site' : 'sites'}: ${sitesSentence(s.entries)}). Changes: ${changes}.${facts ? ` Evidence: ${facts.slice(0, 160)}` : ''}`;
    });
    const text = [
        `Draft the Patch notes post for @${blog.handle}, in the voice card below. The numbered sources are the commits (source_type git.commit) and two recent posts in this voice (blog.post.sample). Use only them. Put anything you cannot support in gaps; invent nothing.`,
        '',
        'What is news (the most important rule):',
        '- Write only what these commits change, as a change: "openvibe.expert now has its own sign-in", "deep search answers 92 of 200, up from 87". Every OpenVibe site, signing in once across them, the design system, chat, streams, Tools, Codes and the agents have existed for months: never present one of them as new, launched, opened up or arriving.',
        '- Call something new only when a commit adds it (its words say adds, new, first, its own, or it names a page, a harness or a site that did not exist). Otherwise it is an improvement or a fix to something people already use: say what is different today.',
        '- Each section heading names its change in plain words a member would recognise, close to the commits\' own subjects. Never a heading the changes do not support.',
        '- The title and every bullet must be true to the changes: check each word against them (a 12px minimum makes small text larger, not smaller; a fix is not a launch).',
        '- These rules are for you, not the reader: never write about them (no "not new", "not a new arrival", "this is an improvement"). Just say what changed.',
        '- Vary how sections open: never start two paragraphs the same way (no "The reason is" twice).',
        '',
        'Template, exactly:',
        '- title: a headline a person wants to click, 3 to 7 words, at most 48 characters: what they get or can do now, said the way a friend would tell them ("Pictures send in one tap", "Your chat finally looks right", "Go live from your phone"). ONE idea, the best one: never a list, no commas, no semicolons, no "and" joining changes. No technical words (px, export, sync, endpoint, API, cache, badge, render, migration, component), no counts, no versions, no "Patch notes:" prefix.',
        ...(recent.length ? [`- The title is new: it names what is NEW this round and shares no lead word or framing with the recent titles below (never "X lands", "X opens up", "One sign-in …" again when a recent title used it). Recent titles: ${recent.slice(0, 10).map((t) => `"${String(t).slice(0, 90)}"`).join('; ')}.`] : []),
        '- dek: one sentence, 20–35 words, the top two changes and who they are for.',
        '- body: a two-sentence intro; "## The short version" with 3 bullets, each a player outcome that stands alone, from the first stories; then one "## <what changed>" section for EVERY story below, in the order given (the first is the most important), each saying what changed, why, and how to see it. No repository names, no commit subjects, no PR numbers, no "workstream", "pin", "fleet audit" or "shipped" as a noun in the story.',
        '- Do not write "Under the hood", "What\'s next", "Thanks" or "The full list": they are added after your text. Do not sign off.',
        '- No adjectives about the work. A number, a before/after, or what the reader can do now. One dry joke at most, never in the first paragraph.',
        '',
        'Stories this round (each with its own changes):',
        '%STORIES%',
        ...(map.chores.length ? [`Housekeeping (not a section; one line is enough if you mention it): ${sitesSentence(map.chores) || `${map.chores.length} commits`}.`] : []),
        '',
        voice.text ? `Voice card:\n${voice.text}` : '',
    ].join('\n');
    // The workflow takes 4,000 characters: the rules and the voice card always fit, and the stories take what is left
    // (whole lines, most important first), so a long day never cuts the voice card off.
    const room = 4000 - (text.length - '%STORIES%'.length);
    const kept = [];
    let used = 0;
    for (const line of storyLines) {
        const l = line.length > 700 ? `${line.slice(0, 697)}…` : line;
        if (used + l.length + 1 > room) break;
        kept.push(l);
        used += l.length + 1;
    }
    return text.replace('%STORIES%', kept.join('\n')).slice(0, 4000);
}

/** Merge the AI's story prose with the deterministic tail; the full list is never the model's job. */
function mergeAi(aiBody, det, voice) {
    let body = String(aiBody || '').replace(/\r\n/g, '\n').trim();
    if (!body) return det.body;
    body = body.replace(/^#\s+.+\n+/, '');
    const cut = body.search(/^##\s+(Under the hood|What's next|Thanks|The full list)\s*$/im);
    if (cut >= 0) body = body.slice(0, cut).trim();
    body = body.replace(/^—\s*the OpenVibe crew\s*$/im, '').replace(/\n*—\s*the OpenVibe crew\s*$/i, '').trim();
    if (!/^##\s+The short version/im.test(body)) {
        body = `${body}\n\n${det.body.match(/## The short version[\s\S]*?(?=\n##\s)/)[0].trim()}`;
    }
    if (body.trim().startsWith('##')) {
        const intro = det.body.split('\n\n')[0];
        body = `${intro}\n\n${body}`;
    }
    const tail = det.body.slice(det.body.indexOf('## Under the hood') >= 0 ? det.body.indexOf('## Under the hood') : det.body.indexOf("## What's next") >= 0 ? det.body.indexOf("## What's next") : det.body.indexOf('## The full list'));
    return `${body}\n\n${tail}`.replace(/\n{3,}/g, '\n\n').trim();
}

module.exports = { compose, briefFor, mergeAi, titleFor, dekFor, sectionFor, alsoShipped, nextItems };
