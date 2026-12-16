'use strict';
// Buttons (and .button links, the 404 page's "The OpenVibe blog") are --on-accent-strong on --accent-strong, which
// openvibe-shared derives at 4.5:1 or better in every theme; white on --accent read 3.67:1 (axe color-contrast,
// found by the browser check, OpenVibe.Host scripts/browser-check.js).
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'blog.css'), 'utf8');
const rule = css.match(/button, \.button \{[^}]*\}/);
assert.ok(rule, 'the button rule');
assert.match(rule[0], /background: var\(--accent-strong, #1d4ed8\); color: var\(--on-accent-strong, #fff\);/);
assert.match(css, /\.ovdb \.ovdb-sec-tag \{ background: hsl\(var\(--ovdb-h\) 80% 42%\); color: #fff; \}/);
assert.match(css, /\.ovdb \.ovdb-hero-sum \{[^}]*background: var\(--bg-primary, #0d0f13\); color: var\(--text-primary, var\(--ovdb-ink\)\);[^}]*\}/);
assert.match(css, /\.ovdb \.ovdb-sec-panel a \{ overflow-wrap: anywhere; word-break: break-word; \}/);
assert.match(css, /@media \(pointer: coarse\) \{\s*\.blog-list a \{ position: relative; \}\s*\.blog-list a::after \{[^}]*top: -11px; bottom: -11px;[^}]*\}\s*\}/);
const editorCss = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'editor.css'), 'utf8');
assert.match(editorCss, /\.ed-tool\.st-new \{[^}]*background: var\(--accent-strong, var\(--accent, #3b82f6\)\); border-color: var\(--accent-strong, var\(--accent, #3b82f6\)\); color: var\(--on-accent-strong, #fff\);[^}]*\}/);
console.log('css contrast: buttons, section tags and the hero summary use 4.5:1 colour pairs');
