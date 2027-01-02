'use strict';
/**
 * A picture for a post, sent as its bytes (POST /api/v1/posts/:id/images, and the same with a key): checked that it is
 * a picture, made ready for the web, kept in OpenVibe.Media under Blog's own name and attached to the post. The answer
 * has the line to put into the body. A writer's bot needs nothing but its blog key for this.
 *
 * What a camera or phone writes into a file (where it was taken, by what, when) is not kept: the picture is encoded
 * anew, turned the right way up. An animated GIF or WebP stays animated.
 */
const { ApiError } = require('../http/errors');
const { pictureVisibilityFor } = require('./file-visibility');

const MAX_BYTES = 15 * 1024 * 1024;
const MAX_WIDTH = 2400;
const MAX_PIXELS = 60e6; // all frames of an animation together
const FORMATS = { jpeg: 'JPEG', png: 'PNG', webp: 'WebP', gif: 'GIF', heif: 'AVIF' };

/** Words that can stand inside a block's "…": one line, no quote or brace that would end the attribute. */
const attr = (s) => String(s).replace(/[\r\n\t ]+/g, ' ').replace(/"/g, '\'').replace(/\{/g, '(').replace(/\}/g, ')').trim();

/**
 * A post's picture is kept in Media at no wider an audience than the post (domain/file-visibility.js
 * pictureVisibilityFor): public only for a published public post, unlisted for an unlisted one, private for a draft,
 * a scheduled or unpublished post, members-only or private. From then on it follows the post (follow.kept): it opens
 * when the post is published for everyone and closes when it is taken back, so the figure a writer saved in a draft
 * shows once the post is out, and a draft or members picture's Media link opens for nobody who may not read the post.
 */
function createPostImages({ posts, access, store, upload = null, sharp = null, visibility: follow = null }) {
    const on = Boolean(upload && sharp);

    /** The bytes as a WebP no wider than MAX_WIDTH → { buf, width, height, animated }. */
    async function webReady(bytes) {
        let meta;
        try { meta = await sharp(bytes, { limitInputPixels: MAX_PIXELS }).metadata(); } catch { meta = null; }
        if (!meta || !FORMATS[meta.format] || !meta.width || !meta.height) throw new ApiError(422, 'image.not_a_picture', `Send the bytes of a picture: ${Object.values(FORMATS).join(', ')}`);
        const animated = (meta.pages || 1) > 1;
        if (meta.width * (meta.pageHeight || meta.height) * (meta.pages || 1) > MAX_PIXELS) throw new ApiError(422, 'image.too_many_pixels', `The picture is larger than ${MAX_PIXELS / 1e6} megapixels in all`);
        try {
            const { data, info } = await sharp(bytes, { animated, limitInputPixels: MAX_PIXELS }).rotate()
                .resize({ width: MAX_WIDTH, withoutEnlargement: true }).webp({ quality: 88 }).toBuffer({ resolveWithObject: true });
            return { buf: data, width: info.width, height: info.pageHeight || info.height, animated };
        } catch { throw new ApiError(422, 'image.not_a_picture', 'The picture could not be read to its end'); }
    }

    async function add(viewer, post, bytes, { alt, caption = null, role = 'inline', position = 0 } = {}) {
        if (!on) throw new ApiError(503, 'image.unavailable', 'Pictures cannot be taken in right now');
        if (!await access.canWrite(store, viewer, await posts.blogOf(post), 'edit', post)) throw new ApiError(403, 'post.forbidden', 'You cannot edit this post');
        if (!Buffer.isBuffer(bytes) || !bytes.length) throw new ApiError(422, 'image.empty', 'Send the picture itself as the request\'s body, with its Content-Type (image/png, image/jpeg, image/webp, image/gif, image/avif)');
        const says = attr(alt == null ? '' : alt).slice(0, 300);
        if (!says) throw new ApiError(422, 'image.alt_required', 'Say what the picture shows in alt: it is read to people who cannot see it');
        if (!posts.MEDIA_ROLES.includes(role)) throw new ApiError(422, 'media.invalid_role', `role must be one of ${posts.MEDIA_ROLES.join(', ')}`);
        const under = caption == null ? '' : attr(caption).slice(0, 500);
        const pic = await webReady(bytes);
        // Read again after the picture was made ready: the post may have been taken back meanwhile.
        const current = posts.mustGet ? await posts.mustGet(post.id) : post;
        const visibility = pictureVisibilityFor(current);
        const obj = await upload(pic.buf, { mimeType: 'image/webp', filename: `post-${post.id}.webp`, visibility, metadata: { kind: 'post-image', post: post.id } });
        if (!obj || !obj.id) throw new ApiError(502, 'image.not_kept', 'OpenVibe.Media kept no picture; try again');
        const attachment = await posts.attach(viewer, post, { mediaId: obj.id, role, alt: says, caption: under || null, position });
        // From here the picture follows its post, also when the post changed while it was kept.
        if (follow) await follow.kept(obj.id, visibility, { blogId: current.blog_id || post.blog_id });
        return {
            image: { media_id: obj.id, width: pic.width, height: pic.height, bytes: pic.buf.length, animated: pic.animated },
            attachment,
            // A cover is shown by the page itself, and a gallery names its pictures together.
            block: role === 'cover' ? null : `:::figure{src="${obj.id}" alt="${says}"${under ? ` caption="${under}"` : ''} width="${pic.width}" height="${pic.height}"}:::`,
        };
    }
    return { add, enabled: on };
}

module.exports = { createPostImages, MAX_BYTES, MAX_WIDTH, attr };
