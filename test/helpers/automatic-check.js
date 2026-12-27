'use strict';
const evidence = (now = Date.now(), writer = 'test-model', sources = []) => ({ policy: 'publication-check-1', checked_at: new Date(now).toISOString(), writer_model: writer, reader_model: 'independent-reader', sources: sources.map((s) => ({ url: s.url, retrieved_at: new Date(now).toISOString(), sha256: 'a'.repeat(64) })) });
async function approve(t, id, revision) {
    return t.ctx.store.reviews.recordAiEditor({ entityId: id, revision, principal: 'svc:automatic-test', decision: 'approved', note: 'Test fixture for a completed independent check', automaticCheck: evidence(t.clock.now()) });
}
module.exports = { evidence, approve };
