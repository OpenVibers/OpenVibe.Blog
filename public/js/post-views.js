/*
 * A post's own page is opened (12-25, views on everything): the article's data-ov-open="blog:post:<id>" goes to
 * OpenVibeViews.open (openvibe-shared/ov-views.js, loaded just before this file), which counts the open and the time
 * read. The server writes data-ov-open only on a published public post of an active blog, so nothing else is ever sent.
 *
 * OpenVibeViews.open has no stop: it counts the post's visible time until pagehide. A boosted swap keeps the page, so
 * the post swapped away would go on sending its 5 s and 60 s reading events while the reader reads the next one
 * (review of #698). Once this page has opened a post, every move from it is a full page load: the boost controller is
 * stopped (its links and Back then load the page), pagehide ends this post's time, and the next post's page opens its
 * own. A swap that happens all the same (boost started after this file and could not be stopped) reloads the page it
 * brought, for the same reason, and opens nothing in this page.
 */
(function () {
    'use strict';
    if (window.__ovPostViews) return;
    window.__ovPostViews = true;
    const opened = new WeakSet();
    let live = false;   // this page opened a post: its reading time runs until pagehide
    function refOf(el) {
        const m = /^([a-z][a-z0-9-]{1,39}):([a-z][a-z0-9_]{1,39}):(.{1,200})$/.exec(el.getAttribute('data-ov-open') || '');
        if (!m) return null;
        const ref = { service: m[1], kind: m[2], id: m[3] };
        const creator = el.getAttribute('data-ov-view-creator');
        if (creator) ref.creator = creator;
        return ref;
    }
    /** Every later move from this page is a normal load (openvibe-shared/boost.js: a stopped controller assigns the URL). */
    function fullLoads() {
        const boost = window.OVBoost && window.OVBoost.controller;
        if (!boost || typeof boost.stop !== 'function') return;
        try { boost.stop(); } catch { /* a page that cannot stop boost still reloads on a swap below */ }
    }
    function openPage() {
        const views = window.OpenVibeViews;
        if (!views || typeof views.open !== 'function') return;   // the views client did not load: nothing is counted
        document.querySelectorAll('article[data-ov-open]').forEach((el) => {
            if (opened.has(el)) return;
            const ref = refOf(el);
            if (!ref) return;
            opened.add(el);
            try { views.open(ref); live = true; } catch { /* counting never breaks the page */ }
        });
        if (live) fullLoads();
    }
    openPage();
    // boost.js deferred after this file starts before DOMContentLoaded (this file runs while the page is "interactive"): stop it then.
    if (document.readyState !== 'complete') {
        document.addEventListener('DOMContentLoaded', () => { if (live) fullLoads(); }, { once: true });
    }
    document.addEventListener('ov:boost:load', () => {
        if (!live) { openPage(); return; }
        try { window.location.reload(); } catch { /* */ }
    });
})();
