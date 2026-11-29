'use strict';
/**
 * Who each part of an update is credited to (the devblog look's author chip under each heading).
 *
 *   creditOf(story) → { name }: the site it is about ("OpenVibe.Design", "Design and Codes", "Actor, AI and 2 more")
 *   sectionsOf(body, stories) → [{ heading, author }] for the headings the post really has
 *
 * 11-29: the AI wrote two headings for one story and the second, matching no story title, fell back to the blog's owner.
 * A heading now goes to the story whose title and changes share the most words with it; one that shares none takes the
 * part before it. The fixed sections (The short version, Also shipped, …) are not credited.
 */
const { siteLabel, normaliseSubject } = require('./text');

function creditOf(s) {
    const names = [...new Set((s.entries || []).map((e) => siteLabel(e)).filter(Boolean).map((n) => n.charAt(0).toUpperCase() + n.slice(1)))];
    if (!names.length) return null;
    const name = names.length === 1 ? `OpenVibe.${names[0]}` : names.length === 2 ? `${names[0]} and ${names[1]}` : `${names[0]}, ${names[1]} and ${names.length - 2} more`;
    return { name: name.slice(0, 80) };
}

const FIXED = /^(the short version|also shipped|under the hood|what's next|thanks|the full list)$/i;
const SMALL = new Set(['the', 'and', 'for', 'with', 'now', 'its', 'your', 'you', 'that', 'this', 'from', 'are', 'not', 'one', 'own']);
const words = (s) => new Set((String(s || '').toLowerCase().match(/[a-z0-9][a-z0-9'-]{2,}/g) || []).filter((w) => !SMALL.has(w)));

function sectionsOf(body, stories = []) {
    const story = String(body || '').split(/<details/i)[0];
    const headings = [...story.matchAll(/^##\s+(.+)$/gm)].map((m) => m[1].trim()).filter((h) => h && !FIXED.test(h));
    const bags = stories.map((s) => ({ s, w: words([s.title, ...(s.entries || []).map((e) => normaliseSubject(e))].join(' ')) }));
    const out = [];
    let last = null;
    for (const heading of headings.slice(0, 20)) {
        const hw = words(heading);
        let best = null;
        let score = 0;
        for (const b of bags) {
            const n = [...hw].filter((w) => b.w.has(w)).length;
            if (n > score) { score = n; best = b.s; }
        }
        const author = best ? creditOf(best) : last;
        if (author) { out.push({ heading: heading.slice(0, 200), author }); last = author; }
    }
    return out;
}

module.exports = { creditOf, sectionsOf };
