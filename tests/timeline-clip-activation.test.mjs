import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { createAppFixture } from './fixtures/app.mjs';
import { installClipTrackDom } from './fixtures/timeline-clip-dom.mjs';

const CLIPS = [{ start: 8, end: 12 }, { start: 2, end: 5 }, { start: 8, end: 10 }];
const assertNodes = (track, nodes) => {
  assert.equal(track.children.length, nodes.length);
  nodes.forEach((node, index) => assert.equal(track.children[index] === node, true, `clip ${index} retains its node`));
};

async function setup(speed = 1) {
  const fixture = await createAppFixture();
  const { element, doc, context, evaluate, focusEvents } = fixture;
  const track = installClipTrackDom(element('#videoTrack'), doc, focusEvents);
  let storageWrites = 0;
  context.localStorage.setItem = () => { storageWrites++; };
  vm.runInContext(`state=initial(); state.clips=${JSON.stringify(CLIPS)}; state.speed=${speed};
    selected=0; current=1; timelineCache=null; history=[JSON.stringify(state)]; future=[JSON.stringify(state)];
    globalThis.activationSaves=0; scheduleSave=()=>activationSaves++; renderTimeline(); renderInspector();`, context);
  const unchangedState = () => evaluate('({state,history,future})');
  const activate = (index, event = {}, rect = { left: 100, width: 400 }) => {
    const target = track.children[index];
    target.rect = rect;
    track.onclick({ target, clientX: 0, ...event });
    return target;
  };
  const assertNoWrites = () => {
    assert.equal(storageWrites, 0);
    assert.equal(evaluate('activationSaves'), 0);
  };
  return { ...fixture, track, activate, unchangedState, assertNoWrites };
}

for (const speed of [.25, 1, 4]) {
  test(`non-pointing clip activation uses its edited occurrence start at speed ${speed}`, async () => {
    const f = await setup(speed), before = f.unchangedState();
    // Reordered source ranges and a repeated source range must not choose source time.
    for (const [index, start] of [[1, 4], [2, 7], [0, 0]]) {
      for (const left of [100, -150, -300]) {
        f.activate(index, { detail: 0 }, { left, width: 400 });
        assert.equal(f.evaluate('selected'), index);
        assert.equal(f.evaluate('current'), start, `clip ${index}, left ${left}`);
        assert.deepEqual(f.unchangedState(), before);
      }
    }
    // Programmatic click() shares the zero-detail path; geometry is irrelevant.
    f.activate(1, { detail: 0, clientX: 241 }, { left: 0, width: 0 });
    assert.equal(f.evaluate('current'), 4);
    f.assertNoWrites();
  });
}

test('pointer click counts and legacy coordinate-only calls keep their exact seek behavior', async () => {
  const f = await setup(2), before = f.unchangedState();
  for (const detail of [1, 2, undefined]) {
    const event = detail === undefined ? {} : { detail };
    for (const left of [100, -150, -300]) {
      f.activate(1, { ...event, clientX: left + 150 }, { left, width: 400 });
      assert.equal(f.evaluate('current'), 5.125);
      f.activate(2, { ...event, clientX: left - 5 }, { left, width: 400 });
      assert.equal(f.evaluate('current'), 7);
      f.activate(2, { ...event, clientX: left + 800 }, { left, width: 400 });
      assert.equal(f.evaluate('current'), 8.998);
    }
  }
  assert.deepEqual(f.unchangedState(), before);
  f.assertNoWrites();
});

test('selection-only changes keep clip buttons and focused activation target mounted', async () => {
  const f = await setup(), before = f.unchangedState();
  const nodes = [...f.track.children], writes = f.track.writes;
  const active = () => f.track.children.map(node => node.classList.contains('active'));
  assert.deepEqual(active(), [true, false, false]);
  nodes[1].focus();
  const focusCount = f.focusEvents.length;
  f.activate(1, { detail: 0 });
  assertNodes(f.track, nodes);
  assert.equal(nodes[1].isConnected, true);
  assert.equal(f.doc.activeElement, nodes[1]);
  assert.deepEqual(active(), [false, true, false]);
  f.activate(1, { detail: 0 });
  vm.runInContext('renderTimeline(); renderInspector(); renderTimeline();', f.context);
  assertNodes(f.track, nodes);
  assert.equal(f.doc.activeElement, nodes[1]);
  assert.equal(f.track.writes, writes);
  assert.equal(f.focusEvents.length, focusCount, 'rendering must not refocus or scroll the clip');
  assert.deepEqual(f.unchangedState(), before);
  f.assertNoWrites();
});

test('changing clips updates only the two pressed buttons and leaves unrelated tracks alone', async () => {
  const f = await setup(), before = f.unchangedState(), writes = [];
  f.track.children.forEach((button, index) => {
    const set = button.setAttribute;
    button.setAttribute = function(name, value) {
      writes.push([index, name, value]);
      set.call(this, name, value);
    };
  });
  vm.runInContext('globalThis.laneDraws=0; const renderLanes=timelineView.render; timelineView.render=(...args)=>{laneDraws++;renderLanes(...args)}', f.context);
  f.activate(2, {detail: 0});
  assertPressedSelection(f);
  assert.deepEqual(writes, [[0, 'aria-pressed', 'false'], [2, 'aria-pressed', 'true']]);
  writes.length = 0;
  f.activate(2, {detail: 1, clientX: 300});
  assert.equal(f.evaluate('current'), 8, 'clicking the same clip still seeks');
  assert.equal(f.evaluate('laneDraws'), 0);
  assertPressedSelection(f);
  vm.runInContext('renderTimeline()', f.context);
  assert.deepEqual(writes, [], 'an unchanged selection never rewrites pressed state');
  assert.deepEqual(f.unchangedState(), before);
  f.assertNoWrites();
});

test('selection refreshes do not steal outside focus or alter uncommitted trim drafts', async () => {
  const f = await setup(), before = f.unchangedState();
  const outside = f.element('#projectName');
  outside.focus();
  const focusCount = f.focusEvents.length;
  f.activate(1, { detail: 0 });
  assert.equal(f.doc.activeElement, outside);
  assert.equal(f.track.children[1].classList.contains('active'), true);
  f.element('#trimStart').value = '2.25';
  f.element('#trimEnd').value = '4.75';
  const nodes = [...f.track.children];
  f.activate(1, { detail: 1, clientX: 250 });
  vm.runInContext('renderTimeline(); renderInspector();', f.context);
  assert.equal(f.element('#trimStart').value, '2.25');
  assert.equal(f.element('#trimEnd').value, '4.75');
  assert.equal(f.doc.activeElement, outside);
  assert.equal(f.focusEvents.length, focusCount);
  assertNodes(f.track, nodes);
  assert.deepEqual(f.unchangedState(), before);
  f.assertNoWrites();
});

test('an unrelated presentation refresh leaves the selected clip node and focus intact', async () => {
  const f = await setup();
  f.activate(1, { detail: 0 });
  const node = f.track.children[1], writes = f.track.writes;
  node.focus();
  // A changed zoom affects the preview, not the clip lane's structure.
  vm.runInContext('state.zoom=1.5;', f.context);
  const before = f.unchangedState();
  vm.runInContext('renderInspector(); renderTimeline();', f.context);
  assert.equal(f.track.children[1], node);
  assert.equal(f.doc.activeElement, node);
  assert.equal(f.track.writes, writes);
  assert.deepEqual(f.unchangedState(), before);
  f.assertNoWrites();
});

test('zoomed selection keeps existing playhead-follow scrolling without calling focus', async () => {
  const f = await setup(), before = f.unchangedState();
  const body = f.element('#timelineBody'), area = f.element('#tracksArea');
  body.clientWidth = 700; body.scrollWidth = 2873; body.scrollLeft = 0; area.clientWidth = 2800;
  vm.runInContext('timelineView.setZoom(4); renderTimeline();', f.context);
  const target = f.track.children[2];
  target.focus();
  const focusCount = f.focusEvents.length;
  f.activate(2, { detail: 0 });
  assert.equal(f.evaluate('current'), 7);
  assert.equal(body.scrollLeft, 7 / 9 * 2800 - (700 - 73) + 24);
  assert.equal(f.track.children[2] === target, true);
  assert.equal(f.doc.activeElement, target);
  assert.equal(f.focusEvents.length, focusCount);
  assert.deepEqual(f.unchangedState(), before);
  f.assertNoWrites();
});

test('clip timing and source-name changes replace stale markup while thumbnail updates retain selection', async () => {
  const f = await setup();
  f.activate(1, { detail: 0 });
  const old = f.track.children[1], writes = f.track.writes;
  old.focus();
  vm.runInContext('state.clips[1].end=5.5; timelineCache=null; renderTimeline();', f.context);
  assert.equal(f.track.writes, writes + 1);
  assert.equal(old.isConnected, false);
  assert.equal(f.doc.activeElement, f.doc.body, 'structural removal retains its existing native behavior');
  assert.ok(f.track.innerHTML.includes(`flex:0 0 ${3.5 / 9.5 * 100}%;`));
  assert.equal(f.track.children[1].classList.contains('active'), true);
  const timed = [...f.track.children];
  vm.runInContext('state.fileName="<new & source>"; renderTimeline();', f.context);
  assert.equal(f.track.writes, writes + 2);
  assert.ok(timed.every(node => !node.isConnected));
  assert.match(f.track.innerHTML, /&lt;new &amp; source&gt;/);
  vm.runInContext('sources.thumbnail="data:image/png;base64,QQ=="; renderTimeline();', f.context);
  assert.equal(f.track.writes, writes + 2);
  assert.equal(f.track.style['--clip-thumbnail'], 'url("data:image/png;base64,QQ==")');
  assert.doesNotMatch(f.track.innerHTML, /data:image/);
  assert.deepEqual(f.track.children.map(node => node.classList.contains('active')), [false, true, false]);
  f.assertNoWrites();
});

test('only the demo can paint sample artwork over the neutral clip background', async () => {
  const f = await setup(), nodes = [...f.track.children];
  let demo;
  f.track.classList.toggle = (name, enabled) => { if (name === 'demo-track') demo = enabled; };
  const draw = (kind, image) => {
    f.context.nextSource = {kind, image};
    vm.runInContext('state.kind=nextSource.kind; sources.thumbnail=nextSource.image; renderTimeline()', f.context);
    assertNodes(f.track, nodes);
    return demo;
  };
  assert.equal(draw('demo', ''), true);
  assert.equal(draw('demo', 'data:image/jpeg;base64,QQ=='), false);
  assert.equal(draw('video', 'data:image/jpeg;base64,QQ=='), false);
  assert.equal(draw('video', ''), false);
  assert.equal(draw('demo', ''), true);
  f.assertNoWrites();
});

test('all clips share one track thumbnail without remounting a focused button on refresh or removal', async () => {
  const f = await setup();
  const html = f.track.innerHTML, nodes = [...f.track.children], writes = f.track.writes;
  const style = f.track.style, set = style.setProperty, changes = [];
  style.setProperty = function(name, value) {
    if (name === '--clip-thumbnail') changes.push(value);
    set.call(this, name, value);
  };
  nodes[1].focus();
  const original = 'data:image/jpeg;base64,' + 'QUFB'.repeat(8192);
  const replacement = 'data:image/jpeg;base64,QkJC';
  f.context.nextThumbnail = original;
  vm.runInContext('sources.thumbnail=nextThumbnail;renderTimeline()', f.context);
  f.activate(1, { detail: 0 });
  vm.runInContext('renderTimeline();renderTimeline()', f.context);
  assert.equal(f.track.innerHTML, html, 'clip markup stays independent of the image payload');
  assert.deepEqual(changes, [`url("${original}")`]);
  f.context.nextThumbnail = replacement;
  vm.runInContext('sources.thumbnail=nextThumbnail;renderTimeline()', f.context);
  assert.equal(style['--clip-thumbnail'], `url("${replacement}")`);
  vm.runInContext("sources.thumbnail='';renderTimeline()", f.context);
  assert.equal(style['--clip-thumbnail'], undefined);
  vm.runInContext('sources.thumbnail=nextThumbnail;renderTimeline()', f.context);
  assert.deepEqual(changes, [original, replacement, replacement].map(value => `url("${value}")`));
  assert.equal(f.track.innerHTML, html);
  assert.equal(f.track.writes, writes);
  assertNodes(f.track, nodes);
  assert.equal(f.doc.activeElement, nodes[1]);
  f.assertNoWrites();
});

test('clip markup includes localized labels and escaped names without hiding in-place edits', async () => {
  const f = await setup(), originalLocale = f.context.getLocale();
  try {
    vm.runInContext(`sources.thumbnail='data:image/jpeg;base64,QUFB';renderTimeline();`, f.context);
    for (const [name, code, expected] of [
      ['English', `setLocale('en',{persist:false})`, /Clip 2/],
      ['Chinese', `setLocale('zh-CN',{persist:false})`, /片段 2/],
      ['Korean', `setLocale('ko',{persist:false})`, /클립 2/],
      ['escaped name', `state.fileName='<button style="flex:3;"> & 한국어 👨‍👩‍👧‍👦'`, /&lt;button style=&quot;flex:3;&quot;&gt; &amp; 한국어/],
      ['in-place trim', 'state.clips[1].end=5.25;timelineCache=null', new RegExp(`flex:0 0 ${3.25 / 9.25 * 100}%;`)],
    ]) {
      const previous = [...f.track.children], writes = f.track.writes;
      vm.runInContext(code + ';renderTimeline()', f.context);
      assert.equal(f.track.writes, writes + 1, name);
      assert.ok(previous.every(node => !node.isConnected), name);
      assert.match(f.track.innerHTML, expected, name);
      const next = [...f.track.children];
      vm.runInContext('renderTimeline()', f.context);
      assertNodes(f.track, next);
      assert.equal(f.track.writes, writes + 1, name + ' repeated');
    }
    f.assertNoWrites();
  } finally { f.context.setLocale(originalLocale, { persist: false }); }
});

test('clip rendering preserves markup-owner repair and throwing or reentrant DOM setter ordering', async () => {
  const f = await setup();
  vm.runInContext(`sources.thumbnail='data:image/jpeg;base64,QUFB';renderTimeline();`, f.context);
  vm.runInContext(`updateTimelineMarkup($('#videoTrack'),'<span>Other owner</span>');`, f.context);
  assert.equal(f.track.children.length, 0);
  vm.runInContext('renderTimeline()', f.context);
  assert.equal(f.track.children.length, 3);
  const descriptor = Object.getOwnPropertyDescriptor(f.track, 'innerHTML');
  const failure = new Error('injected DOM setter failure');
  let fail = true;
  Object.defineProperty(f.track, 'innerHTML', { ...descriptor, set(value) {
    if (fail) throw failure;
    descriptor.set.call(this, value);
  } });
  vm.runInContext(`state.fileName='Retry name'`, f.context);
  assert.throws(() => vm.runInContext('renderTimeline()', f.context), error => error === failure);
  fail = false;
  vm.runInContext('renderTimeline()', f.context);
  assert.match(f.track.innerHTML, /Retry name/);
  let reentered = false;
  Object.defineProperty(f.track, 'innerHTML', { ...descriptor, set(value) {
    descriptor.set.call(this, value);
    if (!reentered) {
      reentered = true;
      vm.runInContext(`state.fileName='Nested name';renderTimeline()`, f.context);
    }
  } });
  vm.runInContext(`state.fileName='Outer name';renderTimeline()`, f.context);
  assert.equal(reentered, true);
  assert.match(f.track.innerHTML, /Nested name/);
  vm.runInContext('renderTimeline()', f.context);
  assert.match(f.track.innerHTML, /Nested name/);
  f.assertNoWrites();
});


// DOM semantics only; these checks do not simulate screen-reader announcements.
function assertPressedSelection(f) {
  const selected = f.evaluate('selected');
  assert.deepEqual(f.track.children.map(node => node.getAttribute('aria-pressed')),
    f.track.children.map((_, index) => String(index === selected)));
  assert.deepEqual(f.track.children.map(node => node.classList.contains('active')),
    f.track.children.map((_, index) => index === selected));
}

test('clip selection exposes pressed state after keyboard and pointer activation without remounting', async () => {
  const f = await setup(), originalLocale = f.context.getLocale();
  try {
    for (const locale of ['ko', 'en', 'zh-CN']) {
      f.context.setLocale(locale, {persist: false});
      vm.runInContext('renderTimeline()', f.context);
      const before = f.unchangedState(), nodes = [...f.track.children], writes = f.track.writes;
      assertPressedSelection(f);
      for (const [index, detail] of [[1, 0], [2, 1], [2, 0], [0, 0]]) {
        nodes[index].focus();
        const focusCount = f.focusEvents.length;
        f.activate(index, {detail, clientX: 250});
        assertPressedSelection(f);
        vm.runInContext('renderTimeline();renderTimeline()', f.context);
        assertPressedSelection(f);
        assertNodes(f.track, nodes);
        assert.equal(f.track.writes, writes);
        assert.equal(f.doc.activeElement, nodes[index]);
        assert.equal(f.focusEvents.length, focusCount);
        assert.deepEqual(f.unchangedState(), before);
      }
      f.assertNoWrites();
    }
  } finally { f.context.setLocale(originalLocale, {persist: false}); }
});

test('clip pressed state follows rebuilt controls after deletion, Undo and Redo', async () => {
  const f = await setup();
  f.activate(2, {detail: 0});
  const before = f.evaluate('state'), oldNodes = [...f.track.children];
  f.element('#deleteButton').onclick();
  assert.equal(f.evaluate('state.clips.length'), 2);
  assert.equal(f.evaluate('selected'), 1);
  assert.ok(oldNodes.every(node => !node.isConnected));
  assertPressedSelection(f);
  const after = f.evaluate('state');
  f.element('#undoButton').onclick();
  assert.deepEqual(f.evaluate('state'), before);
  assertPressedSelection(f);
  f.element('#redoButton').onclick();
  assert.deepEqual(f.evaluate('state'), after);
  assertPressedSelection(f);
});
