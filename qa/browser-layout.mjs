import assert from 'node:assert/strict';
import { SUPPORTED_ASPECT_RATIOS } from '../dist/core/aspect-ratio.mjs';
import { SUPPORTED_LOCALES } from '../dist/i18n.mjs';

// Rotate the same page across the actual breakpoints to exercise remembered
// timeline choices, panel visibility and live resize handlers.
const sizes = [
  [320,568], [390,844], [480,270], [480,320], [568,320], [667,375],
  [844,390], [1280,450], [710,561], [1024,570], [1366,850],
];

// These callbacks run in the page. Report the failing selector and ratio.
async function checkPreview(ratios) {
  const rect = selector => document.querySelector(selector).getBoundingClientRect();
  function contains(parent, child) {
    const p = rect(parent), c = rect(child);
    if (!c.width || !c.height || c.left < p.left - 1 || c.top < p.top - 1 ||
        c.right > p.right + 1 || c.bottom > p.bottom + 1)
      throw new Error(child + ' outside ' + parent);
  }
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  if (document.documentElement.scrollWidth > innerWidth) throw new Error('Page overflows horizontally');
  for (const id of ['#helpButton', '#projectFilesButton', '#saveButton', '#uiLocale']) contains('.topbar', id);
  for (const id of ['#timeDisplay', '#speed', '#startButton', '#seek']) contains('.player-bar', id);
  for (const id of ['#moveLeft', '#moveRight', '#timelineToggle']) contains('.timeline-tools', id);
  if (rect('#seek').width < 32) throw new Error('Scrubber collapsed');
  for (const ratio of ratios) {
    const result = await window.moment.execute('project.update', {patch:{ratio}});
    if (!result.ok) throw new Error(result.error.message);
    const [w, h] = ratio.split(':').map(Number), preview = rect('#preview');
    contains('#stage', '#preview');
    contains('.stage-bottom', '#safeButton');
    contains('.stage-bottom', '#ratioShortcut');
    if (Math.abs(preview.width - preview.height * w / h) > 1)
      throw new Error('Distorted preview at ' + ratio);
    if (preview.bottom > rect('.stage-bottom').top + 1)
      throw new Error('Stage controls overlap the preview at ' + ratio);
    const badge = rect('#sampleBadge');
    if (badge.width && (badge.top < preview.bottom - 1 || badge.right > rect('#ratioShortcut').left))
      throw new Error('Sample label overlaps the preview or ratio at ' + ratio);
  }
}

function checkTracks() {
  const body = document.querySelector('#timelineBody');
  const rect = selector => document.querySelector(selector).getBoundingClientRect();
  if (body.clientHeight < 44) throw new Error('No room to edit tracks');
  body.scrollTop = body.scrollHeight;
  const audio = rect('#audioTrack');
  if (audio.bottom > rect('#timelineBody').bottom + 1 || audio.bottom > rect('#timeline').bottom + 1)
    throw new Error('Cannot reach the last track');
  for (const [i, selector] of ['#titleTrack', '#videoTrack', '#captionTrack', '#audioTrack'].entries()) {
    const label = rect('.track-labels > span:nth-child(' + (i + 2) + ')');
    if (Math.abs(label.top - rect(selector).top) > 1) throw new Error('Wrong label beside ' + selector);
  }
  if (Math.abs(rect('#playhead').bottom - audio.bottom) > 1) throw new Error('Playhead misses last track');
  body.scrollTop = 0;
}

async function checkTools(page, landscape, compact) {
  const tool = name => page.locator('[data-panel="' + name + '"]');
  const panel = page.locator('#libraryPanel');
  await tool('media').click();
  await panel.evaluate(node => { node.scrollTop = node.scrollHeight; });
  await tool('templates').click();
  assert.equal(await panel.evaluate(node => node.scrollTop), 0, 'Inherited media scroll position');
  if (landscape) {
    const drawer = await panel.boundingBox();
    const stage = await page.locator('#stage').boundingBox();
    assert.ok(stage.width && stage.x + stage.width <= drawer.x + 1, 'Tool covers preview');
    const card = await panel.locator('.template-preview-button').first().boundingBox();
    const header = await panel.locator('.panel-sheet-head').boundingBox();
    assert.ok(card.height > 0 && card.height <= drawer.height - header.height, 'Template too tall');
  }
  await tool('settings').press('Enter');
  if (!compact) return;
  assert.equal(await page.evaluate(() => document.activeElement.id), 'panelClose', 'Keyboard entry');
  await page.keyboard.press('Tab');
  assert.ok(await panel.evaluate(node => node.contains(document.activeElement)), 'Focus left sheet');
  await page.locator('#startButton').focus();
  assert.ok(await panel.isHidden(), 'Sheet covers editor focus');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'startButton', 'Lost focus');
}

export async function checkLayout(context, origin) {
  const page = await context.newPage();
  await page.goto(origin);
  await page.evaluate(() => window.moment.ready);
  for (const locale of SUPPORTED_LOCALES) {
    await page.selectOption('#uiLocale', locale);
    for (const [width, height] of sizes) {
      const landscape = width > height && height <= 560;
      try {
        await page.setViewportSize({width, height});
        await page.evaluate(checkPreview, [...SUPPORTED_ASPECT_RATIOS].reverse());
        const toggle = page.locator('#timelineToggle');
        assert.equal(await toggle.getAttribute('aria-expanded'), String(!landscape), 'Rotation');
        if (landscape) await toggle.click();
        await page.evaluate(checkTracks);
        if (landscape) await toggle.click();
        await checkTools(page, landscape, landscape || width <= 700);
      } catch (error) {
        throw new Error(locale + ' ' + width + '×' + height + ' · ' + error.message, {cause:error});
      }
    }
  }
  await page.close();
  return `Layout checks passed for ${sizes.length} sizes, ${SUPPORTED_LOCALES.length} locales and ${SUPPORTED_ASPECT_RATIOS.length} ratios.`;
}
