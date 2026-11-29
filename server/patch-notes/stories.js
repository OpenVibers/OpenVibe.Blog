'use strict';
/**
 * Patch notes v2, steps 4–6: commits become stories (devblog §3.2).
 *
 * The unit is a story, not a commit, and the batch decides the stories (v3, 11-29): the same change on several sites,
 * commits that share a distinctive word, or an explicit `Workstream:` trailer; a gap of more than 72 hours starts a
 * new one. Each is classified (feature | fix | chore | internal) and ranked by reader impact — something new first,
 * then how many sites it reaches and how many commits carry it — never by how many lines the diff had. A 2,000-line
 * dependency bump is not a story; it is Under the hood.
 *
 * build(entries) → {
 *   stories:      user-visible workstreams, most impactful first (each with entries, sites, score)
 *   also:         user-visible entries outside the top stories (one line each in the post)
 *   chores:       lockfiles, package versions and docs (one Under the hood paragraph)
 *   internal:     no user-visible surface (not written about; in the full list)
 * }
 * Headlines come from the commits themselves: v2's fixed October headlines ("One sign-in, N sites", "The design system,
 * now as tools") were re-used for any day that touched those words, and announced old features as news.
 */
const { normaliseSubject, intentOf, siteLabel } = require('./text');

const WINDOW_MS = 72 * 3600 * 1000;
const baseKeyOf = (key) => String(key || '').split('#')[0];
const NUMBERS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
    'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty'];

/** 23 → "twenty-three" (counts in headlines read better as words than as digits). */
function words(n) {
    if (n < 20) return NUMBERS[n];
    if (n < 100) return `${TENS[Math.floor(n / 10)]}${n % 10 ? `-${NUMBERS[n % 10]}` : ''}`;
    return String(n);
}
const plural = (n, one, many = `${one}s`) => (n === 1 ? one : many);

// Words too common to tie two changes together ("page", "now", "every"): a story is made of changes that share
// something specific, like "Antigravity" or "deep search".
const STOP = new Set(('the and with from that this then than they them their there these those into onto over under '
    + 'when what which while where each every more less most only never ever also just like your yours ours have been '
    + 'were will would could should about after before again once still even same other others page pages site sites '
    + 'home homes open opens opened shows show shown says said gets gives takes keeps runs made make makes work works '
    + 'down back away here thing things part parts first last next one two three four five whole some many much does '
    + 'done doing being able now new adds added text link links card cards list lists name names button buttons phone '
    + 'phones desktop tablet screen screens people person someone anyone everyone time times view views reads read '
    + 'answer answers their its theirs size sizes look looks line lines row rows rest left right says tells instead '
    + 'without within across behind beside below above along onto upon openvibe openvibers network service services').split(/\s+/));

/** The distinctive words of a commit subject (lower case, four letters or more, no stop words, no version). */
function tokensOf(entry) {
    const s = normaliseSubject(entry).toLowerCase().replace(/v?\d+\.\d+(?:\.\d+)?/g, ' ');
    return new Set((s.match(/[a-z][a-z0-9-]{3,}/g) || []).map((w) => w.replace(/-+$/, '')).filter((w) => w.length >= 4 && !STOP.has(w)));
}

/**
 * A subject without versions and package paths, for spotting the same change on several sites. A name of three words
 * or more before a colon is the change's own name ("Text at the 12px floor: the sizes the first pass missed").
 */
const sameKey = (entry) => {
    const s = normaliseSubject(entry).toLowerCase();
    const head = s.split(':')[0];
    const base = s.includes(':') && head.trim().split(/\s+/).length >= 3 ? head : s;
    return base.replace(/openvibe-[a-z]+(?:\/[a-z-]+)?/g, '').replace(/v?\d+\.\d+(?:\.\d+)?/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
};

/** A headline from the change itself: the subject the story's commits share, else its most connected one. */
function headlineFor(key, entries) {
    const counts = new Map();
    for (const e of entries) counts.set(sameKey(e), (counts.get(sameKey(e)) || 0) + 1);
    let lead = entries[0];
    const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
    if (top && top[1] > 1) lead = entries.find((e) => sameKey(e) === top[0]);
    else if (entries.length > 2) {
        const toks = entries.map(tokensOf);
        let best = -1;
        entries.forEach((e, i) => {
            const shared = [...toks[i]].filter((w) => toks.some((o, j) => j !== i && o.has(w))).length;
            if (shared > best) { best = shared; lead = e; }
        });
    }
    // No package paths, versions or parentheses (an audit's name, a rule number, an API path): those are the list's.
    let s = normaliseSubject(lead).replace(/:\s*openvibe-[a-z]+(?:\/[a-z-]+)?\s+v?\d+(?:\.\d+)*.*$/i, '').replace(/\s+v?\d+\.\d+\.\d+\b/g, '')
        .replace(/\s*\([^)]*\)/g, '').replace(/\s*;.*$/, '').trim();
    if (s.length > 72) s = `${s.slice(0, 69).replace(/[,;:\s]+[^,;:\s]*$/, '')}…`;
    return s.charAt(0).toUpperCase() + s.slice(1);
}

/** A commit subject that is only housekeeping: a version, a lockfile, docs, tests, CI, a merge. */
function isChoreKind(kind) { return kind === 'chore'; }

/**
 * Stories from the batch itself. Chores go together, internal changes stay apart, an explicit Workstream trailer
 * groups its commits, and the rest join when they are the same change on several sites (the same subject) or share a
 * distinctive word that only a few commits use ("antigravity", "deep"). A gap of more than 72 hours splits a story.
 * `entries` carry service, repo, sha, subject, body?, files?, deployed_at.
 */
function cluster(entries) {
    const list = [...entries]
        .map((e) => ({ ...e, _at: Date.parse(e.deployed_at || e.committed_at || 0) || 0 }))
        .sort((a, b) => a._at - b._at);
    const info = list.map((e) => ({ e, ...intentOf(e) }));
    const parent = info.map((_, i) => i);
    const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
    const join = (a, b) => { const x = find(a); const y = find(b); if (x !== y) parent[Math.max(x, y)] = Math.min(x, y); };
    const open = info.map((x, i) => i).filter((i) => !info[i].explicit && (info[i].kind === 'feature' || info[i].kind === 'fix'));
    // The same change on several sites (a rollout) is one story.
    const bySame = new Map();
    for (const i of open) {
        const k = sameKey(info[i].e);
        if (!k) continue;
        if (bySame.has(k)) join(bySame.get(k), i); else bySame.set(k, i);
    }
    // A distinctive word a few commits share ties them: each commit joins the group of its rarest shared word (its
    // anchor), and only that one, so groups never chain into each other ("SEO" to "Video" to "times" on a busy day).
    const toks = new Map(open.map((i) => [i, tokensOf(info[i].e)]));
    const subjectsWith = new Map();
    for (const i of open) for (const w of toks.get(i)) {
        if (!subjectsWith.has(w)) subjectsWith.set(w, new Set());
        subjectsWith.get(w).add(sameKey(info[i].e));
    }
    const rollout = new Set([...bySame.keys()].filter((k) => open.filter((i) => sameKey(info[i].e) === k).length > 1));
    const anchorOf = new Map();
    for (const i of open) {
        if (rollout.has(sameKey(info[i].e))) continue;
        const words = [...toks.get(i)].filter((w) => { const n = subjectsWith.get(w).size; return n >= 2 && n <= 4; })
            .sort((a, b) => subjectsWith.get(a).size - subjectsWith.get(b).size || b.length - a.length || a.localeCompare(b));
        if (words.length) anchorOf.set(i, words[0]);
    }
    const byAnchor = new Map();
    for (const [i, w] of anchorOf) {
        if (byAnchor.has(w)) join(byAnchor.get(w), i); else byAnchor.set(w, i);
    }
    const groups = new Map();
    info.forEach((x, i) => {
        let key;
        if (x.explicit) key = x.intent;
        else if (x.kind === 'chore') key = x.intent === 'docs' ? 'docs' : 'chore';
        else if (x.kind === 'internal') key = `internal:${x.e.sha || i}`;
        else key = `story:${find(i)}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(x);
    });
    const out = [];
    for (const [key, members] of groups) {
        let cur = null;
        for (const x of members) {
            // A later commit of the same story more than 72 hours on is a new round.
            if (!cur || x.e._at - cur.lastAt > WINDOW_MS) {
                let k = key;
                let n = 2;
                while (cur && out.some((g) => g.key === k)) k = `${key}#${n++}`;
                cur = { key: k, kind: x.kind, explicit: Boolean(x.explicit), entries: [], lastAt: 0 };
                out.push(cur);
            }
            cur.entries.push(x.e);
            cur.lastAt = x.e._at;
            if (x.kind === 'feature') cur.kind = 'feature';
        }
    }
    return out;
}

/** Two rounds of an explicit workstream merge; chores go together. Kept for callers of v2's names. */
function mergeSharedChores(groups) {
    const chores = groups.filter((g) => isChoreKind(g.kind));
    if (chores.length < 2) return groups;
    const rest = groups.filter((g) => !isChoreKind(g.kind));
    const all = chores.flatMap((g) => g.entries);
    return [...rest, { key: 'chore', kind: 'chore', entries: all, lastAt: Math.max(...all.map((e) => Date.parse(e.deployed_at) || 0)) }];
}

// Words that say a reader can do something they could not before.
const NEWNESS = /\b(new|adds?|added|first|lets? you|you can|your own|now (?:has|shows|lists|opens|runs|answers|takes|works|reads)|opens? up|gets? (?:its|a|an) own)\b/i;

/**
 * Reader impact: something new first, then how much distinct work the story holds, then reach. A sweep that repeats
 * one small change on twenty sites counts its sites, but less than several different changes to one thing.
 */
function scoreOf(group) {
    const sites = new Set(group.entries.map((e) => e.service)).size;
    const distinct = new Set(group.entries.map(sameKey)).size;
    const fresh = group.entries.some((e) => NEWNESS.test(normaliseSubject(e))) ? 10 : 0;
    // A sweep (one or two changes repeated on many sites: a text size, a glyph) is polish: it is worth a section, but
    // after the things people can do now (11-29: the 12px sweep led the post and the new Antigravity harness was cut).
    const sweep = distinct <= 2 && sites >= 5;
    return (sweep ? 4 : group.kind === 'feature' ? 10 : 4) + fresh + Math.min(distinct, 8) * 4 + Math.min(sites, sweep ? 6 : 10) * 1.5;
}

/**
 * The whole batch as a story map. `maxStories` caps the H2s; every user-visible entry outside them becomes an
 * "Also shipped" line, so nothing with a user-facing surface disappears. A story is two or more commits, or one
 * that adds something a reader can use; any other single change is an Also shipped line.
 */
function build(entries, { maxStories = 6 } = {}) {
    const groups = mergeSharedChores(cluster(entries));
    const stories = [];
    const also = [];
    const chores = [];
    const internal = [];
    for (const g of groups) {
        if (g.kind === 'chore') { chores.push(g); continue; }
        if (g.kind === 'internal' || baseKeyOf(g.key) === 'outbox') { internal.push(g); continue; }
        if (g.entries.length < 2 && !g.explicit && !(g.kind === 'feature' && NEWNESS.test(normaliseSubject(g.entries[0])))) { also.push(...g.entries); continue; }
        stories.push(g);
    }
    for (const s of stories) {
        s.sites = [...new Set(s.entries.map((e) => e.service))].sort();
        s.score = scoreOf(s);
        s.title = headlineFor(s.key, s.entries);
    }
    stories.sort((a, b) => b.score - a.score || b.sites.length - a.sites.length || a.key.localeCompare(b.key));
    const top = stories.slice(0, maxStories);
    also.push(...stories.slice(maxStories).flatMap((s) => s.entries));
    return { stories: top, also, chores: chores.flatMap((g) => g.entries), internal: internal.flatMap((g) => g.entries), groups };
}

/** The site names of a story, as a sentence: "Play, Search and Coupons". */
function sitesSentence(entries) {
    const names = [...new Set(entries.map((e) => siteLabel(e)))]
        .filter(Boolean)
        .sort((a, b) => a.localeCompare(b));
    const shown = names.length > 12 ? [...names.slice(0, 12), `${names.length - 12} more`] : names;
    if (shown.length <= 1) return shown[0] || '';
    return `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
}

module.exports = { build, cluster, words, plural, sitesSentence, headlineFor, tokensOf, WINDOW_MS };
