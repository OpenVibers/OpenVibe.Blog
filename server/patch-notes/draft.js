'use strict';

const { siteLabel, normaliseSubject } = require('./text');
const { sitesSentence } = require('./stories');
const { FILLER } = require('./slop');

const sentence = (s) => String(s || '').replace(/\s+/g, ' ').trim();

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

function fullList(map) {
    const link = (e) => `- [${sentence(e.subject)}](${e.url || `https://github.com/${e.repo}/commit/${e.sha}`})`;
    const bySite = (list) => [...list].sort((a, b) => siteLabel(a).localeCompare(siteLabel(b)) || String(a.subject).localeCompare(String(b.subject)));
    const out = ['## The full list', '', '<details>', '<summary>The commits behind these stories</summary>', ''];
    for (const s of map.stories) {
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

/** Brief the writer with the voice card and the most relevant source facts. */
function briefFor({ map, voice, blog, recent = [] }) {
    // Each story with its own changes: the AI writes from what the commits say changed, not from a cluster's name.
    const storyLines = map.stories.map((s, i) => {
        const facts = [...new Set(s.entries.flatMap((e) => factsOf(e, 1)))].slice(0, 2).join(' ');
        const changes = [...new Set(s.entries.map((e) => normaliseSubject(e).replace(/\s+/g, ' ')))].slice(0, 4).map((c) => `"${c.slice(0, 110)}"`).join('; ');
        return `${i + 1}. ${s.title} (${s.kind}; ${s.sites.length} ${s.sites.length === 1 ? 'site' : 'sites'}: ${sitesSentence(s.entries)}). Changes: ${changes}.${facts ? ` Evidence: ${facts.slice(0, 160)}` : ''}`;
    });
    const text = [
        `Write a Patch notes post for @${blog.handle}. Use the git.commit sources as evidence and blog.post.sample only for voice. Put unsupported facts in gaps.`,
        '- Keep every claim true to the changes. Existing sites, shared sign-in, chat, streams, the design system and the agents have been around for months: never present one of them as new. Explain what changed this time.',
        '- Give it a headline a person wants to click, 3 to 7 words, at most 48 characters. One idea, never a list, no commas. No technical words, counts or versions.',
        '- The title says, in a person\'s everyday words, what a visitor can do now or what stopped being annoying. Never reuse the wording of a change listed above, never a label before a colon, never a developer\'s word (fallback, tagline, suite, schema, chars): such a title is refused.',
        ...(recent.length ? [`- Use a different lead and framing from these. Recent titles: ${recent.slice(0, 10).map((t) => `"${String(t).slice(0, 70)}"`).join('; ')}.`] : []),
        '- Write a real post, first person plural. Open with the change people will notice most: what it does now, in one plain sentence. No question to the reader, no scene-setting.',
        '- Then the next three or four changes people can see, each under its own short heading: what was wrong or missing, what happens now, where to find it. Two to four sentences each, then stop. Never explain why a fix is nice to have.',
        '- Write like someone on the team telling a friend: plain words, contractions, the exact number when the sources give one. One dry line at most in the whole post. End on the last fact, never on a wrap-up or a promise.',
        `- Refused outright: ${FILLER.slice(0, 12).join(', ')}, exclamation marks and praise for our own work.`,
        '- The dek is one sentence with the most useful fact in it.',
        '- Skip counts-as-prose, site rosters, stock directions and sign-offs. Blog adds the original change list in a collapsible block. Write only the prose that goes above it.',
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

/** Drop metadata and any change list echoed by the writer. */
function writerBody(input) {
    const body = String(input || '').replace(/\r\n/g, '\n').trim().replace(/^#\s+.+\n+/, '');
    const sourced = require('./slop').sourcedLines();
    let fence;
    let sourceSection = false;
    const kept = [];
    for (const line of body.split('\n')) {
        // Source headings inside a real code example do not change the
        // section or begin the generated change list.
        if (fence) {
            if (line.match(/^ {0,3}(`{3,}|~{3,})\s*$/)?.[1].startsWith(fence)) fence = null;
            if (!sourceSection) kept.push(line);
            continue;
        }
        fence = line.trimEnd().match(/^ {0,3}(`{3,}|~{3,})\s*[\w+#.-]{0,32}$/)?.[1];
        sourceSection = sourced(line);
        if (sourceSection) continue;
        if (!fence && /^(?:##\s+(?:Under the hood|Thanks|The full list)\s*$|<details\b)/i.test(line)) break;
        kept.push(line);
    }
    return kept.join('\n').replace(/\n*—\s*the OpenVibe crew\s*$/i, '').trim();
}

function changeListOf(body) {
    const text = String(body || '');
    return text.match(/^##\s+The full list\s*\n\s*<details\b[^>]*>[\s\S]*?<\/details>/im)?.[0]
        || text.match(/<details\b[^>]*>[\s\S]*?<\/details>/i)?.[0] || null;
}

function mergeAi(aiBody, list, voice) {
    const body = writerBody(aiBody);
    if (!body) return '';
    const signoff = (voice && voice.card && voice.card.signoff) || '— the OpenVibe crew';
    return [body, list, signoff].join('\n\n');
}

module.exports = { briefFor, mergeAi, writerBody, fullList, changeListOf };
