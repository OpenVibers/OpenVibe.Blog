'use strict';
/**
 * The slop check (devblog §3.7, §4.5): a deterministic copy editor, not an AI detector.
 *
 * A word is not banned because a model likes it; it is banned as filler ("seamless warping" is a feature name,
 * "a seamless experience" is slop). Blocking: a phrase from the list. Warnings: the
 * structures that give generated prose away — "not only X, but also Y", "it's not just X, it's Y", a three-item
 * list in every paragraph, one length for every paragraph, an em dash every other sentence, a conclusion that
 * restates the intro.
 *
 * The full list under <details> is exempt (commit subjects are exact names), and so are code spans, fenced blocks
 * and URLs. Output is inline: the phrase, the line, an excerpt and a plain thing to say instead. No score — a score
 * invites gaming and is not a detection result.
 */

const AI_WORDS = ['delve', 'tapestry', 'testament', 'pivotal', 'seamless', 'leverage', 'robust', 'foster', 'underscore',
    'showcase', 'vibrant', 'crucial', 'multifaceted', 'landscape', 'realm', 'journey', 'nestled', 'boasts', 'align',
    'resonate', 'enhance', 'elevate', 'empower', 'unlock', 'game-changer', 'cutting-edge', 'revolutionary', 'transform',
    'transforms', 'transformed', 'transforming', 'game-changing'];
const AI_PHRASES = ['it\'s important to note', 'it is important to note', 'in today\'s fast-paced world', 'at the end of the day',
    'in conclusion', 'let\'s dive in', 'buckle up', 'stay tuned', 'more to come', 'we\'re excited to announce',
    'we are excited to announce', 'we\'ve been hard at work', 'we have been hard at work', 'we hear you',
    'you asked, we delivered', 'game on', 'chef\'s kiss', 'plot twist', 'spoiler alert'];
const OUR_JARGON = ['pin', 'pins', 'pin round', 'pin rounds', 'cqw', 'release lines', 'entry', 'entries', 'repo',
    'repos', 'PR #', 'fleet audit', 'workstream', 'workstreams', 'dogfood'];
const HYPE = ['major', 'huge', 'massive', 'incredible', 'amazing', 'delight', 'love', 'we\'re proud', 'we are proud'];
/** What the writer fell back on when it had nothing to say (12-22: "Ever noticed how sometimes … snappier and more welcoming … We're excited"). */
const FILLER = ['excited', 'thrilled', 'ever noticed', 'ever wondered', 'have you ever', 'snappier', 'more welcoming', 'more polished', 'smoother experience',
    'small but meaningful', 'sets the stage', 'grabs your attention', 'full experience', 'without distractions', 'peace of mind', 'hassle-free',
    'why it matters', 'why this matters', 'keep an eye out', 'we can\'t wait', 'happy streaming'];
const STRUCTURE_WORDS = ['overall', 'in summary', 'to sum up', 'all in all', 'despite its challenges', 'challenges and legacy',
    'future outlook'];

/** Every blocked phrase, deduplicated and longest first (so "pin round" is found before "pin"). */
const BANNED = [...new Set([...AI_PHRASES, ...AI_WORDS, ...OUR_JARGON, ...HYPE, ...FILLER, ...STRUCTURE_WORDS])]
    .filter((p) => p && p !== 'was v')
    .sort((a, b) => b.length - a.length);

const REWRITES = {
    leverage: 'say what the thing does',
    delve: 'say what you looked at',
    seamless: 'say what did not break',
    robust: 'say what it survives',
    crucial: 'say what happens without it',
    enhance: 'say what is better',
    elevate: 'say what is higher',
    empower: 'say who can do what now',
    unlock: 'say what you can do now',
    showcase: 'show it',
    transform: 'say what changed',
    journey: 'say what happened',
    pivotal: 'say why it mattered',
    tapestry: 'say what it is made of',
    testament: 'say what proves it',
    vibrant: 'say what the colours or the people are',
    landscape: 'say what the field is',
    realm: 'say where it happens',
    nestled: 'say where it sits',
    boasts: 'say what it has',
    align: 'say what now matches',
    resonate: 'say who it reached',
    foster: 'say what it caused',
    underscore: 'say what it shows',
    multifaceted: 'say which parts',
    'it\'s important to note': 'delete it and say the thing',
    'at the end of the day': 'say what wins',
    'in conclusion': 'delete it; the last paragraph is the conclusion',
    'stay tuned': 'name the next thing and its date, or say nothing',
    'more to come': 'name the next thing, or say nothing',
    'we\'re excited to announce': 'announce it',
    'we hear you': 'say what changed because of them',
    'we\'re proud': 'show the work instead',
    excited: 'say what changed; the reader decides how to feel',
    'ever noticed': 'start with the change itself',
    'why it matters': 'say what someone can do now',
};

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const BANNED_RE = new RegExp(`(?<![\\w-])(?:${BANNED.map(escapeRe).join('|')})(?![\\w-])`, 'gi');
const BANNED_SET = new Set(BANNED);

// The two headings introduce attributed source names, not the writer's prose.
const SOURCE_HEADING = /^(?:also shipped|what['’]s next)[:.!?]?$/i;
function sourceScope() {
    let level = null;
    return (heading, text) => {
        if (heading && (level === null || heading <= level)) level = SOURCE_HEADING.test(text) ? heading : null;
        return level !== null;
    };
}

// The writer's Markdown cleanup uses the same headings as the editorial check.
function sourcedLines() {
    const sourced = sourceScope();
    return (line) => {
        const heading = /^ {0,3}(#{1,6})[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/.exec(line);
        return sourced(heading?.[1].length, heading?.[2].replace(/[*_\x60]/g, '').trim());
    };
}

function withoutSourced(text) {
    const sourced = sourcedLines();
    return String(text || '').split('\n').map((line) => sourced(line) ? '' : line).join('\n');
}

function withoutQuotedBlocks(text) {
    let fence = null;
    return String(text || '').split('\n').map((line) => {
        const marker = line.match(/^\s*(`{3,}|~{3,})(.*)$/);
        if (fence) {
            if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = null;
            return '';
        }
        if (/^\s*>/.test(line)) return '';
        if (marker) { fence = marker[1]; return ''; }
        return line;
    }).join('\n');
}

/** The prose of a Markdown body excludes quotes, source lists, code, URLs and markup. */
function proseOf(body) {
    return withoutSourced(withoutQuotedBlocks(body)
        .replace(/<details[\s\S]*?<\/details>/gi, ' ')
        .replace(/<blockquote\b[^>]*>[\s\S]*?<\/blockquote>/gi, ' '))
        .replace(/`[^`\n]*`/g, ' ')
        .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/<[^>]+>/g, ' ')
        .replace(/https?:\/\/\S+/g, ' ');
}
function linesOf(text) {
    return String(text || '').split('\n');
}
const lineAt = (text, index) => String(text || '').slice(0, index).split('\n').length;

/** Phrases in one text: [{ phrase, line, excerpt, message }]. */
function phrasesIn(text) {
    const prose = proseOf(text).replace(/’/g, '\'');   // one character for one: lines and excerpts stay in place
    const out = [];
    BANNED_RE.lastIndex = 0;
    let m;
    while ((m = BANNED_RE.exec(prose))) {
        const phrase = m[0].toLowerCase();
        if (!BANNED_SET.has(phrase) && !BANNED_SET.has(phrase.replace(/\s+/g, ' '))) continue;
        const at = m.index;
        const line = lineAt(prose, at);
        const excerpt = prose.slice(Math.max(0, at - 40), Math.min(prose.length, at + phrase.length + 40)).replace(/\s+/g, ' ').trim();
        out.push({ phrase, line, excerpt, message: `This says "${phrase}". ${REWRITES[phrase] ? REWRITES[phrase].charAt(0).toUpperCase() + REWRITES[phrase].slice(1) : 'Say the thing itself.'}` });
    }
    return out;
}

// Check the safe HTML the post reader actually gets, not a second Markdown parser:
// soft-wrapped prose still forms one sentence, while real code, quotes and source folds are not prose.
const OMITTED_BLOCKS = new Set(['blockquote', 'pre', 'code', 'details', 'figure']);
const TEXT_BLOCKS = new Set(['p', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'th', 'td', 'dt', 'dd']);
const ENTITY_TEXT = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" };
const plain = (s) => s.replace(/&(amp|lt|gt|quot|#39);/g, (_, e) => ENTITY_TEXT[e])
    .replace(/https?:\/\/\S+/g, ' ').replace(/\s+/g, ' ').trim();

function renderedBlocks(body) {
    const { html } = require('../render/blocks').renderBody(body);
    const blocks = [];
    const omitted = [];
    let link = false;
    let block;
    const finish = () => {
        if (!block) return;
        blocks.push({ ...block, text: plain(block.text), outsideLink: plain(block.outsideLink) });
        block = null;
    };
    // This reads only renderer output (user input and attribute values are already escaped).
    for (const [, end, tag, text] of html.matchAll(/<(\/?)([a-z][\w-]*)\b[^>]*>|([^<]+)/gi)) {
        if (!tag) {
            if (!omitted.length && block) {
                block.text += text;
                if (!link) block.outsideLink += text;
            }
            continue;
        }
        if (OMITTED_BLOCKS.has(tag)) {
            if (end) {
                if (omitted[omitted.length - 1] === tag) omitted.pop();
            } else {
                if (!omitted.length && block && tag === 'code') {
                    block.text += ' ';
                    if (!link) block.outsideLink += ' ';
                }
                omitted.push(tag);
            }
            continue;
        }
        if (omitted.length) continue;
        if (tag === 'a') link = !end;
        else if (TEXT_BLOCKS.has(tag)) {
            if (!end) { finish(); block = { tag, text: '', outsideLink: '' }; }
            else if (block?.tag === tag) finish();
        } else if (tag === 'br' && block) {
            block.text += ' ';
            if (!link) block.outsideLink += ' ';
        }
    }
    finish();
    const sourced = sourceScope();
    return blocks.filter(({ tag, text }) => !sourced(/^h[1-6]$/.test(tag) ? Number(tag[1]) : null, text));
}

// Match the retired composer. Short fragments such as "to see it, open" are normal copy.
const TEMPLATE_RE = /\b(?:(?:one change|\d[\d,]* changes) worth a look this round\.\s+the short version,? then the details\.|(?:one change|\d[\d,]* changes) on [^\n;]+;\s+each is in the full list below\.)/gi;
const COUNT_WORD = '(?:changes?|commits?|updates?|fix(?:es)?|sites?|patch(?:es)?|items?|bugs?)';
const COUNT = '(?:\\d[\\d,]*|zero|one|two|three|four|five|six|seven|eight|nine|ten|no|several|a few|a couple of)';
const WHERE = '(?:across|in|on|to|for)';
const TOTAL_PREFIX = /^(?:an? (?:overall )?total of)\s+/i;
// Keep short editorial sentences such as "2 tabs show updates" and "2 fixes for viewers keep chat in view".
const READER_CLAUSE = '(?:are|is|was|were|can|could|will|would|may|might|must|now|not|that|which|while|when|because|so'
    + '|people|users|viewers|members|let(?:s)?|keep(?:s)?|show(?:s)?|share(?:s)?|play(?:s)?|open(?:s)?|save(?:s)?'
    + '|read(?:s)?|publish(?:es)?|remove(?:s)?|display(?:s)?|see(?:s)?|find(?:s)?|get(?:s)?)';
const MODIFIER = '(?!' + READER_CLAUSE + '\\b)[\\p{L}][\\p{L}-]*';
const COUNT_NOUN = '(?:' + MODIFIER + '\\s+){0,6}' + COUNT_WORD;
const TOTAL = String.raw`${COUNT}(?:\s+${COUNT_NOUN})?(?:\s+(?:in )?(?:all|total))?`;
const COUNT_ALONE = new RegExp(String.raw`^${TOTAL}$`, 'iu');
const COUNT_BREAKDOWN = new RegExp(String.raw`^(?:${COUNT}\s+${COUNT_NOUN}|(?:(?:release|weekly|overall)\s+)?totals?)\s*:\s*(.+)$`, 'iu');
const COUNT_SCOPE = new RegExp(String.raw`^${COUNT}(?:\s+${COUNT_NOUN})?\s+${WHERE}\s+(.+)$`, 'iu');
const COUNT_ROSTER = new RegExp(String.raw`^(.+?)\s+${TOTAL}$`, 'iu');
const LABELED_COUNT = new RegExp(String.raw`^(.+?)(?:\s*[:—–]\s*|\s+-\s+)${TOTAL}$|^(.+?)\s*\(\s*${TOTAL}\s*\)$`, 'iu');

// Category labels get a broader vocabulary only when punctuation marks them as labels.
// The undelimited tail of a count gets only an ordinary site name or a structural scope.
const PROPER_LABEL = /^\p{Lu}[\p{L}\p{N}.-]*(?:\s+\p{Lu}[\p{L}\p{N}.-]*){0,3}$/u;
// A scope names where the counts landed or who they are for, and may qualify it ("the mobile apps",
// "Android and iOS users"). Lowercase qualifiers need a determiner, so "Live help streamers" stays a sentence.
const SCOPE_HEAD = '(?:apps?|sites?|services?|projects?|teams?|areas?|platforms?|pages?|products?|clients?|devices?|browsers?'
    + '|phones?|tablets?|screens?|users?|viewers?|members?|people|streamers?|creators?|players?|readers?|writers?'
    + '|developers?|admins?|moderators?|hosts?)';
const SCOPE_DETERMINER = '(?:(?:all|both|each|every)(?: (?:of )?(?:the|these|those|our|your))?|the|these|those|our|your)';
const SCOPE_JOIN = '(?:,? (?:and|or|&) |, | )';
const SCOPE_WORD = '(?!' + READER_CLAUSE + '\\b)[\\p{L}\\p{N}][\\p{L}\\p{N}.-]*';
const AREA = new RegExp(String.raw`^${SCOPE_DETERMINER} (?:${COUNT} )?(?:${SCOPE_WORD}${SCOPE_JOIN}){0,4}${SCOPE_HEAD}$`, 'iu');
const NAMED_AREA = new RegExp(String.raw`^(?:${COUNT} )?((?:${SCOPE_WORD}${SCOPE_JOIN}){0,4})${SCOPE_HEAD}$`, 'iu');
// Case-insensitive \p{Lu} matches every letter, so the capitals are checked without the i flag.
const namedArea = (s) => {
    const m = NAMED_AREA.exec(s);
    return Boolean(m) && m[1].split(/,?\s+(?:and|or|&)\s+|,\s+|\s+/).filter(Boolean).every((w) => /\p{Lu}/u.test(w));
};
const countScope = (s) => /^[\p{L}\p{N}][\p{L}\p{N}.-]*$/u.test(s) || PROPER_LABEL.test(s) || AREA.test(s) || namedArea(s);
const CLAUSE_IN_LABEL = new RegExp(String.raw`\b${READER_CLAUSE}\b`, 'iu');
// A label that says what happens ("Captions stay in sync") is a reader outcome, not a category.
// Only words that are rarely part of a category name count, and never as the first word
// ("Saved posts", "Page loads" and "Video load times" stay categories).
const PREDICATE = new RegExp(String.raw`\b(?:stay(?:s|ed)?|remain(?:s|ed)?|kept|works|worked|starts|stop(?:s|ped)?`
    + String.raw`|come(?:s)?|came|go(?:es)?|went|gone|return(?:s|ed)?|appear(?:s|ed)?|arrive(?:s|d)?|behave(?:s|d)?|fits`
    + String.raw`|reaches|waits|survive(?:s|d)?|resume(?:s|d)?|recover(?:s|ed)?|happen(?:s|ed)?`
    + String.raw`|line(?:s|d)? up|catch(?:es)? up|caught up|has|have|had`
    + String.raw`|faster|sooner|quicker|smoother|easier|clearer|again|anymore|no longer|never|\p{L}+n['’]t)\b`, 'iu');
// A participle is a predicate when nothing follows it or a preposition or adverb does ("Uploads resumed after
// a drop"); before a noun it is a category adjective ("Live scheduled posts"). Report verbs only say that work happened.
const PARTICIPLE = /^\p{L}{2,}ed$/u;
const AFTER_PREDICATE = new Set(('after before when while during in on at for from to with without again back up down out off '
    + 'over through across into until once').split(' '));
const participleOutcome = (words) => words.some((w, i) => i > 0 && PARTICIPLE.test(w) && !/(?:eed|hundred)$/i.test(w)
    && !REPORTED.test(w) && (i === words.length - 1 || AFTER_PREDICATE.has(words[i + 1].toLowerCase()) || /\p{L}ly$/u.test(words[i + 1])));
const outcome = (s) => !pointer(s) && (PREDICATE.test(s.replace(/^\S+\s*/, ''))
    || participleOutcome(s.split(/\s+/).map((w) => w.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, ''))));
// A label may name its audience or place with the reader words ("For signed-in members", "Live for viewers").
const scopeLabel = (s) => s.split(/^(?:for|on|in|across)\s+|\s+(?:for|on|in|across)\s+/i).filter(Boolean)
    .every((part) => countScope(part) || NAMED_AREA.test(part));
const label = (s) => /^[\p{L}\p{N}][\p{L}\p{N} .,&/’'-]{0,79}$/u.test(s)
    && !outcome(s) && (!CLAUSE_IN_LABEL.test(s) || scopeLabel(s));
function countField(text) {
    if (COUNT_ALONE.test(text)) return true;
    const marked = LABELED_COUNT.exec(text);
    if (marked && label(marked[1] || marked[2])) return true;
    const field = COUNT_SCOPE.exec(text) || COUNT_ROSTER.exec(text);
    return Boolean(field && countScope(field[1]));
}

const MONTH = '(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?'
    + '|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)';
const DAY = String.raw`\d{1,2}(?:st|nd|rd|th)?`;
const DATE = String.raw`(?:\d{4}-\d{2}-\d{2}|${MONTH}\s+${DAY}(?:,?\s+\d{4})?|${DAY}\s+${MONTH}(?:\s+\d{4})?)`;
const SPAN = String.raw`(?:today|yesterday|this (?:week|round|release|month|time)|last week|the (?:last |latest )?release|(?:the )?week of ${DATE}|${DATE})`;
const DATED = String.raw`(?:on |as of |for |since |in |during )?${SPAN}`;
const TIME_LEAD = new RegExp(String.raw`^${DATED}(?:\s*[:,—–]\s*|\s+)`, 'i');
const TIME_TAIL = new RegExp(String.raw`(?:[\s,]+${DATED}|\s*\(${DATED}\))$`, 'i');
const MONTH_DOT = new RegExp(String.raw`\b(${MONTH})\.(?=\s+\d{1,2}\b)`, 'gi');
const REPORT_VERB = '(?:shipped|made|released|landed|added|pushed|rolled out|changed|fixed|updated|includes?)';
const REPORTED = new RegExp(String.raw`^(?:${REPORT_VERB}|improved|tweaked|polished|resolved|addressed|squashed|merged`
    + '|deployed|patched|touched|covered|listed|mentioned|planned|requested|reported|included)$', 'i');
const REPORT_LEAD = new RegExp(String.raw`^(?:(?:we(?:['’]ve| have)?|this release) ${REPORT_VERB}|there (?:are|were|was|is))\s+`, 'i');
const REPORT_TAIL = new RegExp(String.raw`\s+(?:(?:was|were) )?${REPORT_VERB}$`, 'i');
const REPORT_INVERSION = new RegExp(String.raw`^(${COUNT}\s+${COUNT_NOUN})\s+(?:(?:was|were) )?${REPORT_VERB}\s+(?=${WHERE}\b)`, 'iu');

function countSummary(text) {
    const summary = text
        .replace(TIME_LEAD, '')
        .replace(/^(?:across|in|on|for) [^,]+,\s+/i, '')
        .replace(REPORT_LEAD, '')
        .replace(TOTAL_PREFIX, '')
        .replace(TIME_TAIL, '')
        .replace(REPORT_TAIL, '')
        .replace(REPORT_INVERSION, '$1 ');
    if (countField(summary)) return true;
    const breakdown = COUNT_BREAKDOWN.exec(summary);
    const fragments = (breakdown?.[1] || summary).split(/[,;]\s+(?:(?:and|or)\s+)?|\s+(?:and|or|&|\/|\+)\s+/i);
    // A generic direction appended to counts is still only a list introduction.
    return fragments.every((fragment, i) => countField(fragment) || (i > 0 && generic(fragment))
        || ((breakdown || i > 0) && PROPER_LABEL.test(fragment)));
}

// Directions, a document kind and a location or purpose still don't explain what changed.
// Anchor the entire caption so a direction followed by an actual reader benefit stays prose.
const CAPTION_SUBJECT = "(?:(?:the |all (?:the )?|this (?:week|round|release|month)['’]s )?(?:(?:full|complete|release|weekly) )*"
    + "(?:list|table|breakdown|changes|details|updates|patch notes|release notes|highlights|sources|source links|links|totals)"
    + "|(?:what|everything) (?:we shipped|shipped|changed|landed|went out|is new)|what['’]s new)";
const CAPTION_LOCATION = '(?:below|above|here|(?:in|from) (?:the )?(?:table|list|breakdown|sources|source notes)(?: below| above| here)?)';
const CAPTION_PURPOSE = '(?:details|more|' + CAPTION_SUBJECT + ')';
const GENERIC_CAPTION = new RegExp("^(?:for (?:details|more), )?(?:(?:here|there)(?:['’]s| is| are) "
    + "|(?:(?:you can )?(?:see|read|find|check out)|scroll down (?:for|to (?:see|read|find))|we (?:list|show|summarize)) "
    + "|(?:below|following) (?:is|are) |(?:the )?(?:following (?:table|list)|(?:table|list) below) (?:lists|shows|contains) )?"
    + "(?:a (?:quick )?(?:list|summary|rundown|look) (?:of|at) )?"
    + CAPTION_SUBJECT + '(?: ' + DATED + ')?'
    + '(?: (?:follows?|(?:is |are )?(?:listed |shown |provided |available )?' + CAPTION_LOCATION + '))?'
    + '(?: for ' + CAPTION_PURPOSE + ')?$', 'i');

// A sentence made only of these words points at the list without saying anything about it:
// "Check the table below.", "Everything is in the table.", "The table has the details."
const POINTER_WORDS = new Set(('a an the this that these those all every everything each any some more most rest whole entire full '
    + 'complete other table tables list lists breakdown breakdowns detail details change changes update updates note notes patch '
    + 'release releases highlight highlights source sources link links total totals summary rundown overview recap log changelog '
    + 'item items section fold below above here there following follows in at on of to into with down further from for about '
    + 'see check read find look have has take scroll open expand visit view browse consult refer is are be been it its you your '
    + 'we our us can will may want please just also head jump go quick short closer brief what shipped changed landed went out new '
    + 'week weekly round month time today').split(' '));
const DATED_ANY = new RegExp(SPAN, 'gi');
function pointer(text) {
    const words = String(text).replace(DATED_ANY, ' ').toLowerCase().replace(/['’]s\b/g, '').match(/\p{L}+/gu) || [];
    return words.length > 0 && words.every((w) => POINTER_WORDS.has(w));
}
// A pointer can name the sites it covers: "See the table below for Live and Run."
const SCOPED_POINTER = /^(.*\S)\s+(?:for|on|in|across|from|about)\s+(.+)$/i;
function generic(text) {
    if (GENERIC_CAPTION.test(text) || pointer(text)) return true;
    const m = SCOPED_POINTER.exec(text);
    return Boolean(m) && pointer(m[1]) && m[2].split(/,?\s+(?:and|or|&)\s+|,\s+/).every(countScope);
}

function hasEditorialSentence(text) {
    return text.replace(MONTH_DOT, '$1').split(/(?<=[.!?])\s+/).some((sentence) => {
        const line = sentence.replace(/^[—–-]\s+|[.!?:]+$/g, '').trim();
        return /\p{L}{2}/u.test(line) && !generic(line) && !countSummary(line);
    });
}

function narrative({ tag, text, outsideLink }) {
    if (tag !== 'p' && tag !== 'li') return false;
    if (/^[—–]\s*(?:the\s+)?OpenVibe crew\b/i.test(text)) return false;
    return hasEditorialSentence(text) && hasEditorialSentence(outsideLink.replace(/<[^>]+>/g, ' '));
}

function hasNarrative(body) { return renderedBlocks(body).some(narrative); }

function templateIssues({ title = '', dek = '', body = '' } = {}, { patchNotes = false } = {}) {
    const issues = [];
    const blocks = renderedBlocks(body);
    const fields = [['title', plain(String(title).replace(/[*_]/g, ''))], ['dek', plain(String(dek).replace(/[*_]/g, ''))],
        ['body', blocks.map((block) => block.text).join('\n')]];
    for (const [where, prose] of fields) {
        for (const match of prose.matchAll(TEMPLATE_RE)) {
            issues.push({ code: 'slop.patch_template', where, phrase: match[0], line: lineAt(prose, match.index),
                message: 'This line repeats the old patch notes template. Say what changed for the reader.' });
        }
    }
    if (patchNotes && !blocks.some(narrative)) {
        issues.push({ code: 'slop.patch_counts', where: 'body', message: 'Tell the reader what changed, outside the counts, sources and quotes.' });
    }
    return issues;
}

const paragraphs = (prose) => prose.split(/\n{2,}/).map((p) => p.trim()).filter((p) => p && !/^#{1,6}\s/.test(p) && !/^[-*]\s/.test(p));
const sentencesOf = (prose) => prose.replace(/\s+/g, ' ').split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter((s) => s.split(/\s+/).length > 2);
const stddev = (xs) => { if (!xs.length) return 0; const mean = xs.reduce((a, b) => a + b, 0) / xs.length; return Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / xs.length); };
const wordsOf = (s) => s.split(/\s+/).filter(Boolean).length;

/** The structures, as warnings: [{ code, message, detail }]. */
function structuresIn(body) {
    const prose = proseOf(body);
    const out = [];
    const words = wordsOf(prose);
    if (/\bnot only\b[^.!?]{0,160}\bbut also\b/i.test(prose)) out.push({ code: 'structure.not_only', message: 'The "not only X, but also Y" shape is a tell. Say both things as two sentences.', detail: 'not only … but also' });
    if (/\bit(?:'| i)s not (?:just|only)\b[^.!?]{0,100}[,;]\s*it(?:'| i)s\b/i.test(prose)) out.push({ code: 'structure.not_just', message: 'The "it\'s not just X, it\'s Y" shape is a tell. Say what it is, then what else it is.', detail: 'it\'s not just X, it\'s Y' });
    for (const w of ['Despite its challenges', 'Challenges and Legacy', 'Future Outlook']) if (new RegExp(`\\b${w}\\b`, 'i').test(prose)) out.push({ code: 'structure.essay_cliche', message: `"${w}" is the shape of a generated essay, not a patch note.`, detail: w });
    const paras = paragraphs(prose);
    const emDashes = (prose.match(/—/g) || []).length;
    if (words >= 100 && emDashes > words / 100) out.push({ code: 'structure.em_dash', message: `${emDashes} em dashes in ${words} words. Use a full stop.`, detail: `${emDashes} dashes / ${words} words` });
    const boldParas = paras.filter((p) => (p.match(/\*\*[^*\n]+\*\*/g) || []).length > 1);
    if (boldParas.length) out.push({ code: 'structure.bold', message: `Bold on more than one phrase in ${boldParas.length} paragraph${boldParas.length === 1 ? '' : 's'}. Bold one thing, or nothing.`, detail: boldParas[0].slice(0, 80) });
    const lists = paras.filter((p) => /\b\w+(?:,\s*\w+){2},?\s+(?:and|or)\s+\w+/i.test(p) || (p.split('\n').filter((l) => /^\s*[-*]\s+/.test(l)).length === 3));
    if (paras.length >= 3 && lists.length / paras.length >= 0.6) out.push({ code: 'structure.three_item_lists', message: 'Almost every paragraph carries a three-item list. Vary the shape; a list is not a paragraph.', detail: `${lists.length} of ${paras.length} paragraphs` });
    const openers = new Map();
    for (const p of paras) {
        const opener = p.replace(/[*_`#>]/g, '').split(/\s+/).slice(0, 3).join(' ').toLowerCase();
        if (opener.split(' ').length === 3) openers.set(opener, (openers.get(opener) || 0) + 1);
    }
    for (const [opener, n] of openers) if (n >= 3) out.push({ code: 'structure.same_opener', message: `"${opener}" opens ${n} paragraphs. Start one of them differently.`, detail: opener });
    const sentences = sentencesOf(prose);
    if (sentences.length >= 8) {
        const sd = stddev(sentences.map(wordsOf));
        if (sd < 2.5) out.push({ code: 'structure.uniform_sentences', message: `Every sentence is about ${Math.round(sentences.map(wordsOf).reduce((a, b) => a + b, 0) / sentences.length)} words. Let one be short and one be longer.`, detail: `sd ${sd.toFixed(1)}` });
    }
    if (paras.length >= 4) {
        const lens = paras.map((p) => wordsOf(p.replace(/\n/g, ' ')));
        const mean = lens.reduce((a, b) => a + b, 0) / lens.length;
        if (mean > 10 && (Math.max(...lens) - Math.min(...lens)) / mean <= 0.25) out.push({ code: 'structure.uniform_paragraphs', message: 'Every paragraph is the same length. A one-line paragraph is allowed.', detail: `mean ${Math.round(mean)} words` });
    }
    const last = paras[paras.length - 1] || '';
    const first = paras[0] || '';
    if (/^(in conclusion|in summary|overall|to sum up|all in all)\b/i.test(last)) out.push({ code: 'structure.restating_conclusion', message: 'The last paragraph announces a conclusion and restates the post. End on the last fact.', detail: last.slice(0, 80) });
    else if (paras.length >= 3 && first && last) {
        const stop = new Set('a an the and or but of to in on for with is are was were this that it its we our you your they their as at by from be been has have had not no so if then than more most all any'.split(' '));
        const nouns = (s) => new Set(s.toLowerCase().match(/[a-z]{4,}/g) || []);
        const f = nouns(first); const l = nouns(last);
        if (f.size >= 6 && l.size >= 6 && [...f].filter((w) => l.has(w) && !stop.has(w)).length / Math.min(f.size, l.size) >= 0.6) out.push({ code: 'structure.restating_conclusion', message: 'The last paragraph repeats the first one. Cut it or end on a fact.', detail: last.slice(0, 80) });
    }
    return out;
}

/** Everything the slop check says about a post: blocking phrases and warning structures. */
function scan({ title = '', dek = '', body = '', tags = [], captions = [] } = {}) {
    const blocking = templateIssues({ title, dek, body }, { patchNotes: true });
    const texts = [['title', title], ['dek', dek], ['body', body], ...[...tags].map((t, i) => [`tag ${i + 1}`, String(t)]), ...[...captions].map((c, i) => [`caption ${i + 1}`, String(c)])];
    for (const [where, text] of texts) {
        for (const p of phrasesIn(text)) blocking.push({ code: 'slop.phrase', where, ...p });
    }
    const warnings = structuresIn(body).map((w) => ({ ...w, where: 'body' }));
    if (/\b(?:the|this|that|latest) shipped\b/i.test(proseOf(body))) warnings.push({ code: 'slop.shipped_noun', where: 'body', message: '"Shipped" is a verb here, not a noun. Say what shipped, or say it landed.' });
    if (tags.some((t) => /^(major|huge|amazing|incredible)$/i.test(String(t)))) warnings.push({ code: 'slop.tag', where: 'tags', message: 'A tag is not a mood ("major"). Name the thing it is about.' });
    return { blocking, warnings };
}

module.exports = { scan, templateIssues, hasNarrative, phrasesIn, structuresIn, proseOf, withoutSourced, sourcedLines, BANNED, FILLER, REWRITES };
