'use strict';
/**
 * Draft with AI (roadmap W13, proof flow 5 on Blog): a member who may write on a blog asks
 * OpenVibe.AI's blog.draft_post workflow for a draft from a topic (and optionally a brief, tone and
 * audience). The answer becomes a new post that is AI-authored (openvibe-publishing/authorship mode
 * 'ai', naming the workflow and run), a draft, and noindex until a person reviews it; the run's
 * citations are attached to its first revision. The member is the acting subject (their blog, their
 * post); the text is never attributed to them as its writer.
 *
 * Uses openvibe-publishing/ai with Blog's service token (audience openvibe.ai, ai.run.create and
 * ai.run.read in the blog namespace). Off unless OV_AI_INTERNAL_URL and OV_OAUTH_CLIENT_SECRET are set.
 */
const { serviceAuth } = require('openvibe-contracts');
const { createAiClient, AiRunError } = require('openvibe-publishing/ai');
const { ApiError } = require('../http/errors');
const { dailyDraftDispatch } = require('./draft-dispatch');

const clean = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);

function createAiDrafts({ config, store, posts, access, fetchImpl = globalThis.fetch }) {
    const tokenClient = config.aiUrl && config.oauth.clientSecret ? serviceAuth.createTokenClient({
        tokenUrl: `${config.networkInternalUrl}/oauth/token`, clientId: config.oauth.clientId, clientSecret: config.oauth.clientSecret,
        audience: 'openvibe.ai', scope: 'ai.run.create ai.run.read', fetchImpl,
    }) : null;
    const ai = createAiClient({ baseUrl: config.aiUrl, tokenClient, fetch: fetchImpl, timeoutMs: 2 * 60 * 60 * 1000 });

    /** The numbered sources, clipped to the workflow's schema (source_type is required, 2–64 chars). */
    function sourcesOf(list) {
        return (Array.isArray(list) ? list : []).slice(0, 50).map((s) => {
            const out = { source_type: clean(s && s.source_type, 64) || 'source' };
            for (const [k, n] of [['source_id', 256], ['url', 2048], ['title', 500], ['author', 200], ['published_at', 40], ['retrieved_at', 40], ['observed_at', 40]]) {
                if (s && s[k] != null && String(s[k]) !== '') out[k] = String(s[k]).slice(0, n);
            }
            if (s && s.content != null) out.content = String(s.content).slice(0, 20000);
            else if (s && s.snippet != null) out.snippet = String(s.snippet).slice(0, 4000);
            return out;
        });
    }

    /**
     * One AI run, no post written: Patch notes composes the post itself (title, list, sign-off). Returns the raw
     * answer and the workflow record for the authorship of the post it creates.
     */
    async function rawDraft(viewer, blog, input = {}, { traceparent, beforeDispatch, automaticKey } = {}) {
        if (!viewer || !viewer.subject) throw new ApiError(401, 'subject.required', 'Sign in to ask for an AI draft');
        if (!await access.canWrite(store, viewer, blog, 'create')) throw new ApiError(403, 'blog.forbidden', 'You cannot write on this blog');
        const topic = clean(input.topic, 300);
        if (!topic) throw new ApiError(422, 'ai_draft.topic_required', 'Say what the post should be about');
        const brief = String(input.brief == null ? '' : input.brief).trim().slice(0, 4000);
        const tone = clean(input.tone, 200);
        const audience = clean(input.audience, 300);
        const sources = sourcesOf(input.sources);
        let admitted = false;
        const dispatch = automaticKey ? dailyDraftDispatch({ store, blogId: blog.id, workKey: automaticKey, beforeDispatch, fetchImpl }) : async (url, options) => {
            if (options.method === 'POST' && !admitted) {
                if (beforeDispatch) await beforeDispatch();
                admitted = true;
            }
            return fetchImpl(url, options);
        };
        // Resting retries stay in AI's original run. Publishing keeps polling it.
        const writer = createAiClient({ baseUrl: config.aiUrl, tokenClient, fetch: dispatch, timeoutMs: 2 * 60 * 60 * 1000 });
        try {
            const r = await writer.run('blog.draft_post', { topic, ...(brief ? { brief } : {}), ...(tone ? { tone } : {}), ...(audience ? { audience } : {}), ...(sources.length ? { sources } : {}) }, {
                // OpenVibe's own writing, asked for by no one: the Blog's request, as a desk's digest is. Named as the owner's own
                // it ran on one person's free allowance, whose only source was out of balance, and failed every time (12-21, 12-22).
                target: { service: 'blog', type: 'blog', id: String(blog.id) }, traceparent,
            });
            return { runId: r.runId, output: r.output, workflow: r.workflow, synthetic: r.synthetic, citations: r.citations };
        } catch (err) {
            if (err instanceof AiRunError) throw new ApiError(err.status || 502, err.code, err.message);
            throw err;
        }
    }

    /** created(post): runs in the transaction that writes the post, so what it marks commits with the post or not at all. */
    async function draft(viewer, blog, input = {}, { traceparent, created } = {}) {
        if (!viewer || !viewer.subject) throw new ApiError(401, 'subject.required', 'Sign in to ask for an AI draft');
        if (!await access.canWrite(store, viewer, blog, 'create')) throw new ApiError(403, 'blog.forbidden', 'You cannot write on this blog');
        const topic = clean(input.topic, 300);
        if (!topic) throw new ApiError(422, 'ai_draft.topic_required', 'Say what the post should be about');
        const brief = String(input.brief == null ? '' : input.brief).trim().slice(0, 4000);
        const tone = clean(input.tone, 200);
        const audience = clean(input.audience, 300);
        // 12-13: a draft from what the blog was fed (server/domain/notes.js) carries it as numbered sources.
        const sources = sourcesOf(input.sources);
        let r;
        try {
            r = await ai.run('blog.draft_post', { topic, ...(brief ? { brief } : {}), ...(tone ? { tone } : {}), ...(audience ? { audience } : {}), ...(sources.length ? { sources } : {}) }, {
                onBehalfOf: { type: 'user', id: viewer.subject }, target: { service: 'blog', type: 'blog', id: String(blog.id) }, traceparent,
            });
        } catch (err) {
            if (err instanceof AiRunError) throw new ApiError(err.status || 502, err.code, err.message);
            throw err;
        }
        const out = r.output || {};
        const body = String(out.body_markdown || '').trim();
        if (!body) throw new ApiError(422, 'ai_draft.empty', `The AI run (${r.runId}) returned no text, so no draft was made`);
        const citations = (r.citations || []).filter((c) => c && (c.url || c.title)).map((c) => ({
            url: c.url || null, title: c.title || null, retrievedAt: c.retrieved_at || c.retrievedAt || null,
            quote: c.snippet ? { text: String(c.snippet).slice(0, 1000) } : null,
        }));
        // The member acts (their blog, their draft); the text is the AI's (authorship mode 'ai').
        const aiViewer = { kind: 'service', service: 'svc:ai', origin: 'ai', subject: viewer.subject };
        return await store.tx(async () => {
            const made = await posts.create(aiViewer, blog, {
                title: clean(out.title, 200) || topic,
                summary: clean(out.dek, 400) || null,
                body,
                tags: Array.isArray(out.tags) ? out.tags.map((t) => clean(t, 50)).filter(Boolean).slice(0, 5) : undefined,
                citations,
                authorship: { workflow: r.workflow, stubProvider: r.synthetic },
                message: `AI draft (blog.draft_post, run ${r.runId}) requested by ${viewer.subject}`,
                // The devblog look, as the asker chose it (a bot's journal: layout 'devblog', its art and hue, its name on
                // each part); posts.create checks them.
                ...Object.fromEntries(['layout', 'art', 'look', 'cover', 'site', 'sections'].filter((k) => input[k] !== undefined).map((k) => [k, input[k]])),
            }, { traceparent });
            if (created) await created(made.post);
            return made;
        });
    }

    /**
     * "Find a picture" in the editor: the shared image task's find mode. Blog calls the task, never Openverse
     * or Commons from a browser; the pictures are already in OpenVibe.Media, with their licence and author,
     * so a figure block names a Media id and a plain URL is only the preview.
     */
    async function findImages(viewer, blog, input = {}, { traceparent } = {}) {
        if (!viewer || !viewer.subject) throw new ApiError(401, 'subject.required', 'Sign in to find a picture');
        const query = clean(input.query || input.q, 200);
        if (!query) throw new ApiError(422, 'ai_image.query_required', 'Say what to look for');
        const count = Math.max(1, Math.min(12, Number(input.count) || 8));
        try {
            const r = await ai.run('image.picture', { mode: 'find', query, count, media_app: 'blog' }, {
                onBehalfOf: { type: 'user', id: viewer.subject }, target: { service: 'blog', type: 'blog', id: String(blog.id) }, traceparent,
            });
            const out = r.output || {};
            return {
                runId: r.runId, task: 'image.picture', query, note: out.note || null,
                items: (Array.isArray(out.media) ? out.media : []).map((m) => ({
                    mediaId: m.media_id || null, url: m.url || null, title: m.title || null, alt: m.alt || m.title || null,
                    caption: m.caption || null, credit: m.credit || null, author: m.author || null, license: m.license || null,
                    licenseUrl: m.license_url || null, sourceUrl: m.source_url || null, provider: m.provider || null,
                    width: m.width == null ? null : Number(m.width), height: m.height == null ? null : Number(m.height), ai: m.ai === true,
                })),
            };
        } catch (err) {
            if (err instanceof AiRunError) throw new ApiError(err.status || 502, err.code, err.message);
            throw err;
        }
    }

    /**
     * "Make an image" in the editor: the shared image task's make mode (`image.picture`) through OpenVibe.AI,
     * with the same target and on-behalf-of a draft uses. The answer's Media id is what a figure block names;
     * the caption credit says "Made with AI (<model>)". Nothing is stored here.
     */
    async function image(viewer, blog, input = {}, { traceparent } = {}) {
        if (!viewer || !viewer.subject) throw new ApiError(401, 'subject.required', 'Sign in to make an image');
        const prompt = clean(input.prompt, 1000);
        if (!prompt) throw new ApiError(422, 'ai_image.prompt_required', 'Say what the image should show');
        const alt = clean(input.alt, 300);
        try {
            const r = await ai.run('image.picture', { mode: 'make', prompt, ...(alt ? { alt } : {}), ...(input.dry_run ? { dry_run: true } : {}), media_app: 'blog' }, {
                onBehalfOf: { type: 'user', id: viewer.subject }, target: { service: 'blog', type: 'blog', id: String(blog.id) }, traceparent,
            });
            const out = r.output || {};
            const made = Array.isArray(out.media) && out.media[0] ? out.media[0] : {};
            const model = made.model || (out.estimate && out.estimate.model) || (r.provenance && r.provenance.model) || null;
            return {
                runId: r.runId, dryRun: out.dry_run === true, estimate: out.estimate || null,
                mediaId: made.media_id || null, url: made.url || null,
                alt: made.alt || alt || null, caption: made.caption || null,
                credit: made.credit || (model ? `Made with AI (${model})` : 'Made with AI'), model, synthetic: Boolean(r.synthetic),
            };
        } catch (err) {
            if (err instanceof AiRunError) throw new ApiError(err.status || 502, err.code, err.message);
            throw err;
        }
    }

    /**
     * Ask Vibe in the writing surface (openvibe-shared ov-write, 2027-01-02): the words a writer selected, shorter or
     * corrected, through the same blog.draft_post workflow a draft uses, on the writer's own allowance. Nothing is saved
     * here: the answer takes the selection's place in the editor, where the writer reads it, keeps it or undoes it.
     * The passage fits the workflow's brief (4000) with the instruction; the answer may not grow past three times it.
     */
    const quick = createAiClient({ baseUrl: config.aiUrl, tokenClient, fetch: fetchImpl, timeoutMs: 90 * 1000 });
    async function rewrite(viewer, blog, input = {}, { traceparent } = {}) {
        if (!viewer || !viewer.subject) throw new ApiError(401, 'subject.required', 'Sign in to ask Vibe');
        if (!await access.canWrite(store, viewer, blog, 'create')) throw new ApiError(403, 'blog.forbidden', 'You cannot write on this blog');
        const how = REWRITE[input.how] ? input.how : null;
        if (!how) throw new ApiError(422, 'ai_edit.how', 'Ask for shorter or correct');
        const text = String(input.text == null ? '' : input.text);
        const words = text.trim();
        if (!words) throw new ApiError(422, 'ai_edit.text_required', 'Select the words first');
        if (words.length > REWRITE_MAX) throw new ApiError(422, 'ai_edit.too_long', `Select at most ${REWRITE_MAX} characters`);
        let r;
        try {
            r = await quick.run('blog.draft_post', { topic: REWRITE[how].topic, brief: `${REWRITE[how].brief}\n\n${words}` }, {
                onBehalfOf: { type: 'user', id: viewer.subject }, target: { service: 'blog', type: 'blog', id: String(blog.id) }, traceparent,
            });
        } catch (err) {
            if (err instanceof AiRunError) throw new ApiError(err.status || 502, err.code, err.message);
            throw err;
        }
        const out = String((r.output && r.output.body_markdown) || '').trim();
        if (!out || out.length > words.length * 3 + 200) throw new ApiError(422, 'ai_edit.empty', 'Vibe did not answer with the words');
        // The selection's own edges stay: a passage chosen with its line break keeps it.
        return { text: /^\s*/.exec(text)[0] + out + /\s*$/.exec(text)[0], runId: r.runId };
    }

    // Publishing 1.6's client handles polling/provenance; add the choices task to this workflow's request.
    const devblogClient = createAiClient({ baseUrl: config.aiUrl, tokenClient, fetch: (url, options) => {
        if (options.method === 'POST' && options.body) {
            const body = JSON.parse(options.body);
            if (body.workflow === 'content.devblog') options = { ...options, body: JSON.stringify({ ...body, task: 'blog.devblog.write' }) };
        }
        return fetchImpl(url, options);
    } });
    async function devblog(viewer, blog, input, options = {}) {
        return devblogClient.run('content.devblog', input, { ...options, onBehalfOf: { type: 'user', id: viewer.subject }, target: { service: 'blog', type: 'blog', id: String(blog.id) } });
    }
    return { devblog, enabled: ai.enabled, imageEnabled: ai.enabled, draft, rawDraft, image, findImages, rewrite };
}

const REWRITE_MAX = 3000;
const KEEP = 'Keep its meaning, facts, names, links, Markdown and language, and the writer\'s voice. Answer in body_markdown with the passage alone: no title, no preface, no notes.';
const REWRITE = {
    shorter: { topic: 'Make this passage shorter', brief: `Rewrite the passage below shorter. ${KEEP}` },
    correct: { topic: 'Correct this passage', brief: `Correct the spelling, grammar and punctuation of the passage below and change nothing else. ${KEEP}` },
};

module.exports = { createAiDrafts };
