import vm from 'node:vm';
import { File } from 'node:buffer';
import { setImmediate } from 'node:timers/promises';
import { createAppFixture } from './app.mjs';

const dialogs = {
  keywords: ['panelContent #clearKeywordEmphasis', 'ClearKeywords'],
  overlap: ['inspectCaptionOverlaps', ''],
  range: ['removeCaptionRange', 'CaptionRange'],
  shift: ['shiftCaptionRange', 'ShiftRange'],
  speaker: ['assignSpeakerRange', 'SpeakerRange'],
  split: ['splitCaptionRange', 'SplitRange'],
  replace: ['replaceCaptionRange', 'ReplaceRange']
};
const kind = process.argv[2];
const [opener, suffix] = dialogs[kind];
async function setup(mode) {
  const f = await createAppFixture();
  f.context.File = File;
  vm.runInContext(`
    state = initial();
    state.kind = 'video';
    state.fileName = 'previous.mp4';
    state.audioName = 'previous.wav';
    sources.videoFile = new File(['video'], state.fileName, {type:'video/mp4'});
    sources.audioFile = new File(['audio'], state.audioName, {type:'audio/wav'});
    state.captions = [{start:0, end:1, text:'Caption with a long sentence for splitting'}];
    validateProject(state);
    composition.draw = () => {};
    panel = 'captions';
    renderPanel();
    bind();
  `, f.context);
  if (kind === 'keywords') {
    vm.runInContext("state.globalKeywords = 'Caption'; textLayer = 'caption'; switchPanel('text')", f.context);
  }
  if (kind === 'overlap') {
    vm.runInContext("state.captions.push({start:0.5, end:2, text:'Other'}); renderPanel()", f.context);
  }
  const refs = vm.runInContext('[state, sources.videoFile, sources.audioFile].map(value => new WeakRef(value))', f.context);
  let retired;
  if (mode !== 'control') {
    f.element('#captionChunkSize').value = '18';
    if (kind === 'replace') for (const [field, value] of [['captionFind', 'Caption'], ['captionReplacement', 'Updated']]) {
      f.element('#' + field).value = value;
      f.element('#' + field).oninput();
    }
    f.element('#' + opener).onclick({});
    const modal = f.element('#modal');
    if (!modal.open) throw new Error(kind + ' did not open');
    retired = f.element(kind === 'overlap' ? '#overlapCaption0' : '#confirm' + suffix).onclick;
    if (typeof retired !== 'function') throw new Error(kind + ' has no action');
    if (mode === 'cancel') f.element('#cancel' + suffix).onclick({});
    if (mode === 'replace') {
      vm.runInContext("modalOpen('Replacement', '')", f.context);
      modal.close();
    }
    if (mode === 'native-close') {
      modal.close();
      modal.onclose?.();
    }
    if (mode === 'apply') {
      f.element('#shiftRangeDelta').value = '0.1';
      f.element('#speakerRangeValue').value = '1';
      retired({});
    }
    if (mode !== 'active' && modal.open) throw new Error(kind + ' did not close after ' + mode);
  }
  if (mode !== 'active') {
    vm.runInContext('sources.setVideoFile = async () => {}', f.context);
    await vm.runInContext("loadVideo(new File(['new'], 'next.mp4', {type:'video/mp4'}))", f.context);
    if (kind === 'keywords') vm.runInContext("textLayer = 'caption'; switchPanel('text')", f.context);
    retired?.({});
  }
  return {f, refs, retired, mode};
}

// Keep both the app and old handlers alive. A closed dialog can stay mounted
// for the entire next edit, but it must release the old project and File objects.
const runs = [];
for (const mode of ['control','active','cancel','native-close','replace','apply']) {
  if (mode === 'cancel' && kind === 'overlap') continue;
  runs.push(await setup(mode));
}
for (let i = 0; i < 10; i++) { await setImmediate(); global.gc(); }
console.log(JSON.stringify(runs.map(({f, refs, mode}) => ({
  mode, retained: Array.from(refs, ref => !!ref.deref()),
  file: f.evaluate('state.fileName'), history: f.evaluate('history.length'), future: f.evaluate('future.length')
}))));
