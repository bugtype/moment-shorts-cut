// Optional, isolated browser QA. Importing this module never opens a port or browser.
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { isMain } from '../scripts/is-main.mjs';
import { createPreviewServer } from '../scripts/serve.mjs';
import { checkLayout } from './browser-layout.mjs';
import { checkTabs, checkQuota } from './browser-storage.mjs';
import { checkTimeline } from './browser-timeline.mjs';
import { checkInput } from './browser-input.mjs';

function preventPlayback() {
  const blocked = () => { throw new Error('Media is disabled in browser QA'); };
  HTMLMediaElement.prototype.play = blocked;
  HTMLCanvasElement.prototype.captureStream = blocked;
  window.AudioContext = window.webkitAudioContext = class { constructor() { blocked(); } };
  if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = blocked;
}

async function runIsolated(browser, origin, check) {
  const context = await browser.newContext({locale:'ko-KR', serviceWorkers:'block', acceptDownloads:false});
  try {
    context.setDefaultTimeout(8000);
    await context.addInitScript(preventPlayback);
    await context.route('**/*', route => new URL(route.request().url()).origin === origin
      ? route.continue() : route.abort());
    const errors = [];
    context.on('page', page => page.on('pageerror', error => errors.push(error.message)));
    const summary = await check(context, origin);
    if (errors.length) throw new Error(errors.join('\n'));
    console.log(summary);
  } finally {
    await context.close();
  }
}

async function run() {
  if (process.argv.length !== 3 || process.argv[2] !== '--chrome')
    throw new Error('Usage: node qa/browser.mjs --chrome');
  const require = createRequire(import.meta.url);
  try { require.resolve('playwright-core'); }
  catch { throw new Error('The optional browser check needs playwright-core. See docs/BROWSER_QA.md.'); }
  const { chromium } = require('playwright-core');
  const server = createPreviewServer();
  let browser;
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    browser = await chromium.launch({
      channel:'chrome', headless:true, args:['--mute-audio', '--disable-background-networking'],
    });
    console.log('Chrome', browser.version());
    for (const check of [checkLayout, checkTimeline, checkInput, checkTabs, checkQuota])
      await runIsolated(browser, origin, check);
  } finally {
    try { await browser?.close(); }
    finally {
      if (server.listening) await new Promise(resolve => server.close(resolve));
    }
  }
}

if (isMain(import.meta)) {
  run().catch(error => { console.error(error.message); process.exitCode = 1; });
}
