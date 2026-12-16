'use strict';
// 12-16, the owner: "users are still missing their hats/equips/name effects and other shit they have setup in their
// network inventory account … that needs to applies to user's names everywhere across all sites". A name element
// carries a valid Network subject (data-ov-subject="usr_…"), else the username (data-ov-user="…"), for the shared
// items.js; AI, relayed, system, anonymous and invalid names stay unmarked. Same helper shape as MediaHub #662.
const { raw } = require('openvibe-publishing/ssr');

const SUBJECT_RE = /^usr_[0-9A-HJKMNP-TV-Z]{26}$/;
const USERNAME_RE = /^[A-Za-z0-9_.-]{1,40}$/;
const HIDDEN = (p) => !p || p.is_ai || p.is_relay || p.is_system || p.origin === 'ai';

function subjectOf(p) {
    if (HIDDEN(p)) return null;
    for (const k of ['subject', 'subject_id', 'author_subject', 'owner_subject', 'creator_subject', 'user_subject']) {
        const s = p[k];
        if (typeof s === 'string' && SUBJECT_RE.test(s)) return s;
    }
    return null;
}

function usernameOf(p) {
    if (HIDDEN(p) || p.is_anon) return null;
    const u = p.username;
    return typeof u === 'string' && USERNAME_RE.test(u) ? u : null;
}

function nameAttr(p) {
    const s = subjectOf(p);
    if (s) return ` data-ov-subject="${s}"`;
    const u = usernameOf(p);
    return u ? ` data-ov-user="${u}"` : '';
}

/** The attribute ready for an html`` template (raw), or '' when unmarked. */
function markAttr(p) {
    const a = nameAttr(p);
    return a ? raw(a) : '';
}

module.exports = { nameAttr, markAttr, subjectOf, usernameOf, SUBJECT_RE, USERNAME_RE };
