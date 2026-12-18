'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const css = fs.readFileSync(path.join(__dirname, '../public/css/blog.css'), 'utf8');
assert.match(css, /\.desk-cites a \{[^}]*min-width: 44px[^}]*min-height: 44px/s, 'citation links guarantee a 44px touch target');
assert.match(css, /\.desk-cites \{[^}]*inline-flex[^}]*gap:/s, 'citation links sit in a spaced flex row so hit areas cannot overlap');
console.log('citation-targets: ok');
