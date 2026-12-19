import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createInspectorView } from '../dist/inspector-view.mjs';
import { createTimelineView } from '../dist/timeline-view.mjs';
import { createDemoProject, validateProject, timelineDuration } from '../dist/core/project.mjs';
import { createTrack } from './fixtures/timeline-dom.mjs';

function controls() {
  const elements = new Map();
  const query = key => {
    if (!elements.has(key)) elements.set(key, {
      value: '', style: { setProperty(name, value) { this[name] = value; } },
      classList: { toggle() {} }, clientWidth: 600, attributes: {},
      querySelectorAll: () => [],
      setAttribute(name, value) { this.attributes[name] = String(value); if (name === 'title') this.title = String(value); },
      removeAttribute(name) { delete this.attributes[name]; },
    });
    return elements.get(key);
  };
  elements.set('#captionTrack', createTrack());
  return { query, elements };
}

test('inspector owns trim draft identity while unrelated values and controls synchronize', () => {
  const { query } = controls(), inspector = createInspectorView(query, () => []), state = createDemoProject();
  inspector.render(state, 0, false, true);
  query('#trimStart').value = '1.5';query('#trimEnd').value = '';
  state.zoom = 1.5;state.volume = .4;
  inspector.render(state, 0, true, false);
  assert.equal(query('#trimStart').value, '1.5');assert.equal(query('#trimEnd').value, '');
  assert.equal(query('#mobileZoom').value, '1.5');assert.equal(query('#panelVolume').value, '0.4');
  assert.equal(query('#undoButton').disabled, false);assert.equal(query('#redoButton').disabled, true);
  const next = structuredClone(state);
  assert.equal(inspector.hasTrimTarget(state.clips[0]), true);
  inspector.retargetTrim(next.clips[0]);inspector.render(next, 0, true, false);
  assert.equal(query('#trimStart').value, '1.5');assert.equal(query('#trimEnd').value, '');
  next.clips[0].start = 2;inspector.render(next, 0, true, false);
  assert.equal(query('#trimStart').value, '2.0');assert.equal(query('#trimEnd').value, '12.0');
  inspector.render(structuredClone(next), 0, true, false);
  inspector.open('caption');
  assert.equal(query('#captionSettings').open, true);assert.equal(query('#frameSettings').open, false);
  assert.equal(query('#clipSettings').open, false);
});

test('inspector leaves an unchanged name context untouched and synchronizes a replacement input', () => {
  const {query,elements}=controls(), inspector=createInspectorView(query,()=>[]), state=createDemoProject();
  inspector.render(state,0,false,false);
  const input=query('#projectName');let value=input.value,writes=0;
  Object.defineProperty(input,'value',{get:()=>value,set:next=>{value=next;writes++;}});
  input.value='draft';inspector.render(state,0,true,false);inspector.render(state,0,true,false);
  assert.equal(input.value,'draft');assert.equal(writes,1);
  const replacement={value:''};elements.set('#projectName',replacement);
  inspector.render(state,0,true,false);assert.equal(replacement.value,state.name);
  replacement.value='new-context draft';inspector.render(structuredClone(state),0,true,false);
  assert.equal(replacement.value,state.name);
});

test('timeline collapse hands space to the preview and updates its toggle', () => {
  const { query } = controls(), view = createTimelineView(query);
  const toggle = query('#timelineToggle');
  assert.equal(view.isCollapsed(), false);
  assert.equal(toggle.attributes['aria-expanded'], undefined);

  view.setCollapsed(true);
  assert.equal(view.isCollapsed(), true);
  assert.equal(toggle.attributes['aria-expanded'], 'false');
  assert.equal(toggle.attributes['aria-label'], '타임라인 펼치기');
  assert.equal(toggle.title, '타임라인 펼치기');

  view.setCollapsed(false);
  assert.equal(view.isCollapsed(), false);
  assert.equal(toggle.attributes['aria-expanded'], 'true');
  assert.equal(toggle.attributes['aria-label'], '타임라인 접기');
});

test('timeline zoom cycles readable levels and follows the playhead', () => {
  const { query } = controls(), view = createTimelineView(query), state = createDemoProject();
  const button = query('#timelineZoom'), label = query('#timelineZoomLabel');
  const body = query('#timelineBody'), area = query('#tracksArea');
  assert.equal(view.getZoom(), 1);
  assert.deepEqual(view.zoomLevels(), [1, 2, 4, 8]);

  assert.equal(view.cycleZoom(), 2);
  assert.equal(label.textContent, '2×');
  assert.equal(button.attributes['aria-label'], '타임라인 확대, 현재 2배');
  assert.equal(body.style['--timeline-zoom'], '2');
  assert.equal(view.cycleZoom(), 4);
  assert.equal(view.cycleZoom(), 8);
  assert.equal(view.cycleZoom(), 1);
  assert.equal(view.setZoom(100), 8);
  assert.equal(view.setZoom(1), 1);

  view.setZoom(4);
  area.clientWidth = 1200;
  view.updateTime(state, 10, () => 12, false, true);
  assert.equal(query('#playhead').style.transform, 'translateX(1000px)');
  assert.ok(body.scrollLeft > 0, 'the playhead stays inside the visible lane');
  view.updateTime(state, 0, () => 12, false, true);
  assert.equal(body.scrollLeft, 0);
});

test('ruler labels land on round intervals without repeating', () => {
  const { query } = controls(), view = createTimelineView(query), state = createDemoProject();
  state.captions = [];
  state.clips = [{ start: 0, end: 4 }];
  view.render(state, 4, { selected: 0, thumbnail: '', hasAudio: false });
  const labels = () => [...query('#ruler').innerHTML.matchAll(/>([^<]+)<\/span>/g)].map(match => match[1]);
  const lefts = () => [...query('#ruler').innerHTML.matchAll(/left:([\d.]+)%/g)].map(match => match[1]);
  assert.deepEqual(labels(), ['00:00', '00:01', '00:02', '00:03', '00:04']);
  assert.deepEqual(lefts(), ['0', '25', '50', '75', '100']);
  assert.equal(query('#ruler').style['--ruler-tick'], '5%');

  state.clips = [{ start: 0, end: 12 }];
  state.speed = 2;
  view.render(state, 12, { selected: 0, thumbnail: '', hasAudio: false });
  assert.deepEqual(labels(), ['00:00', '00:01', '00:02', '00:03', '00:04', '00:05', '00:06']);

  // A wider (zoomed) lane reveals finer round intervals instead of stretching five labels.
  state.clips = [{ start: 0, end: 120 }];
  state.speed = 1;
  view.render(state, 120, { selected: 0, thumbnail: '', hasAudio: false });
  assert.equal(labels().length, 5);
  query('#tracksArea').clientWidth = 1200;
  view.render(state, 120, { selected: 0, thumbnail: '', hasAudio: false });
  assert.equal(labels().length, 13);
  assert.equal(labels()[1], '00:10');

  // Once zoom makes a second too coarse, the ruler reveals sub-second marks.
  state.clips = [{ start: 0, end: .8 }];
  state.speed = 1;
  query('#tracksArea').clientWidth = 600;
  view.render(state, .8, { selected: 0, thumbnail: '', hasAudio: false });
  assert.deepEqual(labels(), ['00:00', '00:00.2', '00:00.4', '00:00.6', '00:00.8']);
  assert.deepEqual(lefts(), ['0', '25', '50', '75', '100']);
  assert.equal(query('#ruler').style['--ruler-tick'], '5%');
  query('#tracksArea').clientWidth = 2400;
  view.render(state, .8, { selected: 0, thumbnail: '', hasAudio: false });
  assert.equal(labels().length, 9);
  assert.equal(labels()[1], '00:00.1');
  assert.equal(query('#ruler').style['--ruler-tick'], '1.25%');

  // A project that ends between marks keeps every label on a round time.
  state.clips = [{ start: 0, end: 12.5 }];
  query('#tracksArea').clientWidth = 600;
  view.render(state, 12.5, { selected: 0, thumbnail: '', hasAudio: false });
  assert.deepEqual(labels(), ['00:00', '00:02', '00:04', '00:06', '00:08', '00:10']);
  assert.deepEqual(lefts(), ['0', '16', '32', '48', '64', '80']);
  assert.equal(query('#ruler').style['--ruler-tick'], '4%');
});

test('timeline presentation retains occurrence nodes and edits only display state', () => {
  const { query } = controls(), view = createTimelineView(query), state = createDemoProject();
  state.clips = [{ start: 0, end: 4 }, { start: 0, end: 4 }];state.fileName = '<source>';
  state.captions = [{ start: 1, end: 2, text: '<caption>' }];state.speed = 2;
  const before = structuredClone(state);
  view.render(state, 8, { selected: 1, thumbnail: '', hasAudio: false });
  const nodes = [...query('#captionTrack').children];
  assert.equal(nodes.length, 2);assert.equal(nodes[1].dataset.captionTime, '5');
  assert.match(query('#videoTrack').innerHTML, /&lt;source&gt;/);
  assert.match(query('#videoTrack').innerHTML, /class="clip" data-clip="1"/);
  view.render(state, 8, { selected: 1, thumbnail: '', hasAudio: false });
  assert.equal(query('#captionTrack').children[1], nodes[1]);
  assert.deepEqual(state, before);
});

test('time updates keep their throttle and label cache local to each view', () => {
  const f = controls();let now = 100, reads = 0;
  const view = createTimelineView(f.query, () => now), state = createDemoProject();
  const duration = () => { reads++;return 12; };
  view.updateTime(state, 3, duration, true);
  assert.equal(f.query('#exportPercent').textContent, '25%');
  assert.equal(f.query('#exportProgressStatus').attributes['aria-valuenow'], '25');
  assert.equal(f.query('#playhead').style.transform, 'translateX(150px)');
  now = 150;view.updateTime(state, 4, duration, true, false);
  assert.equal(reads, 1);assert.equal(f.query('#seek').value, 3);
  assert.equal(f.query('#exportProgressStatus').attributes['aria-valuenow'], '25');
  now = 200;view.updateTime(state, 6, duration, true, false);
  assert.equal(reads, 2);assert.equal(f.query('#exportProgress').style.width, '50%');
  assert.equal(f.query('#exportProgressStatus').attributes['aria-valuenow'], '50');
  for (const [current, len, expected] of [[12, 12, '100'], [-1, 12, '0'], [24, 12, '100'], [0, 0, undefined], [0, 12, '0']]) {
    view.updateTime(state, current, () => len, true);
    assert.equal(f.query('#exportProgressStatus').attributes['aria-valuenow'], expected);
    assert.equal(f.query('#exportPercent').textContent, Math.round(current / len * 100) + '%', 'visual arithmetic is unchanged');
  }
  const other = controls(), second = createTimelineView(other.query, () => now);
  second.updateTime(state, 6, duration, false);
  assert.match(other.query('#timeDisplay').innerHTML, /00:06/);
  assert.equal(other.query('#exportProgressStatus').attributes['aria-valuenow'], undefined);
  const withoutStatus = createTimelineView(key => key === '#exportProgressStatus' ? null : other.query(key));
  assert.doesNotThrow(() => withoutStatus.updateTime(state, 6, duration, true));
});

test('ratio, fit and caption style selections synchronize visual and accessible state', () => {
  const { query } = controls();
  const choices = {ratio:['9:16', '4:5', '1:1', '16:9'], fit:['cover', 'contain'], style:['impact', 'highlight', 'minimal']};
  const groups = Object.fromEntries(Object.entries(choices).map(([key, values]) => [key,
    Array.from({ length: key === 'style' ? 1 : 2 }, () => values.map(value => {
      const button = { dataset: { [key]: value }, attributes: {}, active: false };
      button.classList = { toggle: (_, active) => { button.active = active; } };
      button.setAttribute = (name, value) => { button.attributes[name] = String(value); };
      return button;
    })).flat(),
  ]));
  const inspector = createInspectorView(query, selector => groups[selector.slice(6, -1)] || []);
  const state = createDemoProject();
  const html = fs.readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8');
  const styles = [...html.matchAll(/<button\b[^>]*data-style="([^"]+)"[^>]*>/g)];
  assert.deepEqual(styles.map(match => match[1]), choices.style);
  for (const [tag, style] of styles) assert.ok(tag.includes(`aria-pressed="${style === state.style}"`));
  for (const [ratio, fit, style] of [['9:16', 'cover', 'impact'], ['4:5', 'cover', 'highlight'], ['1:1', 'contain', 'minimal'], ['16:9', 'cover', 'impact']]) {
    Object.assign(state, { ratio, fit, style });
    inspector.render(state, 0, false, false);
    assert.equal(query('#ratioShortcut').attributes['aria-label'], `화면 비율 변경, 현재 ${ratio}`);
    for (const key of Object.keys(choices)) {
      assert.equal(groups[key].filter(button => button.active).length, key === 'style' ? 1 : 2);
      for (const button of groups[key]) {
        assert.equal(button.active, button.dataset[key] === state[key]);
        assert.equal(button.attributes['aria-pressed'], String(button.active));
      }
    }
  }
});


test('short outputs keep a visible origin and precise, bounded ruler intervals after speed changes', () => {
  const {query} = controls(), view = createTimelineView(query), ruler = query('#ruler');
  const marks = () => [...ruler.innerHTML.matchAll(/left:([\d.]+)%">([^<]+)<\/span>/g)]
    .map(match => [Number(match[1]), match[2]]);
  query('#tracksArea').clientWidth = 600;
  view.resize(0, 0.32, 4);
  assert.deepEqual(marks(), [[0,'00:00'], [25,'00:00.02'], [50,'00:00.04'], [75,'00:00.06'], [100,'00:00.08']]);
  assert.match(ruler.innerHTML, /class="ruler-end" style="left:100%"/);
  view.resize(0, 0.001, 4);
  assert.deepEqual(marks(), [[0,'00:00'], [40,'00:00.0001']]);
  assert.doesNotMatch(ruler.innerHTML, /ruler-end/);
  view.resize(0, 12.5, 1);
  assert.deepEqual(marks().at(-1), [80, '00:10']);
  assert.doesNotMatch(ruler.innerHTML, /ruler-end/);
  for (const width of [230,300,600,1800]) {
    query('#tracksArea').clientWidth = width;
    for (const len of [.001, .0016, .004, .01, .04, .08, .125, .16, .24, .81, 8.1]) {
      for (const speed of [.25, 1, 4]) {
        view.resize(0, len, speed);
        const rows = marks(), tick = parseFloat(ruler.style['--ruler-tick']);
        assert.ok(rows.length >= 2 && rows.length <= 13, [width, len, speed, rows.length].join(' '));
        assert.equal(rows[0][0], 0);
        assert.equal(new Set(rows.map(row => row[1])).size, rows.length);
        assert.ok(rows.every(([at]) => at >= 0 && at <= 100));
        assert.ok(tick > 0 && tick <= 100);
      }
    }
  }
});

test('long valid timelines keep ruler allocation bounded at all viewport widths and zoom levels', () => {
  for (const clipCount of [1, 1000]) {
    const state = createDemoProject();
    state.duration = 86400;
    state.clips = Array.from({length: clipCount}, () => ({start: 0, end: 86400}));
    state.speed = clipCount === 1000 ? .25 : 1;
    state.captions = [];
    validateProject(state);
    const before = structuredClone(state), len = timelineDuration(state);
    const {query} = controls(), view = createTimelineView(query);
    for (const width of [180, 600, 1200]) for (const zoom of view.zoomLevels()) {
      view.setZoom(zoom);
      // Model the resulting layout width; synthetic DOM does not perform CSS layout.
      query('#tracksArea').clientWidth = width * zoom;
      view.render(state, len, {selected: 0, thumbnail: '', hasAudio: false});
      const html = query('#ruler').innerHTML;
      const marks = [...html.matchAll(/left:([\d.]+)%">([^<]+)<\/span>/g)];
      const target = Math.max(4, Math.min(12, Math.round(width * zoom / 90)));
      assert.ok(marks.length >= 1 && marks.length <= target + 1);
      assert.ok(html.length < 2000, 'ruler markup must not scale with duration');
      assert.equal(new Set(marks.map(mark => mark[2])).size, marks.length);
      const positions = marks.map(mark => Number(mark[1]));
      assert.equal(positions[0], 0);
      assert.ok(positions.every((value, i) => value >= 0 && value <= 100 && (!i || value > positions[i - 1])));
      const tick = parseFloat(query('#ruler').style['--ruler-tick']);
      assert.ok(Number.isFinite(tick) && tick > 0 && tick <= 100);
      assert.deepEqual(state, before);
    }
  }
});
