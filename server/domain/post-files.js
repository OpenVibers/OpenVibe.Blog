'use strict';
/**
 * Any file for a post, sent as its bytes (POST /api/v1/posts/:id/files?name&title&caption&size&cover&allow_personal):
 * read by openvibe-shared/files in its own thread (readSafe, never read()), kept in OpenVibe.Media under Blog's name
 * with its own name and type, attached with the role 'file', and answered with what is in it and the line for the body.
 *
 * What the reader finds (e-mail addresses, IPs, phone and card numbers) is said as what, how many and where, never a
 * value. Such a file is refused until its writer says what to do: cover=1 keeps the original private and attaches a
 * copy with them covered; allow_personal=1 takes it as it is. Keys and tokens are refused always, and so are programs:
 * by their name, by what the reader says they are and by their own first bytes, whatever they are called.
 *
 * Only what the reader reads word by word is checked (tables, JSON and other trees, Markdown, code, logs, text, …).
 * A PDF, a recording, a video, a font or a 3D model is not: such a file is refused (file.not_checked) until its writer
 * says unchecked=1, that they looked at it themselves. An archive and a file of no known type can hide a program, a
 * key or personal data where nothing here looks, so they are refused always (file.opaque), and so is a file whose
 * reading stopped before its end.
 *
 * Every file is private in Media, whatever its post is now (Media cannot change that later), and gated
 * (store.gatedMedia): its post links it through Blog's /files/:media_id (http/public.js), which opens it only for
 * whoever may read the post at that moment. A draft's file opens once the post is published, and stops opening when
 * the post is unpublished, deleted or made members-only or private.
 * A picture sent here is the same as one sent to /images: made ready for the web, without what a camera wrote into it.
 */
const files = require('openvibe-shared/files');
const { ApiError } = require('../http/errors');
const { attr } = require('./post-images');

const MAX_BYTES = 25 * 1024 * 1024;
const SIZES = ['card', 'open', 'chip'];
const PROGRAMS = new Set(['application/vnd.microsoft.portable-executable', 'application/x-elf', 'application/x-mach-binary', 'application/wasm']);
const RUNS = /\.(exe|dll|msi|msix|scr|com|bat|cmd|ps1|vbs|vbe|wsf|jar|apk|appx|dmg|pkg|deb|rpm|so|dylib|wasm)$/i;
/** The kinds the reader reads word by word, so that what it finds (or does not) can be trusted. */
const CHECKED = new Set(['table', 'tree', 'notebook', 'geo', 'markdown', 'code', 'log', 'text', 'diff', 'subtitles', 'calendar']);
/** Kinds whose words the reader does not look at, but which cannot run: taken with unchecked=1. */
const UNCHECKED = new Set(['pdf', 'audio', 'video', 'font', 'model3d']);
const KIND_WORDS = { pdf: 'a PDF', audio: 'a recording', video: 'a video', font: 'a font', model3d: 'a 3D model', archive: 'an archive', binary: 'a file of this type' };

/** A program by its own first bytes, whatever its name or what the reader made of it: PE, ELF, Mach-O, WebAssembly. */
function isProgram(b) {
    if (!Buffer.isBuffer(b) || b.length < 4) return false;
    if (b[0] === 0x7f && b[1] === 0x45 && b[2] === 0x4c && b[3] === 0x46) return true;                  // ELF
    if (b[0] === 0 && b[1] === 0x61 && b[2] === 0x73 && b[3] === 0x6d) return true;                     // \0asm
    const m = b.readUInt32BE(0);
    if ([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe, 0xbebafeca].includes(m)) return true; // Mach-O (and fat)
    if (b[0] === 0x4d && b[1] === 0x5a && b.length >= 0x40) {                                           // MZ … PE\0\0
        const at = b.readUInt32LE(0x3c);
        return at + 4 <= b.length && b.readUInt32BE(at) === 0x50450000;
    }
    return false;
}
/** The reader stopped before the end (its hard stop, or a file it could not read): what it found is not all there is. */
const stopped = (model) => /took too long|could not be read|Only the first/i.test(String(model.problem || ''));

const WORDS = { email: ['e-mail address', 'e-mail addresses'], ip: ['IP address', 'IP addresses'], phone: ['phone number', 'phone numbers'],
    card: ['card number', 'card numbers'], key: ['key or token', 'keys or tokens'] };

/** "2 e-mail addresses (email) and 1 phone number (L4)": what, how many and where, never a value. */
function said(findings) {
    const parts = findings.map((f) => {
        const w = WORDS[f.what] || [f.what, f.what];
        const where = (f.where || []).slice(0, 5).join(', ');
        return `${f.count} ${f.count === 1 ? w[0] : w[1]}${where ? ` (${where})` : ''}`;
    });
    return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0] || '';
}

/** A file's own name, without a folder or anything that is not a letter of a name. */
const nameOf = (s) => String(s == null ? '' : s).split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f"{}<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 160);
const yes = (v) => v === true || v === '1' || v === 'true' || v === 'on';

function createPostFiles({ posts, access, store, upload = null, images = null, reader = files, urlFor = null }) {
    const on = Boolean(upload);

    /** Always private in Media: who may open it is decided by Blog at every open (GET /files/:media_id). */
    async function keep(bytes, model, name, post, metadata) {
        const obj = await upload(bytes, { mimeType: model.mime || 'application/octet-stream', filename: name, visibility: 'private', metadata: { kind: 'post-file', post: post.id, ...metadata } });
        if (!obj || !obj.id) throw new ApiError(502, 'file.not_kept', 'OpenVibe.Media kept no file; try again');
        return obj.id;
    }

    async function add(viewer, post, bytes, { name, title, caption, size, cover, allowPersonal, unchecked, alt } = {}) {
        if (!on) throw new ApiError(503, 'file.unavailable', 'Files cannot be taken in right now');
        if (!await access.canWrite(store, viewer, await posts.blogOf(post), 'edit', post)) throw new ApiError(403, 'post.forbidden', 'You cannot edit this post');
        if (!Buffer.isBuffer(bytes) || !bytes.length) throw new ApiError(422, 'file.empty', 'Send the file itself as the request\'s body');
        const file = nameOf(name);
        if (!file) throw new ApiError(422, 'file.name_required', 'Say the file\'s name in name, with its ending: report.csv');
        const shown = size == null || size === '' ? 'card' : String(size);
        if (!SIZES.includes(shown)) throw new ApiError(422, 'file.invalid_size', `size must be one of ${SIZES.join(', ')}`);
        const heading = title == null ? '' : attr(title).slice(0, 300);
        const under = caption == null ? '' : attr(caption).slice(0, 500);

        const model = await reader.readSafe(bytes, { name: file });
        if (model.kind === 'image' && images && images.enabled) {
            const out = await images.add(viewer, post, bytes, { alt: alt != null ? alt : heading, caption: under || null, role: 'inline' });
            return { ...out, file: { media_id: out.image.media_id, name: file, kind: 'image', mime: 'image/webp', bytes: out.image.bytes }, findings: [] };
        }
        if ((model.kind === 'binary' && PROGRAMS.has(model.mime)) || RUNS.test(file) || isProgram(bytes)) {
            throw new ApiError(422, 'file.program', 'Programs cannot be attached to a post. Send what it makes, or a link to where it can be downloaded.');
        }
        const what = KIND_WORDS[model.kind] || 'a file of this type';
        if (!CHECKED.has(model.kind) && !UNCHECKED.has(model.kind)) {
            throw new ApiError(422, 'file.opaque', `This is ${what}: what is inside it (a program, a key, personal data) cannot be checked, so it cannot be attached. Send the files in it one by one, or a link to where it can be downloaded.`);
        }
        if (stopped(model)) {
            throw new ApiError(422, 'file.not_checked', 'This file could not be read to its end, so what is in it could not be checked for personal data or keys. Send a smaller file, or its parts one by one.');
        }
        if (UNCHECKED.has(model.kind) && !yes(unchecked)) {
            throw new ApiError(422, 'file.not_checked', `This is ${what}: its words are not read here, so it was not checked for e-mail addresses, phone or card numbers, keys or tokens. Look at it yourself and send it again with unchecked=1 to attach it as it is, or send what it says as text, Markdown, CSV or JSON.`);
        }
        const found = Array.isArray(model.findings) ? model.findings : [];
        const keys = found.filter((f) => f.what === 'key');
        if (keys.length) throw new ApiError(422, 'file.has_key', `This file holds ${said(keys)}. Take them out and send it again: a key in a post works for whoever reads it.`, { findings: found });
        const personal = found.filter((f) => f.what !== 'key');
        let kept = bytes, view = model, original = null;
        if (personal.length && yes(cover)) {
            const copy = await reader.coverSafe(bytes, { name: file, what: personal.map((f) => f.what) });
            const again = copy && copy.bytes ? await reader.readSafe(copy.bytes, { name: file }) : null;
            // A copy that still shows something is no covered copy.
            if (!again || (again.findings || []).length) throw new ApiError(422, 'file.not_covered', `${copy && copy.problem ? copy.problem : 'A covered copy could not be made of this file.'} It holds ${said(personal)}.`, { findings: found });
            original = await keep(bytes, model, file, post, { role: 'original' });
            kept = copy.bytes;
            view = again;
        } else if (personal.length && !yes(allowPersonal)) {
            throw new ApiError(422, 'file.personal_data', `This file holds ${said(personal)}. Send it with cover=1 for a copy with them covered (the original stays private), or allow_personal=1 to attach it as it is.`, { findings: found });
        }
        const mediaId = await keep(kept, view, file, post, original ? { role: 'covered', original } : {});
        // Gated before it is attached: no page ever links it to Media's public door.
        await store.gatedMedia.add(mediaId, post.id);
        const attachment = await posts.attach(viewer, post, { mediaId, role: 'file', alt: heading || file, caption: under || null }, { read: true });
        const attrs = [`src="${mediaId}"`, shown !== 'card' ? `size="${shown}"` : '', heading ? `title="${heading}"` : '', under ? `caption="${under}"` : ''].filter(Boolean).join(' ');
        return {
            file: { media_id: mediaId, name: file, kind: view.kind, mime: view.mime, bytes: kept.length, title: view.title || null, facts: view.facts || [],
                cut: view.cut || null, problem: view.problem || null, visibility: 'private', url: urlFor ? urlFor(mediaId, { gated: true }) : null,
                covered: Boolean(original), original_id: original, checked: CHECKED.has(view.kind) },
            // For the writer who sent it only: never stored with the post, never in a page.
            findings: found,
            attachment,
            block: `:::file{${attrs}}:::`,
        };
    }
    return { add, enabled: on };
}

module.exports = { createPostFiles, MAX_BYTES, said, nameOf, isProgram, CHECKED, UNCHECKED };
