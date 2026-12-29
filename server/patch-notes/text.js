'use strict';
/**
 * Patch notes v2, step 3: a commit subject becomes a workstream (devblog §3.2).
 *
 * normaliseSubject strips the site prefix the repository already tells us ("Play:", "MediaHub:", "Help:"), the PR
 * number and "(was vX)". intentOf says what kind of change a commit is: feature, fix, chore (a lockfile, a package
 * version, docs) or internal (no user-visible surface: tests, logs, CI). Which commits make one story is decided by
 * the batch itself (stories.js: the same subject on several sites, or a distinctive word they share), never by a
 * fixed list of topics: v2 matched any commit that said "auth" to the October sign-in rollout, so every day led with
 * "One sign-in, N sites" about something that had existed for weeks (the owner, 11-29: "shows like old news"). The
 * October workstreams (INTENTS) still apply when a commit names one in a trailer:
 *
 *   Workstream: sign-in
 *   Player-facing: yes
 *   Sites: design, codes, play
 */

const SITE_SUFFIX = '(?:Hub|Network|Restream|Vibe\\.[A-Za-z]+)';

/** The site's own name, from the service id or the repository ("OpenVibe.MediaHub" → "MediaHub"). */
function siteLabel(entry = {}) {
    const repo = String(entry.repo || '').split('/').pop() || '';
    if (repo) {
        const m = repo.match(/^OpenVibe\.(.+)$/);
        if (m) return m[1];
        if (repo === 'OpenRestream') return 'OpenRe.Stream';
    }
    const service = String(entry.service || '');
    return service ? service.split(/[-_]/).map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join('') : '';
}

/** The subject without the site prefix, the PR number and "(was vX)". */
function normaliseSubject(entryOrSubject, entry = {}) {
    const raw = typeof entryOrSubject === 'string' ? entryOrSubject : String((entryOrSubject && entryOrSubject.subject) || '');
    const label = typeof entryOrSubject === 'string' ? (entry.repo || entry.service ? siteLabel(entry) : '') : siteLabel(entryOrSubject);
    let s = raw.replace(/\s+/g, ' ').trim();
    if (label) {
        const p = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        s = s.replace(new RegExp(`^\\s*${p}\\s*:\\s+`, 'i'), '');
        s = s.replace(new RegExp(`\\s*\\(${p}\\)\\s*$`, 'i'), '');
    }
    // An "OpenVibe.X: " or "X.y: " prefix is the site too.
    s = s.replace(new RegExp(`^\\s*OpenVibe\\.[A-Za-z]+\\s*:\\s+`), '');
    s = s.replace(/\s*\(#\d+\)\s*$/, '');
    s = s.replace(/\s*\((?:was\s+)?v?\d+\.\d+\.\d+\)\s*$/i, '');
    return s.replace(/\s+/g, ' ').trim();
}

const WORKSTREAM_TRAILER = /^\s*Workstream\s*:\s*(.+?)\s*$/im;
const { shipsSwitchedOff } = require('../changelog/tags');
const PLAYER_TRAILER = /^\s*Player-facing\s*:\s*(yes|no)\s*$/im;

/** { intent, kind } for one entry. `intent` is the workstream key; `kind` is feature | fix | chore | internal. */
const INTENTS = [
    ['sign-in', /\b(sign[- ]?ins?|sso|oauth|auth(?:entication)?|log[- ]?in)\b/i, 'feature'],
    ['orbit', /\borbit\b/i, 'fix'],
    ['touch', /\b(touch[- ]?targets?|tap[- ]?targets?|44\s?px|fleet audit|thumb)\b/i, 'fix'],
    ['phone-home', /\b(home(?: page)? (?:on (?:phones?|touch screens?)|is wider than a phone)|wider than a phone|scroll(?:s|ing)? sideways|right-now columns|short lists|scores and ranked lists|examples scroll|tables and card lists|two newest recordings|sign-up perks|traps? a finger|finger drag|on phones?|on touch screens?)\b/i, 'fix'],
    ['comfort', /\b(comfort settings?|comfort display|your look)\b/i, 'feature'],
    ['mcp', /\bmcp\b/i, 'feature'],
    ['outbox', /\boutbox\b/i, 'internal'],
];
const DOCS = /\bin the docs\b|^docs?\b|documentation|readme/i;
// A change with no workstream is only "also shipped" when it names something a reader uses. An engine
// port or a generation setting is internal; it stays in the full list, not in the prose.
const USER_FACING = /\b(home|pages?|site switcher|switcher|launcher|catalog|search(?:es)?|menu|buttons?|layout|phones?|mobile|tablets?|account|profile|settings|reader|visitors?|upload|editor|dashboard|console|notifications?|prices?|cart|checkout|harness(?:es)?|agents?|chat|streams?|streaming|video|player|feed|posts?|answers?|sign[- ]?in|log[- ]?in|sheet|tabs?|pictures?|photos?|glyphs?|icons?|times?|zone|your|you|people|members?|viewers?|watch|replays?|clips?|voice|models?|runner|setup|wallet|coins|markets?|games?|robots?|cameras?|maps?|text|words|links?|cards?|gallery|install|remix|experts?|room|rooms|calls?|dms?|messages?|blog|devblog|shots?|screenshots?)\b/i;
// No reader sees these, whatever else the subject names.
const INTERNAL = /\b(tests?|(?:regression|security|test) suites?|ci|refactor|logs?(?![- ]?in\b)|logged|log line|metrics?|flak(?:e|y)|lint|budgets?|fixtures?|fakes?|stubs?|internal|migrations?|schema|telemetry|probes?|health ?checks?|undeclared names|loopback|back-?off|retries|cron|queue|worker pool|ported|port of)\b/i;
// A change that repairs something people already had, not something new.
const FIX = /\b(fix(?:es|ed)?|no longer|stops?|again|instead of|not the whole|keeps?|stays?|survives?|reads? (?:right|again)|cut off|broken|bug|refuses?|wrong)\b/i;
const CHORE = /^openvibe-(?:shared|sdk|contracts|publishing)\s+v?\d|^(?:pin|bump)\b|\blockfiles?\b|package\.json|dependenc|^tidy the docs\b|^update the docs\b/i;

function intentOf(entry) {
    const body = String(entry.body || entry.message_body || '');
    const trailer = body.match(WORKSTREAM_TRAILER);
    if (trailer) {
        const slug = String(trailer[1]).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
        const known = INTENTS.some(([key]) => key === slug) || ['docs', 'chore'].includes(slug) ? slug : `ws:${slug || 'workstream'}`;
        const face = /^\s*Player-facing\s*:\s*yes/im.test(body);
        return { intent: known, kind: face ? 'feature' : 'fix', explicit: true };
    }
    // Shipped behind an operator's switch: nobody has it yet, so no story and no post says they do (12-29).
    if (shipsSwitchedOff(entry.subject)) return { intent: 'other', kind: 'internal' };
    const subject = normaliseSubject(entry);
    if (DOCS.test(subject)) return { intent: 'docs', kind: 'chore' };
    if (CHORE.test(subject)) return { intent: 'chore', kind: 'chore' };
    // A large diff is not a feature (devblog §3.2 step 6): only the subject decides whether a change has a surface
    // a reader can see. Tests, logs and CI never do, whatever else the subject names.
    if (INTERNAL.test(subject)) return { intent: 'other', kind: 'internal' };
    if (!USER_FACING.test(subject)) return { intent: 'other', kind: 'internal' };
    return { intent: 'other', kind: FIX.test(subject) ? 'fix' : 'feature' };
}

/**
 * A headline in the house's sentence case (11-29: the AI wrote six of 22 titles in Title Case, "The Exchange Home Shows
 * a Measured Number"). Only a title that is mostly capitalised changes; a word stays capitalised when the commits
 * capitalise it mid-sentence (a name: Exchange, Antigravity, OpenVibe), or when it is an acronym or has a capital inside.
 */
function sentenceCase(title, entries = []) {
    const s = String(title || '').trim();
    const words = s.split(/\s+/);
    const later = words.slice(1).filter((w) => /^[A-Za-z]/.test(w) && w.replace(/[^A-Za-z]/g, '').length > 3);
    if (later.length < 2 || later.filter((w) => /^[A-Z]/.test(w)).length / later.length < 0.6) return s;
    const names = new Set();
    for (const e of entries) {
        const parts = String(e.subject || '').split(/\s+/);
        parts.forEach((w, i) => { if (i > 0 && /^[A-Z]/.test(w) && !/[:.!?]$/.test(parts[i - 1] || '')) names.add(w.replace(/[^A-Za-z0-9.'-]/g, '')); });
    }
    return words.map((w, i) => {
        if (i === 0) return w;
        const bare = w.replace(/[^A-Za-z0-9.'-]/g, '');
        if (names.has(bare) || /^[A-Z0-9]{2,}$/.test(bare) || /[a-z][A-Z]/.test(bare) || /^OpenVibe/.test(bare)) return w;
        // Each part of a hyphenated word ("Owner-Scoped") unless the part is a name or an acronym.
        return w.split('-').map((part) => (names.has(part) || /^[A-Z0-9]{2,}$/.test(part) ? part : part.charAt(0).toLowerCase() + part.slice(1))).join('-');
    }).join(' ');
}

/**
 * One short idea for a title (12-13, the owner: "title is long af"; a writer sent "Covers that hold their text, badges at
 * full size, exports that start before they finish"). The first clause of a list or a run-on (before a comma, a
 * semicolon, a dash or " and "), at most 9 words; null when nothing sensible is left, so the caller keeps its own.
 */
function headline(title) {
    let t = String(title || '').replace(/\s+/g, ' ').trim().replace(/[.!]+$/, '');
    if (!t) return null;
    const first = t.split(/\s*[,;]\s*|\s+[—–-]\s+/)[0].trim();
    if (first.split(' ').length >= 3) t = first;
    if (t.split(' ').length > 9 || t.length > 60) {
        const parts = t.split(/\s+and\s+/i);
        if (parts[0].split(' ').length >= 3) t = parts[0];
    }
    const words = t.split(' ');
    if (words.length > 9) return null;
    return t;
}

/**
 * Is this title a commit message said again? Posts of 12-18 to 12-21 were headed "Layout fallback serves the shared summary,
 * tagline-first title" and "Add POST v1 audio transcribe for media objects"; a title says what a reader can do or see. True
 * when it is the whole subject, or when four words in a row or nearly every telling word come from one commit's subject.
 */
const wordsOf = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
function echoesCommit(title, entries = []) {
    const t = wordsOf(title);
    const runs = t.slice(3).map((_, i) => ` ${t.slice(i, i + 4).join(' ')} `);
    const telling = t.filter((w) => w.length > 3);
    return entries.some((e) => {
        const subject = wordsOf(normaliseSubject(e)); const line = ` ${subject.join(' ')} `; const has = new Set(subject);
        if (t.length && subject.join(' ') === t.join(' ')) return true;   // the whole message, however short
        return runs.some((r) => line.includes(r)) || (telling.length >= 3 && telling.filter((w) => has.has(w)).length / telling.length >= 0.8);
    });
}

/**
 * What is wrong with this title for a visitor, or null (12-23, the owner: automatic posts were headed "Layout fallback
 * serves the shared summary, tagline-first title", "One shared home summary within 160 chars, searched-words-first
 * title" and "Dev Blog: Security Regression Suites for the Four Classes That Apply to the Wiki"). A title says what a
 * visitor can do now or what stopped being annoying, in a person's words, in at most 60 letters: never a label before a
 * colon, a developer's word, a measure, a "something-first" ordering, code, or a commit message said again.
 */
const TITLE_MAX = 60;
const CODE_DOT = /(?<![\w.])(?!openvibe\.)[a-z][\w-]+\.[a-z]\w+/i;
const DEV_WORDS = /\b(fallbacks?|taglines?|regressions?|suites?|endpoints?|schemas?|payloads?|refactor\w*|middleware|webhooks?|config|json|sdk|repos?|commits?|lint\w*|fixtures?|stubs?|migrations?|telemetry|idempoten\w*|metadata|slugs?|regex\w*|env vars?|chars?)\b/i;
function titleIssue(title, entries = []) {
    const t = String(title || '').replace(/\s+/g, ' ').trim();
    if (!t) return 'title.empty';
    if (t.length > TITLE_MAX) return 'title.long';
    if (/^[^:]{1,24}:\s/.test(t)) return 'title.label';
    if (DEV_WORDS.test(t)) return 'title.dev_words';
    if (/\b[a-z]+(?:-[a-z]+)*-first\b/i.test(t) || /\b\d+\s*(?:chars?|characters|px|ms|kb|mb|lines?)\b/i.test(t)) return 'title.dev_words';
    if (/[\/`_{}<>=#]|\(\)|\bv\d+\b/.test(t)) return 'title.code';
    // A file or a name in code is read at its dot ("layout.js", "posts.create", "0.240.0"); OpenVibe's own names and
    // addresses (OpenVibe.Live, openvibe.expert) and "e.g." are a visitor's words.
    if (CODE_DOT.test(t) || /\b\d+\.\d+\.\d+\b/.test(t)) return 'title.code';
    if (echoesCommit(t, entries)) return 'title.commit';
    return null;
}

module.exports = { titleIssue, TITLE_MAX, echoesCommit, headline, normaliseSubject, intentOf, siteLabel, sentenceCase, INTENTS, WORKSTREAM_TRAILER, PLAYER_TRAILER, USER_FACING, INTERNAL };
