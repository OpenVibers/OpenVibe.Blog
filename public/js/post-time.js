/*
 * A post's time, the way people read it (12-18, the owner: "add nice timestamp"): the date the server wrote stays, the
 * hover shows the exact time in the reader's own time zone, and within a week a small chip says how long ago ("2 h ago",
 * "Yesterday", "3 days ago"), kept current while the page is open.
 */
(function () {
    'use strict';
    if (window.__ovPostTime) return;   // the page may name the script twice (top and footer bylines)
    window.__ovPostTime = true;
    const stamps = document.querySelectorAll('time.ov-ts[datetime]');
    if (!stamps.length) return;
    const DAY = 86400000;
    let full = null;
    try { full = new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeStyle: 'short' }); } catch { full = null; }
    function ago(t, now) {
        const s = Math.max(0, Math.round((now - t) / 1000));
        if (s < 60) return 'just now';
        if (s < 3600) return `${Math.floor(s / 60)} min ago`;
        if (s < DAY / 1000) return `${Math.floor(s / 3600)} h ago`;
        const days = Math.floor((now - t) / DAY);
        if (days < 2) return 'Yesterday';
        if (days < 7) return `${days} days ago`;
        return '';
    }
    function paint() {
        const now = Date.now();
        stamps.forEach((el) => {
            const t = Date.parse(el.getAttribute('datetime'));
            if (!Number.isFinite(t)) return;
            if (full && !el.dataset.local) { el.title = full.format(new Date(t)); el.dataset.local = '1'; }
            const words = el.classList.contains('ov-ts-quiet') ? '' : ago(t, now);
            let chip = el.nextElementSibling && el.nextElementSibling.classList.contains('ov-ts-ago') ? el.nextElementSibling : null;
            if (!words) { if (chip) chip.remove(); return; }
            if (!chip) { chip = document.createElement('span'); chip.className = 'ov-ts-ago'; el.after(chip); }
            chip.textContent = words;
        });
    }
    paint();
    setInterval(paint, 60000);
})();
