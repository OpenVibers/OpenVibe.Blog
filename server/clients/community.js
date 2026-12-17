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
 * Calls go through openvibe-sdk/community (12-17, plan 10r step 2: every site's comment threads
 * through the one shared client), with Blog's service token (audience openvibe.community):
 *   community.comment.write     resolve a thread; comment, edit, delete and react as the signed-in
 *                               member (X-OV-Subject)
 *   community.comment.moderate  (optional) hide the thread of a post that was deleted or made non-public
 * A visitor's address rides along (forwardedFor, from the request ctx) so Community's per-address
 * limits count people, not Blog's server address.
 */
const { serviceAuth } = require('openvibe-contracts');
const { createClient } = require('openvibe-sdk/core');
const { createCommunityClient } = require('openvibe-sdk/community');
const { createDiscussionClient } = require('openvibe-publishing/discussion');

const ADDRESS_RE = /^[0-9A-Fa-f:.]{2,45}$/;   // only an address goes in X-Forwarded-For (the SDK refuses anything else)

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

    // The SDK's Community client: anonymous (public reads), as Blog for its members (write), as a moderator.
    const sdk = (tokens) => createCommunityClient(createClient({
        baseUrls: { community: base }, autoDiscover: false, retries: 0, timeoutMs: 4000, fetch: fetchImpl,
        getToken: tokens ? async () => String((await tokens.authHeaders()).Authorization || '').replace(/^Bearer\s+/i, '') || null : async () => null,
        ...(tokens && tokens.invalidate ? { invalidateToken: () => tokens.invalidate() } : {}),
    }));
    const anon = enabled ? sdk(null) : null;
    const writer = writeTokens ? sdk(writeTokens) : null;
    const moderator = modTokens ? sdk(modTokens) : null;
    /** Acting as the member, with the visitor's address forwarded where the caller has it. */
    const acting = (subject, ctx) => {
        const o = {};
        if (subject) o.actingSubject = subject;
        const ip = ctx && ctx.forwardedFor;
        if (ip && ADDRESS_RE.test(String(ip).trim())) o.forwardedFor = String(ip).trim();
        return o;
    };
    /** An SDK failure as Blog's callers read it: status, code and Community's own words (unreachable is 503). */
    async function call(fn) {
        try { return await fn(); }
        catch (e) {
            const err = new Error((e && (e.detail || e.message)) || 'Community did not answer');
            err.status = Number(e && e.status) || 503;
            const code = (e && e.problem && e.problem.code) || (e && e.code);
            err.code = code && !/^(http\.\d+|sdk\.|network)/.test(String(code)) ? code : undefined;
            throw err;
        }
    }
    const notConfigured = () => { const e = new Error('comments are not configured'); e.status = 503; return e; };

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
            if (!anon) throw notConfigured();
            return await call(() => anon.comments.get(threadId, after ? { after } : {}, acting(null, ctx)));
        },

        /**
         * Edit or delete one's own comment, as the signed-in member (Community checks it is theirs).
         * 12-08 walk: a commenter had no way to fix or take back a comment.
         */
        async editComment(commentId, subject, { message } = {}, ctx) {
            if (!writer) throw notConfigured();
            return await call(() => writer.comments.edit(commentId, { message }, acting(subject, ctx)));
        },
        async deleteComment(commentId, subject, ctx) {
            if (!writer) throw notConfigured();
            return await call(() => writer.comments.delete(commentId, acting(subject, ctx)));
        },

        /** Comment as the signed-in member. */
        async comment(threadId, subject, { message, parentId } = {}, ctx) {
            if (!writer) throw notConfigured();
            return await call(() => writer.comments.create(threadId, { message, ...(parentId ? { parent_id: parentId } : {}) }, acting(subject, ctx)));
        },

        /**
         * The section reactions of a post: the counts of every section of its thread, keyed by the
         * section id. A post that has no thread yet, or a Community that cannot be reached, has no
         * counts: the reader sees the sections without a reaction, never a fake one.
         */
        async sectionReactions(post, ctx) {
            if (!post || post.visibility !== 'public') return {};
            const known = await store.discussion.get(post.id);
            if (!known || !anon) return {};
            try {
                const data = await call(() => anon.comments.sections(known.threadId, acting(null, ctx)));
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
            if (!writer) throw notConfigured();
            const id = threadId || (await store.discussion.get(post.id) || {}).threadId;
            if (!id) { const e = new Error('this post has no comment thread'); e.status = 409; throw e; }
            return await call(() => writer.comments.reactToSection(id, { section_id: sectionId, value }, acting(subject, ctx)));
        },

        /**
         * Best effort: hide a post's thread when the post is deleted or stops being public, show it
         * again when it is public again. Needs community.comment.moderate.
         */
        async setThreadVisibility(post, visibility, ctx) {
            const known = await store.discussion.get(post.id);
            if (!known || !moderator) return false;
            try {
                await call(() => moderator.comments.visibility(known.threadId, visibility));
                return true;
            } catch (err) {
                console.warn(`[Blog] could not set the comment thread of ${post.id} to ${visibility}: ${err.message}`);
                return false;
            }
        },
    };
}

module.exports = { createCommunity };
