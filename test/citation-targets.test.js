'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const css = fs.readFileSync(path.join(__dirname, '../public/css/blog.css'), 'utf8');
assert.match(css, /\.desk-cites a \{[^}]*padding: 12px 10px[^}]*margin: -12px -10px/s, 'citation links carry a 44px touch target');
console.log('citation-targets: ok');
