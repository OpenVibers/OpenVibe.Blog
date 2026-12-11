'use strict';
/**
 * A post's cover, drawn for it (12-11; the owner, on a devblog post with a bare title: "use the screenshots and the AI
 * image gen and use openvibe.exchange to generate like a cover thing image or some shit for the blogs … custom
 * background"). The devblog posts had no picture unless Host happened to have a screenshot of the page, so the post's
 * banner, its sections and its card in the feed were words only.
 *
 *   createCovers({ config, posts, media, fetchImpl, log, sharp, upload })
 *     make(viewer, post, { title, dek, site, shot }) → { mediaId, composed } | { skipped: why }
 *       1. art: OpenVibe.AI's /v1/images/generations (the Exchange's image models, Blog's service token, at most
 *          COVER_MAX_USD a picture) draws the post's subject in OpenVibe's look: dark, teal and violet light, no words,
 *          no logos, no people's faces;
 *       2. the screenshot: when the post has one (a page the story changed), it is framed over the art, so the cover
 *          shows the real thing and the art is its background;
 *       3. stored in Media under Blog's own namespace and attached to the post as its cover (the banner, the page's
 *          background and the feed card's picture all read the cover).
 *     enabled                       AI, Media and Blog's credentials are configured (BLOG_COVERS=0 turns it off)
 *
 * A cover that cannot be made leaves the post as it was: the art is optional, the post is not.
 */
const COVER_MAX_USD = 0.08;
const W = 1600;
const H = 900;

/** What the picture should show: the subject in OpenVibe's look, never text (image models misspell it). */
function promptFor({ title, dek, site }) {
    const subject = String(title || '').replace(/\s+/g, ' ').trim().slice(0, 160);
    const about = String(dek || '').replace(/\s+/g, ' ').trim().slice(0, 300);
    return [
        `Editorial cover illustration for a developer blog post: "${subject}".`,
        about ? `What it is about: ${about}` : '',
        site ? `It is about the ${String(site).slice(0, 40)} site of OpenVibe, an open network of streaming and creator websites.` : '',
        'Style: modern abstract tech art, deep navy background, glowing teal and violet light, soft gradients, clean geometric',
        'shapes and interface-like panels that hint at the subject. Wide 16:9 composition with calm space in the middle.',
        'No text, no letters, no numbers, no logos, no watermarks, no human faces.',
    ].filter(Boolean).join(' ');
}

function createCovers({ config = {}, posts, media, fetchImpl = globalThis.fetch, log = console, sharp = null, upload = null, aiToken = null } = {}) {
    const aiUrl = String(config.aiUrl || '').replace(/\/+$/, '');
    const on = config.covers !== false && !!aiUrl && !!(aiToken || (config.oauth && config.oauth.clientSecret)) && !!upload;
    let tokens = aiToken;
    if (!tokens && on) {
        const { serviceAuth } = require('openvibe-contracts');
        tokens = serviceAuth.createTokenClient({
            tokenUrl: `${config.networkInternalUrl}/oauth/token`, clientId: config.oauth.clientId, clientSecret: config.oauth.clientSecret,
            audience: 'openvibe.ai', scope: 'ai.run.create ai.run.read', fetchImpl,
        });
    }

    async function art(prompt) {
        const res = await fetchImpl(`${aiUrl}/v1/images/generations`, {
            method: 'POST',
            headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...(await tokens.authHeaders()) },
            body: JSON.stringify({ prompt, size: '1536x1024', n: 1, response_format: 'b64_json', max_cost_usd: COVER_MAX_USD }),
            signal: AbortSignal.timeout(150000),
        });
        const d = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(`the art was not drawn (${res.status} ${(d && (d.code || (d.error && d.error.code))) || ''})`.trim());
        const first = d && Array.isArray(d.data) ? d.data[0] : null;
        if (first && first.b64_json) return Buffer.from(first.b64_json, 'base64');
        if (first && first.url && /^https:\/\//.test(first.url)) {
            const img = await fetchImpl(first.url, { signal: AbortSignal.timeout(30000) });
            if (img.ok) return Buffer.from(await img.arrayBuffer());
        }
        throw new Error('the art came back empty');
    }

    /** The screenshot over the art: 72 % of the width, rounded, with a soft shadow, a little below the middle. */
    async function compose(artBuf, shotBuf) {
        if (!sharp) return { buf: artBuf, composed: false };
        const base = await sharp(artBuf).resize(W, H, { fit: 'cover' }).toBuffer();
        if (!shotBuf) return { buf: await sharp(base).webp({ quality: 86 }).toBuffer(), composed: false };
        const sw = Math.round(W * 0.72);
        const shot = await sharp(shotBuf).resize({ width: sw, height: Math.round(H * 0.7), fit: 'inside' }).toBuffer({ resolveWithObject: true });
        const { width: w, height: hh } = shot.info;
        const r = 18;
        const mask = Buffer.from(`<svg width="${w}" height="${hh}"><rect width="${w}" height="${hh}" rx="${r}" ry="${r}"/></svg>`);
        const rounded = await sharp(shot.data).composite([{ input: mask, blend: 'dest-in' }]).png().toBuffer();
        const shadow = Buffer.from(`<svg width="${W}" height="${H}"><defs><filter id="b"><feGaussianBlur stdDeviation="22"/></filter></defs>`
            + `<rect x="${Math.round((W - w) / 2)}" y="${Math.round((H - hh) / 2 + 40)}" width="${w}" height="${hh}" rx="${r}" fill="rgba(0,0,0,0.55)" filter="url(#b)"/></svg>`);
        const buf = await sharp(base).composite([
            { input: shadow, left: 0, top: 0 },
            { input: rounded, left: Math.round((W - w) / 2), top: Math.round((H - hh) / 2 + 24) },
        ]).webp({ quality: 86 }).toBuffer();
        return { buf, composed: true };
    }

    async function make(viewer, post, { title, dek, site, shot = null } = {}) {
        if (!on) return { skipped: 'covers are not configured' };
        let shotBuf = null;
        if (shot && media && typeof media.download === 'function') {
            try { shotBuf = await media.download(shot.mediaId, { app: shot.app || null }); } catch { shotBuf = null; }
        }
        const raw = await art(promptFor({ title, dek, site }));
        const { buf, composed } = await compose(raw, shotBuf);
        const obj = await upload(buf, { mimeType: sharp ? 'image/webp' : 'image/png', filename: `cover-${post.id}.${sharp ? 'webp' : 'png'}`,
            visibility: 'public', metadata: { kind: 'cover', post: post.id } });
        const mediaId = obj && obj.id;
        if (!mediaId) throw new Error('Media kept no picture');
        await posts.attach(viewer, post, { mediaId, role: 'cover', alt: `Cover art for “${String(title || '').slice(0, 120)}”`, position: 0 });
        if (log && log.log) log.log(`[covers] ${post.id}: ${mediaId}${composed ? ' (with its screenshot)' : ''}`);
        return { mediaId, composed };
    }

    return { make, enabled: on, promptFor };
}

/** The Media upload for covers: Blog's namespace, a token for media.object.upload (Network grants it, #1341). */
function mediaUploader(config, fetchImpl = globalThis.fetch) {
    if (!(config.oauth && config.oauth.clientSecret && config.media && config.media.internalUrl)) return null;
    const { createServiceTokenClient } = require('openvibe-sdk/auth');
    const { createObjectsClient } = require('openvibe-sdk/media');
    const tokenClient = createServiceTokenClient({ tokenUrl: `${config.networkInternalUrl}/oauth/token`, clientId: config.oauth.clientId,
        clientSecret: config.oauth.clientSecret, audience: 'openvibe.media', scope: 'media.object.upload', fetch: fetchImpl });
    const objects = createObjectsClient({ app: config.media.app || 'blog', baseUrl: config.media.internalUrl, tokenClient, fetch: fetchImpl });
    return (buf, opts) => objects.upload(buf, { kind: 'file', ...opts });
}

module.exports = { createCovers, mediaUploader, promptFor, COVER_MAX_USD };
