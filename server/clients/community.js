'use strict';

/**
 * Comments are OpenVibe.Community threads, referenced — never copied. A public post's thread is the
 * one Community resolves for EntityRef { service: 'blog', type: 'post', id } (openvibe-publishing/
 * discussion stores only the thread id, in blog_post_discussion_refs). Pages read the thread from
 * Community on render, so moderation and deletion there are always what readers see; a failure is
 * shown as "comments are unavailable", never as an empty or invented thread.
 *
 * Only PUBLIC posts get threads: a Community thread is readable by anyone who has its id, so a
 * members-only or private post must not have one.
 *
 * Calls with Blog's service token (audience openvibe.community):
 *   community.comment.write     resolve a thread; comment as the signed-in member (X-OV-Subject)
 *   community.comment.moderate  (optional) hide the thread of a post that was deleted or made non-public
 */
const { serviceAuth, http } = require('openvibe-contracts');
const { createDiscussionClient } = require('openvibe-publishing/discussion');

function createCommunity({ store, config, fetchImpl = globalThis.fetch }) {
    const base = config.community.internalUrl;
    const enabled = Boolean(config.oauth.clientSecret && base);
    const tokenClient = (scope) => serviceAuth.createTokenClient({
        tokenUrl: `${config.networkInternalUrl}/oauth/token`, clientId: config.oauth.clientId, clientSecret: config.oauth.clientSecret,
        audience: 'openvibe.community', scope, fetchImpl,
    });
    const writeTokens = enabled ? tokenClient('community.comment.write') : null;
    const modTokens = enabled ? tokenClient('community.comment.moderate') : null;
    const discussion = enabled ? createDiscussionClient({ communityUrl: base, tokenClient: writeTokens, fetchImpl }) : null;

    const refFor = (post, label) => ({ service: 'blog', type: 'post', id: post.id, ...(label ? { label: String(label).slice(0, 200) } : {}) });

    async function call(method, path, { tokens, subject, body, ctx, timeoutMs = 4000 } = {}) {
        const headers = { Accept: 'application/json', ...(ctx ? http.outboundHeaders(ctx) : {}) };
        if (tokens) Object.assign(headers, await tokens.authHeaders());
        if (subject) headers['X-OV-Subject'] = subject;
        if (body) headers['Content-Type'] = 'application/json';
        const res = await fetchImpl(`${base}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeoutMs) });
        const data = await res.json().catch(() => null);
        if (res.status === 401 && tokens && tokens.invalidate) tokens.invalidate();
        if (!res.ok) {
            const err = new Error((data && (data.detail || data.error)) || `Community answered ${res.status}`);
            err.status = res.status;
            err.code = data && data.code;
            throw err;
        }
        return data;
    }

    return {
        enabled,
        publicUrl: config.community.publicUrl,

        /** The stored thread id, or resolve it once through Community. Public posts only. */
        async threadFor(post, label, ctx) {
            if (post.visibility !== 'public') return null;
            const known = await store.discussion.get(post.id);
            if (known) return known.threadId;
            if (!discussion) return null;
            const out = await store.discussion.threadFor(post.id, refFor(post, label), { client: discussion, traceparent: ctx && ctx.traceparent, requestId: ctx && ctx.requestId });
            return out.threadId;
        },

        /** { thread, comments, next_cursor } read as an anonymous visitor (public data only). */
        async readThread(threadId, { after, ctx } = {}) {
            const qs = after ? `?after=${encodeURIComponent(after)}` : '';
            return await call('GET', `/api/v1/comments/threads/${encodeURIComponent(threadId)}${qs}`, { ctx });
        },

        /**
         * Edit or delete one's own comment, as the signed-in member (Community checks it is theirs: PATCH and DELETE
         * /api/v1/comments/:id with X-OV-Subject). 12-08 walk: a commenter had no way to fix or take back a comment.
         */
        async editComment(commentId, subject, { message } = {}, ctx) {
            if (!writeTokens) { const e = new Error('comments are not configured'); e.status = 503; throw e; }
            return await call('PATCH', `/api/v1/comments/${encodeURIComponent(commentId)}`, { tokens: writeTokens, subject, body: { message }, ctx });
        },
        async deleteComment(commentId, subject, ctx) {
            if (!writeTokens) { const e = new Error('comments are not configured'); e.status = 503; throw e; }
            return await call('DELETE', `/api/v1/comments/${encodeURIComponent(commentId)}`, { tokens: writeTokens, subject, ctx });
        },

        /** Comment as the signed-in member. */
        async comment(threadId, subject, { message, parentId } = {}, ctx) {
            if (!writeTokens) { const e = new Error('comments are not configured'); e.status = 503; throw e; }
            return await call('POST', `/api/v1/comments/threads/${encodeURIComponent(threadId)}/comments`, {
                tokens: writeTokens, subject, body: { message, ...(parentId ? { parent_id: parentId } : {}) }, ctx,
            });
        },

        /**
         * The section reactions of a post: the counts of every section of its thread, keyed by the
         * section id. A post that has no thread yet, or a Community that cannot be reached, has no
         * counts: the reader sees the sections without a reaction, never a fake one.
         */
        async sectionReactions(post, ctx) {
            if (!post || post.visibility !== 'public') return {};
            const known = await store.discussion.get(post.id);
            if (!known) return {};
            try {
                const data = await call('GET', `/api/v1/comments/threads/${encodeURIComponent(known.threadId)}/section-reactions`, { ctx });
                const out = {};
                for (const [id, c] of Object.entries((data && data.sections) || {})) {
                    out[id] = { up: Number(c.up) || 0, down: Number(c.down) || 0 };
                }
                return out;
            } catch (err) {
                console.warn(`[Blog] section reactions for ${post.id} unavailable: ${err.message}`);
                return {};
            }
        },

        /** A reader's reaction to one section of a post (👍 or 👎). */
        async reactToSection(post, threadId, subject, sectionId, value, ctx) {
            if (!writeTokens) { const e = new Error('comments are not configured'); e.status = 503; throw e; }
            const id = threadId || (await store.discussion.get(post.id) || {}).threadId;
            if (!id) { const e = new Error('this post has no comment thread'); e.status = 409; throw e; }
            return await call('POST', `/api/v1/comments/threads/${encodeURIComponent(id)}/section-reactions`, {
                tokens: writeTokens, subject, body: { section_id: sectionId, value }, ctx,
            });
        },

        /**
         * Best effort: hide a post's thread when the post is deleted or stops being public, show it
         * again when it is public again. Needs community.comment.moderate.
         */
        async setThreadVisibility(post, visibility, ctx) {
            const known = await store.discussion.get(post.id);
            if (!known || !modTokens) return false;
            try {
                await call('PUT', `/api/v1/comments/threads/${encodeURIComponent(known.threadId)}/visibility`, { tokens: modTokens, body: { visibility }, ctx });
                return true;
            } catch (err) {
                console.warn(`[Blog] could not set the comment thread of ${post.id} to ${visibility}: ${err.message}`);
                return false;
            }
        },
    };
}

module.exports = { createCommunity };
