'use strict';

/**
 * What happens after a write has committed (never inside the transaction): wake the outbox relay so
 * events leave promptly. The Community comment thread follows the post in publication.afterChange,
 * after the commit, on every path that changes it (not only the routes that call this).
 */
function createEffects({ outbox }) {
    return {
        async after() {
            await outbox.kick();
        },
    };
}

module.exports = { createEffects };
