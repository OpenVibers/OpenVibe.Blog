'use strict';
/**
 * Any file for a post, sent as its bytes (POST /api/v1/posts/:id/files?name&title&caption&size&cover&allow_personal):
 * read by openvibe-shared/files in its own thread (readSafe, never read()), kept in OpenVibe.Media under Blog's name
 * with its own name and type, attached with the role 'file', and answered with what is in it and the line for the body.
 *
 * What the reader finds (e-mail addresses, IPs, phone and card numbers) is said as what, how many and where, never a
 * value. Such a file is refused until its writer says what to do: cover=1 keeps the original private and attaches a
 * copy with them covered; allow_personal=1 takes it as it is. Keys and tokens are refused always, and so are programs.
 * A file of a post nobody else can read yet stays private in Media, and opens and closes with the post after that.
 * A picture sent here is the same as one sent to /images: made ready for the web, without what a camera wrote into it.
 */
const files = require('openvibe-shared/files');
const { ApiError } = require('../http/errors');
const { attr } = require('./post-images');
const { visibilityFor } = require('./file-visibility');

const MAX_BYTES = 25 * 1024 * 1024;
const SIZES = ['card', 'open', 'chip'];
const PROGRAMS = new Set(['application/vnd.microsoft.portable-executable', 'application/x-elf', 'application/x-mach-binary', 'application/wasm']);
const RUNS = /\.(exe|dll|msi|msix|scr|com|bat|cmd|ps1|vbs|vbe|wsf|jar|apk|appx|dmg|pkg|deb|rpm|so|dylib|wasm)$/i;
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

function createPostFiles({ posts, access, store, upload = null, images = null, reader = files, visibility: follow = null }) {
    const on = Boolean(upload);

    async function keep(bytes, model, name, post, visibility, metadata) {
        const obj = await upload(bytes, { mimeType: model.mime || 'application/octet-stream', filename: name, visibility, metadata: { kind: 'post-file', post: post.id, ...metadata } });
        if (!obj || !obj.id) throw new ApiError(502, 'file.not_kept', 'OpenVibe.Media kept no file; try again');
        return obj.id;
    }

    async function add(viewer, post, bytes, { name, title, caption, size, cover, allowPersonal, alt } = {}) {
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
        if ((model.kind === 'binary' && PROGRAMS.has(model.mime)) || RUNS.test(file)) {
            throw new ApiError(422, 'file.program', 'Programs cannot be attached to a post. Send what it makes, or a link to where it can be downloaded.');
        }
        const found = Array.isArray(model.findings) ? model.findings : [];
        const keys = found.filter((f) => f.what === 'key');
        if (keys.length) throw new ApiError(422, 'file.has_key', `This file holds ${said(keys)}. Take them out and send it again: a key in a post works for whoever reads it.`, { findings: found });
        const personal = found.filter((f) => f.what !== 'key');
        // Read again after the file was: the post may have been taken back while it was read.
        const visibility = visibilityFor(posts.mustGet ? await posts.mustGet(post.id) : post);
        let kept = bytes, view = model, original = null;
        if (personal.length && yes(cover)) {
            const copy = await reader.coverSafe(bytes, { name: file, what: personal.map((f) => f.what) });
            const again = copy && copy.bytes ? await reader.readSafe(copy.bytes, { name: file }) : null;
            // A copy that still shows something is no covered copy.
            if (!again || (again.findings || []).length) throw new ApiError(422, 'file.not_covered', `${copy && copy.problem ? copy.problem : 'A covered copy could not be made of this file.'} It holds ${said(personal)}.`, { findings: found });
            original = await keep(bytes, model, file, post, 'private', { role: 'original' });
            kept = copy.bytes;
            view = again;
        } else if (personal.length && !yes(allowPersonal)) {
            throw new ApiError(422, 'file.personal_data', `This file holds ${said(personal)}. Send it with cover=1 for a copy with them covered (the original stays private), or allow_personal=1 to attach it as it is.`, { findings: found });
        }
        const mediaId = await keep(kept, view, file, post, visibility, original ? { role: 'covered', original } : {});
        const attachment = await posts.attach(viewer, post, { mediaId, role: 'file', alt: heading || file, caption: under || null }, { read: true });
        // From here the file follows its post (domain/file-visibility.js), also when the post changed while it was kept.
        if (follow) await follow.kept(mediaId, visibility);
        const attrs = [`src="${mediaId}"`, shown !== 'card' ? `size="${shown}"` : '', heading ? `title="${heading}"` : '', under ? `caption="${under}"` : ''].filter(Boolean).join(' ');
        return {
            file: { media_id: mediaId, name: file, kind: view.kind, mime: view.mime, bytes: kept.length, title: view.title || null, facts: view.facts || [],
                cut: view.cut || null, problem: view.problem || null, visibility, covered: Boolean(original), original_id: original },
            // For the writer who sent it only: never stored with the post, never in a page.
            findings: found,
            attachment,
            block: `:::file{${attrs}}:::`,
        };
    }
    return { add, enabled: on };
}

module.exports = { createPostFiles, MAX_BYTES, said, nameOf };
