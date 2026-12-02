#!/usr/bin/env node
// ------------------------------------------------------------------------
// SmartStore 360 / MediStore 360 – Cloudflare build
//   Cloudflare → Settings → Build → Build command:  node cloudflare-build.mjs
//   Build variable APPS_SCRIPT_URL = THIS app's Apps Script web-app link (/exec).
//
// Writes _site/ with only the files the app needs, and:
//   • puts this app's own server address into index.html;
//   • clears MOVED_TO (only the OLD GitHub copy uses it), so it can never loop;
//   • gives the offline cache a new name on every build, so updates arrive;
//   • writes _headers: security headers for every file, and the page's
//     Content-Security-Policy (taken from index.html) for the page itself.
//     The policy is NOT put on sw.js: the service worker saves fonts, icons
//     and the PDF tool from their sites, which the page policy would block.
// Works whether the files sit in web/ or at the top of the repository.
// ------------------------------------------------------------------------
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(import.meta.url), '..');
const fail = (m) => { console.error('✖ ' + m); process.exit(1); };

const renamed = readdirSync(root).filter((n) => / \(\d+\)\./.test(n));
if (renamed.length) fail('These files have a browser-added number in their name and would NOT be used: ' + renamed.join(', ') +
  '. Delete the old file with the plain name, then rename each to its plain name (e.g. "index (2).html" → "index.html").');

const src = existsSync(join(root, 'web', 'index.html')) ? join(root, 'web') : root;
for (const f of ['index.html', 'sw.js', 'manifest.webmanifest'])
  if (!existsSync(join(src, f))) fail('Missing ' + f + ' (looked in ' + (src === root ? 'the top folder' : 'web/') + ').');

const OUT = join(root, '_site');
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT);
const files = readdirSync(src).filter((f) => f === 'index.html' || f === 'sw.js' || f === 'manifest.webmanifest' || /\.(png|ico|svg|webp|jpg)$/i.test(f));
files.forEach((f) => copyFileSync(join(src, f), join(OUT, f)));

// --- server address ------------------------------------------------------
let html = readFileSync(join(OUT, 'index.html'), 'utf8');
const url = (process.env.APPS_SCRIPT_URL || '').trim();
if (!url) fail('Set the build variable APPS_SCRIPT_URL to this app\'s Apps Script link (ends in /exec): Cloudflare → this Worker → Settings → Build → Variables.');
if (!/^https:\/\/script\.google\.com\/(a\/macros\/[\w.-]+|macros)\/s\/[\w-]+\/exec$/.test(url)) fail('APPS_SCRIPT_URL does not look like an Apps Script web-app link ending in /exec: ' + url);
if (!/const API_URL = '[^']*';/.test(html)) fail('index.html has no "const API_URL = \'...\';" line.');
html = html.replace(/const API_URL = '[^']*';/, `const API_URL = '${url}';`);
html = html.replace(/^const MOVED_TO = '[^']*';/m, "const MOVED_TO = '';");
if (/^const MOVED_TO = '[^']+';/m.test(html)) fail('Could not clear MOVED_TO in index.html.');
writeFileSync(join(OUT, 'index.html'), html);
console.log('✔ Server address set from APPS_SCRIPT_URL');

// --- syntax check of the page scripts and the service worker -------------
const tmp = join(root, '.cf-check.js');
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
try {
  for (const [i, code] of scripts.entries()) { writeFileSync(tmp, code); try { execFileSync(process.execPath, ['--check', tmp], { stdio: 'pipe' }); } catch (e) { fail('Syntax error in index.html script #' + (i + 1) + ':\n' + String(e.stderr || e.message)); } }
  execFileSync(process.execPath, ['--check', join(OUT, 'sw.js')], { stdio: 'pipe' });
} catch (e) { fail('Syntax error in sw.js:\n' + String(e.stderr || e.message)); }
finally { rmSync(tmp, { force: true }); }
console.log('✔ JavaScript syntax OK');

// --- new offline-cache name on every build -------------------------------
const hash = createHash('sha256');
files.sort().forEach((f) => hash.update(f).update(readFileSync(join(OUT, f))));
const id = hash.digest('hex').slice(0, 10);
let sw = readFileSync(join(OUT, 'sw.js'), 'utf8');
if (!/const VERSION = APP \+ '-v[\w.]+:'/.test(sw)) fail('sw.js: could not find the VERSION line.');
sw = sw.replace(/const VERSION = APP \+ '-v([\w.]+):'/, `const VERSION = APP + '-v$1-${id}:'`);
writeFileSync(join(OUT, 'sw.js'), sw);

// --- security headers ----------------------------------------------------
const csp = (/'http-equiv': 'Content-Security-Policy', content: "([^"]+)"/.exec(html) || [])[1];
if (!csp) fail('Could not read the Content-Security-Policy from index.html.');
const pageCsp = csp + "; frame-ancestors 'none'; upgrade-insecure-requests";
const common = [
  '  Strict-Transport-Security: max-age=63072000; includeSubDomains',
  '  X-Content-Type-Options: nosniff',
  '  X-Frame-Options: DENY',
  '  Referrer-Policy: no-referrer',
  '  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), hid=(), midi=(), magnetometer=(), gyroscope=(), accelerometer=(), browsing-topics=()',
  '  Cross-Origin-Opener-Policy: same-origin',
  '  Cross-Origin-Resource-Policy: same-origin',
  '  X-Robots-Tag: noindex, nofollow'
];
const headers = ['# Generated by cloudflare-build.mjs. Do not edit.', '/*', ...common, '',
  '/', '  Content-Security-Policy: ' + pageCsp, '', '/index.html', '  Content-Security-Policy: ' + pageCsp, ''].join('\n');
if (headers.split('\n').some((l) => l.length > 2000)) fail('A _headers line is longer than Cloudflare allows.');
writeFileSync(join(OUT, '_headers'), headers);

console.log('✔ Built _site/  build ' + id + '  ·  ' + files.length + ' files  ·  security headers written');
