import test from 'node:test';
import assert from 'node:assert/strict';
import { createDemoProject } from '../dist/core/project.mjs';
import { captionsPanelMarkup, mediaPanelMarkup, audioPanelMarkup, settingsPanelMarkup } from '../dist/panel-markup.mjs';
import { icon, esc, fmt } from '../dist/ui-format.mjs';

function frozenProject() {
  const state = createDemoProject();
  state.captions = [
    { start: 1.25, end: 3.5, text: ' <tag>\n& "한글👨‍👩‍👧" ', keywords: '"&', speaker: 0 },
    { start: 0, end: 2, text: 'é', basis: 'timeline', timing: 'estimated' },
  ];
  state.speakerLabels = ['<화자>'];
  state.fileName = '<video>&.mp4';
  state.audioName = '<voice>&.wav';
  function freeze(value) {
    if (value && typeof value === 'object') {
      Object.values(value).forEach(freeze);
      Object.freeze(value);
    }
    return value;
  }
  return freeze(state);
}

test('caption markup preserves text whitespace, escaping, indices and accessible controls', () => {
  const state = frozenProject();
  const html = captionsPanelMarkup(state, { toolsOpen: true, transcribing: false, hasAudio: false, transcriptionStatus: '<status>' });
  assert.equal(html.match(/<textarea data-caption-text="0" aria-label="자막 1 내용"[^>]*>([\s\S]*?)<\/textarea>/)[1], '\n'+esc(state.captions[0].text));
  for (const value of ['', '\n', '\n\n한글', '\r\n한글', '\r한글', '중간\nLF', '\0', '&#10;</textarea><script>"&', '\n'+'한'.repeat(1999)]) {
    const rendered = captionsPanelMarkup({...state, captions:[{start:0,end:1,text:value}]}, {});
    const body = rendered.match(/<textarea data-caption-text="0"[^>]*>([\s\S]*?)<\/textarea>/)[1];
    // The HTML parser consumes this one LF; authored bytes still use the same escaping.
    assert.equal(body, '\n'+esc(value));
  }
  assert.match(html, /value="1.25" data-caption-start="0"/);
  assert.match(html, /data-caption-end="1" aria-label="자막 2 끝 초"/);
  assert.match(html, /value="0" selected>&lt;화자&gt;/);
  assert.match(html, /value="audio" disabled/);
  assert.match(html, /id="captionTools" open/);
  assert.match(html, /class="estimated-timing"/);
  assert.match(html, /id="downloadCaptions"><span[^>]*>저장<\/span>/);
  assert.match(html, /value="txt"[^>]*>TXT 대본/);
  assert.match(html, /role="status" aria-live="polite" hidden>&lt;status&gt;/);
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
  assert.equal(new Set(ids).size, ids.length);
});

test('caption disclosure reflects empty, working and idle state without retaining old input', () => {
  const state = frozenProject();
  const render = (captions, transcribing) => captionsPanelMarkup({ ...state, captions }, {
    toolsOpen: false, transcribing, hasAudio: true, transcriptionStatus: '인식 중',
  });
  assert.match(render([], false), /id="captionCreate" open/);
  assert.match(render(state.captions, true), /id="captionCreate" open/);
  assert.match(render(state.captions, true), /인식 중 · 취소/);
  assert.match(render(state.captions, false), /id="captionCreate" >/);
  assert.match(render(state.captions, false), /value="audio" (?!disabled)[^>]*>/);
  assert.doesNotMatch(render([], false), /data-caption-text=/);
});

test('media, audio and settings markup retain current values and do not mutate frozen input', () => {
  const state = frozenProject();
  assert.match(mediaPanelMarkup(state, ''), /src="\.\/sample.svg"/);
  assert.match(mediaPanelMarkup(state, ''), /&lt;video&gt;&amp;\.mp4/);
  assert.match(mediaPanelMarkup({ ...state, kind: 'video' }, 'blob:fixture'), /src="blob:fixture" alt="업로드한 영상 썸네일"/);
  assert.doesNotMatch(mediaPanelMarkup({ ...state, kind: 'video' }, ''), /<img|sample\.svg/);
  assert.doesNotMatch(audioPanelMarkup(state, false, 20), /id="audioOffset"/);
  const audio = audioPanelMarkup({ ...state, speed: 2, audioOffset: 3, audioVolume: 0.41 }, true, 20);
  assert.match(audio, /&lt;voice&gt;&amp;\.wav/);
  assert.match(audio, /max="10" step="0.1" value="1.5"/);
  assert.match(audio, /id="audioVolumeOutput">41%/);
  const settings = settingsPanelMarkup({ ...state, ratio: '1:1', fit: 'contain', zoom: 1.5 }, { start: 2.25, end: 7.75 });
  assert.match(settings, /class="ratio-option active" data-ratio="1:1"/);
  assert.match(settings, /data-fit="contain" class="active"/);
  assert.match(settings, /id="mobileZoom"[^>]*value="1.5"/);
  assert.match(settings, /id="panelTrimStart"[^>]*value="2.25"/);
  assert.match(settings, /id="panelTrimEnd"[^>]*value="7.75"/);
});

test('shared display helpers preserve escaping, clock formatting and decorative icon fallback', () => {
  assert.equal(esc('&<>"\''), '&amp;&lt;&gt;&quot;&#39;');
  assert.equal(esc(null), 'null');
  assert.equal(fmt(61.9), '01:01');
  assert.equal(fmt(-5), '00:00');
  assert.equal(fmt('invalid'), '00:00');
  assert.equal(icon('unknown'), icon('plus'));
  assert.match(icon('trash'), /aria-hidden="true"/);
});

test('media workspace leads with the current asset, groups import controls and keeps format guidance', () => {
  const html = mediaPanelMarkup(frozenProject(), '');
  assert.match(html, /<section class="asset-workspace" aria-labelledby="mediaPanelHeading">/);
  assert.ok(html.indexOf('id="assetSelect"') < html.indexOf('id="dropzone"'));
  assert.match(html, /aria-label="프로젝트 영상"/);
  assert.match(html, /aria-label="영상 불러오기"/);
  assert.match(html, /id="chooseVideo" aria-describedby="videoFormats"/);
  assert.match(html, /id="videoFormats"><span[^>]*>MP4, MOV, WebM · 최대 500 MiB<\/span>/);
  assert.match(html, /브라우저에서 재생 가능한 코덱 지원/);
  assert.doesNotMatch(html, /panel-intro|workflow-step|workflow-note|asset-count/);
  const button = html.match(/<button class="asset-card[\s\S]*?<\/button>/)[0];
  assert.doesNotMatch(button, /<div/);
  assert.equal((button.match(/<span\b/g) || []).length, (button.match(/<\/span>/g) || []).length);
});

test('audio workspace groups connected controls before replacement actions without hiding the recording warning', () => {
  for (const hasAudio of [false, true]) {
    const html = audioPanelMarkup(frozenProject(), hasAudio, 12);
    assert.match(html, /aria-labelledby="audioPanelHeading"/);
    assert.match(html, /class="asset-actions"/);
    assert.match(html, /id="recordButton" aria-describedby="recordingNotice"/);
    assert.match(html, /id="recordingNotice"><span[^>]*>녹음에는 마이크 권한이 필요합니다/);
    assert.match(html, /원본 음성과 함께 내보내기에 포함됩니다/);
    assert.doesNotMatch(html, /panel-intro|workflow-note/);
    if (hasAudio) {
      assert.ok(html.indexOf('id="audioVolume"') < html.indexOf('id="chooseAudio"'));
      assert.match(html, /오디오 교체/);
      assert.match(html, /id="downloadOriginalAudio"/);
      assert.ok(html.indexOf('id="downloadOriginalAudio"') < html.indexOf('id="removeAudio"'));
      assert.match(html, /aria-label="추가 오디오 볼륨"/);
    } else {
      assert.match(html, /오디오 선택/);
      assert.doesNotMatch(html, /id="removeAudio"|id="audioVolume"|id="downloadOriginalAudio"/);
    }
    const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
    assert.equal(new Set(ids).size, ids.length);
    assert.equal((html.match(/<section\b/g) || []).length, (html.match(/<\/section>/g) || []).length);
  }
});

test('settings layout groups frame, captions, trim and audio without promotional explanations', () => {
  const html = settingsPanelMarkup(frozenProject(), { start: 2, end: 7 });
  assert.doesNotMatch(html, /panel-intro/);
  const groups = [...html.matchAll(/<section class="settings-group" aria-label="([^"]+)"[^>]*>([\s\S]*?)<\/section>/g)];
  assert.deepEqual(groups.map(group => group[1]), ['화면 비율과 구도', '자막 크기와 위치', '선택 클립 구간', '원본 오디오']);
  for (const id of ['mobileZoom', 'resetPosition']) assert.ok(groups[0][2].includes(`id="${id}"`));
  for (const id of ['captionSize', 'captionY']) assert.ok(groups[1][2].includes(`id="${id}"`));
  for (const id of ['panelTrimStart', 'panelTrimEnd', 'panelTrimApply']) assert.ok(groups[2][2].includes(`id="${id}"`));
  assert.ok(groups[3][2].includes('id="panelVolume"'));
  assert.match(html, /data-ratio="9:16" aria-pressed="true"/);
  assert.match(html, /data-ratio="1:1" aria-pressed="false"/);
  assert.match(html, /data-fit="cover" class="active" aria-pressed="true"/);
  assert.match(html, /미리보기를 드래그해 위치를 조절하세요/);
});

test('caption tools group accessible find/replace fields without another disclosure', () => {
  const html = captionsPanelMarkup(frozenProject(), {});
  const tools = html.slice(html.indexOf('id="captionTools"'));
  assert.match(tools, /<section aria-label="자막 찾기 및 바꾸기"[^>]*>/);
  for (const id of ['captionFind', 'captionReplacement']) {
    assert.match(tools, new RegExp(`<label class="panel-label" for="${id}">`));
    assert.match(tools, new RegExp(`<textarea class="panel-input" id="${id}" rows="2" maxlength="2000"[^>]*></textarea>`));
  }
  assert.match(tools, /id="replaceAllCaptions" aria-live="polite" disabled><span[^>]*>모두 바꾸기<\/span>/);
  assert.ok(tools.indexOf('replaceAllCaptions') < tools.indexOf('splitLongCaptions'));
});

test('caption search navigation exposes occurrence counts and separate selected/global replacement', () => {
  const html=captionsPanelMarkup(frozenProject(),{});
  assert.match(html,/id="replaceCaptionMatch" disabled/);
  assert.match(html,/role="group" aria-label="검색 일치 이동"/);
  assert.match(html,/id="previousCaptionMatch" aria-label="이전 일치"[^>]* disabled/);
  assert.match(html,/id="nextCaptionMatch" aria-label="다음 일치"[^>]* disabled/);
  assert.match(html,/id="captionSearchStatus" role="status" aria-live="polite" aria-atomic="true"><span[^>]*>일치 0 \/ 0<\/span>/);
});
