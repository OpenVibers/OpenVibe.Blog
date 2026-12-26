/*
 * A post's own page is opened (12-25, views on everything): the article's data-ov-open="blog:post:<id>" goes to
 * OpenVibeViews.open (openvibe-shared/ov-views.js, loaded just before this file), which counts the open and the time
 * read. Once per article: a boosted swap to another post opens that one, the same article never twice. The server
 * writes data-ov-open only on a published public post, so nothing else is ever sent.
 */
(function () {
    'use strict';
    if (window.__ovPostViews) return;
    window.__ovPostViews = true;
    const opened = new WeakSet();
    function refOf(el) {
        const m = /^([a-z][a-z0-9-]{1,39}):([a-z][a-z0-9_]{1,39}):(.{1,200})$/.exec(el.getAttribute('data-ov-open') || '');
        if (!m) return null;
        const ref = { service: m[1], kind: m[2], id: m[3] };
        const creator = el.getAttribute('data-ov-view-creator');
        if (creator) ref.creator = creator;
        return ref;
    }
    function openPage() {
        const views = window.OpenVibeViews;
        if (!views || typeof views.open !== 'function') return;   // the views client did not load: nothing is counted
        document.querySelectorAll('article[data-ov-open]').forEach((el) => {
            if (opened.has(el)) return;
            const ref = refOf(el);
            if (!ref) return;
            opened.add(el);
            try { views.open(ref); } catch { /* counting never breaks the page */ }
        });
    }
    openPage();
    document.addEventListener('ov:boost:load', openPage);
})();
