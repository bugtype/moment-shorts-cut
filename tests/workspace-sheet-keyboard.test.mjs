import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {createAppFixture} from './fixtures/app.mjs';
import {initLocale, setLocale, getLocale} from '../dist/i18n.mjs';

async function fixture(compact = true) {
  const f = await createAppFixture();
  const handlers = [], rail = f.element('#testCaptionRail');
  rail.dataset.panel = 'captions';
  const queryAll = f.doc.querySelectorAll;
  f.doc.querySelectorAll = selector => selector === '[data-panel]' ? [rail] : queryAll(selector);
  f.context.window.matchMedia = query => ({matches: compact && query.includes('max-width:700px')});
  // The shared fixture keeps only the final listener per event. Capture every
  // actual binding here so the earlier sheet listener cannot escape coverage.
  f.doc.addEventListener = (type, handler) => {if (type === 'keydown') handlers.push(handler);};
  vm.runInContext('bind();switchPanel("captions");history=[];future=[];', f.context);
  function press(extra = {}) {
    let prevented = 0;
    const event = {key: 'Escape', code: 'Escape', target: f.doc.activeElement,
      preventDefault() {prevented++; this.defaultPrevented = true;}, ...extra};
    for (const handler of handlers) handler(event);
    assert.equal(prevented, 0, 'sheet handling must not suppress native dialog/composition defaults');
  }
  return {...f, rail, press};
}

test('switching tools starts at the new heading while reopening the current tool keeps the scroll position', async () => {
  for (const compact of [true, false]) {
    const f = await fixture(compact), library = f.element('#libraryPanel');
    const before = f.evaluate('({state,current,history,future})');
    library.scrollTop = 347;
    vm.runInContext('switchPanel("captions")', f.context);
    assert.equal(library.scrollTop, 347);
    if (compact) f.press();
    vm.runInContext('switchPanel("settings")', f.context);
    assert.equal(library.hidden, false);
    assert.equal(library.scrollTop, 0);
    library.scrollTop = 722;
    f.rail.onclick();
    assert.equal(library.scrollTop, 0);
    assert.deepEqual(f.evaluate('({state,current,history,future})'), before);
  }
});

test('keyboard tool activation enters the compact sheet without stealing focus on desktop or pointer selection', async () => {
  for (const compact of [true, false]) for (const detail of [0, 1]) {
    const f = await fixture(compact);
    vm.runInContext('switchPanel("settings")', f.context);
    f.rail.focus();
    f.rail.onclick({detail});
    assert.equal(f.doc.activeElement, compact && !detail ? f.element('#panelClose') : f.rail);
    assert.equal(f.element('#libraryPanel').hidden, false);
  }
});

test('leaving a sheet for a covered editor control reveals the target and keeps its focus', async () => {
  const f = await fixture(), library = f.element('#libraryPanel');
  const before = f.evaluate('({state,current,history,future})');
  library.getBoundingClientRect = () => ({left:300, top:66, right:640, bottom:262});
  const focus = (selector, left, top) => {
    const target = f.element(selector);
    target.getBoundingClientRect = () => ({left, top, right:left+38, bottom:top+38});
    target.focus();
    for (const handler of f.elementEvents.get('.editor-area')?.get('focusin') || []) handler({target});
    assert.equal(f.doc.activeElement, target);
  };
  focus('#safeButton', 262, 212);
  assert.equal(library.hidden, false, 'visible controls alongside the sheet leave it open');
  focus('#timeDisplay', 390, 270);
  assert.equal(library.hidden, false, 'a different row also remains available');
  focus('#startButton', 290, 112);
  assert.equal(library.hidden, true, 'even a partial overlap must not conceal focus');
  assert.equal(f.rail.getAttribute('aria-expanded'), 'false');
  assert.deepEqual(f.evaluate('({state,current,history,future})'), before);
});

test('dialog Escape does not also dismiss its underlying compact workspace sheet', async () => {
  for (const locale of ['ko', 'en', 'zh-CN']) {
    const f = await fixture(); initLocale({languages: [locale], document: f.doc, storage: null});
    try {
      assert.equal(getLocale(), locale, "the scenario must execute in its requested locale");
      assert.equal(f.doc.documentElement.lang, locale);
      const before = f.evaluate('({state,current,history,future})');
      f.element('#importSrt').onclick({});
      f.element('#subtitleImportFile').focus();
      const focused = f.doc.activeElement;
      f.press();
      assert.equal(f.element('#modal').open, true, 'this fixture does not simulate native dialog cancel');
      assert.equal(f.element('#libraryPanel').hidden, false);
      assert.equal(f.rail.getAttribute('aria-expanded'), 'true');
      assert.equal(f.doc.activeElement, focused);
      assert.deepEqual(f.evaluate('({state,current,history,future})'), before);
      // Use the existing cancel action; only a subsequent Escape owns the sheet.
      f.element('#cancelSubtitleImport').onclick();
      assert.equal(f.element('#modal').open, false);
      assert.equal(f.element('#libraryPanel').hidden, false);
      assert.equal(f.doc.activeElement, f.element('#importSrt'));
      f.press();
      assert.equal(f.element('#libraryPanel').hidden, true);
      assert.equal(f.doc.activeElement, f.rail);
    } finally {setLocale('ko'); initLocale({languages: ['ko'], document: null, storage: null});}
  }
});

test('composition and already-consumed Escape keep the sheet, focus and draft input', async () => {
  for (const extra of [{isComposing: true}, {keyCode: 229}, {defaultPrevented: true}]) {
    const f = await fixture();
    const input = f.element('#trimStart'); input.value = '0.12345'; input.focus();
    const before = f.evaluate('({state,current,history,future})');
    f.press(extra);
    assert.equal(f.element('#libraryPanel').hidden, false);
    assert.equal(f.rail.getAttribute('aria-expanded'), 'true');
    assert.equal(f.doc.activeElement, input);
    assert.equal(input.value, '0.12345');
    assert.deepEqual(f.evaluate('({state,current,history,future})'), before);
    f.press();
    assert.equal(f.element('#libraryPanel').hidden, true, 'ordinary Escape still closes after composition ends');
  }
});

test('ordinary and repeated Escape preserve compact close and desktop dock behavior', async () => {
  for (const compact of [true, false]) {
    const f = await fixture(compact);
    const input = f.element('#trimStart'); input.focus();
    const before = f.evaluate('({state,current,history,future})');
    for (let i = 0; i < 2; i++) {
      f.press();
      assert.equal(f.element('#libraryPanel').hidden, compact);
      assert.equal(f.rail.getAttribute('aria-expanded'), String(!compact));
      assert.equal(f.doc.activeElement, compact ? f.rail : input);
      assert.deepEqual(f.evaluate('({state,current,history,future})'), before);
    }
  }
});
