'use strict';

// Shared's devblog.hero should absorb this; Blog's patch can go once it does.

const devblog = require('openvibe-shared/devblog');

function hero(post) {
    const html = devblog.hero(post);
    const match = /<a class="ovdb-hero-art"([^>]*)><svg class="ovdb-art-svg"([^>]*?) role="img" aria-label="([^"]*)"/.exec(html);
    if (!match) return html;
    return html.replace(match[0], `<a class="ovdb-hero-art"${match[1]} aria-label="${match[3]}"><svg class="ovdb-art-svg"${match[2]} aria-hidden="true" focusable="false"`);
}

module.exports = { hero };
