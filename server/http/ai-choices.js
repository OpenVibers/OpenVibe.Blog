'use strict';
/**
 * The models a person writes and draws with on Blog (12-13, plan §11b B4; the owner: "configure what models are used to
 * write or generate images … use their Exchange account"). Shared's model picker (openvibe-shared ov-ai-choice) asks its
 * own page's origin; these two routes pass that to OpenVibe.AI as the person:
 *
 *   GET /api/ai/choices?task=blog.draft_post|image.picture   AI's /api/v1/choices: Auto, the catalogue with each model's
 *                                                            cost and speed, the person's own keys and machines, their choice
 *   PUT /api/ai/choices/:task { model, source, machine? }     AI's /api/v1/me/choices/:task, signed in, from this origin only
 *
 * A choice is the person's for that task everywhere OpenVibe runs it (their drafts here, Exchange), paid as AI pays any run
 * for them: free supply first, their Vibes where they let Blog spend them, their own key at no fee.
 */
const express = require('express');

const TASKS = new Set(['blog.draft_post', 'image.picture']);

function createAiChoices({ config, fetchImpl = globalThis.fetch }) {
    const router = express.Router();
    const base = String(config.aiUrl || '').replace(/\/$/, '');
    const personToken = (req) => (req.viewer && req.viewer.kind === 'user' && req.viewer.via !== 'key' && req.viewer.token) || null;
    const sameOrigin = (req) => {
        const origin = req.get('origin');
        const site = req.get('sec-fetch-site');
        return (origin ? origin === config.baseUrl : true) && (!site || site === 'same-origin');
    };

    router.get('/choices', async (req, res) => {
        res.set('Cache-Control', 'private, no-store');
        const task = String(req.query.task || '');
        if (!TASKS.has(task)) return res.status(404).json({ detail: 'Blog chooses models for writing posts and for pictures only.' });
        if (!base) return res.status(503).json({ detail: 'Models are unavailable right now.' });
        const token = personToken(req);
        try {
            const r = await fetchImpl(`${base}/api/v1/choices?task=${encodeURIComponent(task)}`, {
                headers: { accept: 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, signal: AbortSignal.timeout(6000),
            });
            return res.status(r.ok ? 200 : 503).type('json').send(r.ok ? await r.text() : JSON.stringify({ detail: 'Models are unavailable right now.' }));
        } catch { return res.status(503).json({ detail: 'Models are unavailable right now.' }); }
    });

    router.put('/choices/:task', express.json({ limit: '8kb' }), async (req, res) => {
        res.set('Cache-Control', 'no-store');
        const task = String(req.params.task || '');
        if (!TASKS.has(task)) return res.status(404).json({ detail: 'Blog chooses models for writing posts and for pictures only.' });
        if (!sameOrigin(req)) return res.status(403).json({ detail: 'Choose a model on openvibe.blog itself.' });
        const token = personToken(req);
        if (!token) return res.status(401).json({ detail: 'Sign in to choose a model.' });
        if (!base) return res.status(503).json({ detail: 'Models are unavailable right now.' });
        const b = req.body && typeof req.body === 'object' ? req.body : {};
        const body = { model: b.model, source: b.source, ...(b.machine ? { machine: b.machine } : {}) };
        try {
            const r = await fetchImpl(`${base}/api/v1/me/choices/${encodeURIComponent(task)}`, {
                method: 'PUT', body: JSON.stringify(body), signal: AbortSignal.timeout(6000),
                // AI saves a site session's choice only from a first-party origin: Blog's own, which this route checked.
                headers: { 'content-type': 'application/json', accept: 'application/json', authorization: `Bearer ${token}`, origin: config.baseUrl, 'sec-fetch-site': 'same-origin' },
            });
            const text = await r.text();
            return res.status(r.status >= 500 ? 502 : r.status).type('json').send(text || '{}');
        } catch { return res.status(502).json({ detail: 'AI could not save that just now.' }); }
    });

    return router;
}

module.exports = { createAiChoices, TASKS };
