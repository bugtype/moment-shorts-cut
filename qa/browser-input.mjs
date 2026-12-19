// Synthetic events exercise Chrome's real event dispatch, including bubbling.
// They do not launch an OS input method or synthesize a candidate selection.
async function checkDrafts() {
  const $ = selector => document.querySelector(selector);
  const fire = (target, type) => target.dispatchEvent(new CompositionEvent(type, {bubbles:true, data:'한'}));
  const edit = async (command, args) => {
    const result = await window.moment.execute(command, args);
    if (!result.ok) throw new Error(command + ': ' + result.error?.message);
    return result.data;
  };
  const conflicts = async selector => {
    const target = $(selector);
    target.focus();
    fire(target, 'compositionstart');
    const command = 'effects.update', args = {patch:{brightness:1.1}};
    const result = await window.moment.execute(command, args);
    if (result.error?.code !== 'CONFLICT') throw new Error('Commit during composition in ' + selector);
    fire(target, 'compositionend');
    await edit(command, args);
  };
  const guardDialog = (opener, control, confirm, cancel) => {
    $('#' + opener).click();
    const field = $('#' + control);
    fire(field, 'compositionstart');
    $('#' + confirm).click();
    if (!$('#modal').open || !field.isConnected) throw new Error('Dialog submitted during composition in ' + control);
    fire(field, 'compositionend');
    $('#' + cancel).click();
    if ($('#modal').open) throw new Error('Dialog stayed blocked after composition in ' + control);
  };
  const checkTab = (selector, destination) => {
    const field = $(selector);
    field.focus();
    fire(field, 'compositionstart');
    field.value = '한글';
    field.dispatchEvent(new InputEvent('input', {bubbles:true, isComposing:true}));
    $(destination).click();
    if (!field.isConnected || field.value !== '한글') throw new Error('Lost composition in ' + selector);
    fire(field, 'compositionend');
    $(destination).click();
    if ($(destination).getAttribute('aria-selected') !== 'true') throw new Error('Tab stayed blocked after composition');
  };
  $('#helpButton').click();
  $('#findToolsButton').click();
  const query = $('#toolFinderQuery'), first = $('#toolFinderResult0');
  fire(query, 'compositionstart');
  query.value = 'missing-tool-xyz';
  query.dispatchEvent(new InputEvent('input', {bubbles:true, isComposing:true}));
  $('#cancelToolFinder').click();
  if (!$('#modal').open || !first.isConnected) throw new Error('Finder lost an active composition');
  fire(query, 'compositionend');
  if ($('#toolFinderResult0')) throw new Error('Finder did not render the committed query');
  $('#cancelToolFinder').click();
  if ($('#modal').open) throw new Error('Finder stayed blocked after composition');
  await conflicts('#projectName');
  $('[data-panel="text"]').click();
  guardDialog('openPosition', 'position-x', 'applyPosition', 'cancelPosition');
  await conflicts('#titleFirst');
  await conflicts('[data-design="design.title.start"]');
  checkTab('#titleFirst', '[data-text-layer="credit"]');
  $('[data-panel="effects"]').click();
  $('[data-effect-tab="cards"]').click();
  if (!$('#sceneText')) $('#addSceneCard').click();
  guardDialog('moveSceneTime', 'cardMoveStart', 'confirmCardMove', 'cancelCardMove');
  await conflicts('#sceneText');
  await conflicts('[data-card="end"]');
  checkTab('#sceneText', '[data-effect-tab="motion"]');
  await edit('timeline.replace', {clips:[{start:1, end:5}, {start:1, end:5}]});
  for (const [opener, control, action] of [
    ['moveClipButton', 'clipMovePosition', 'ClipMove'],
    ['duplicateClipRangeButton', 'duplicateRangeFirst', 'DuplicateRange'],
    ['removeClipRangeButton', 'clipRangeLast', 'ClipRange'],
    ['keepGapsButton', 'confirmKeepGaps', 'KeepGaps']
  ]) guardDialog(opener, control, 'confirm' + action, 'cancel' + action);
  $('[data-panel="settings"]').click();
  guardDialog('openPanelFraming', 'framing-panX', 'applyFraming', 'cancelFraming');
  await conflicts('#panelTrimStart');
  const read = async () => (await edit('project.get')).project.clips[1];
  const old = $('#panelTrimApply');
  $('#videoTrack').children[1].click();
  const start = $('#panelTrimStart'), apply = $('#panelTrimApply');
  if (old.isConnected || old === apply) throw new Error('The previous trim control was not retired');
  start.value = '2.125';
  fire(start, 'compositionstart');
  apply.click();
  if ((await read()).start !== 1) throw new Error('Trim applied during composition');
  fire(start, 'compositionend');
  old.click();
  if ((await read()).start !== 1) throw new Error('Detached control applied a new trim draft');
  apply.click();
  if ((await read()).start !== 2.125) throw new Error('Current trim draft did not apply');
  $('#undoButton').click();
  if ((await read()).start !== 1) throw new Error('Trim undo failed');
  $('[data-panel="captions"]').click();
  $('#inspectCaptions').click();
  const threshold = $('#captionInspectionThreshold');
  threshold.value = '1';
  $('#runCaptionInspection').click();
  if (!$('#saveCaptionFindings')) throw new Error('Caption inspection failed');
  fire(threshold, 'compositionstart');
  $('#runCaptionInspection').click();
  if ($('#saveCaptionFindings')) throw new Error('Caption inspection retained stale results');
  fire(threshold, 'compositionend');
  $('#runCaptionInspection').click();
  if (!$('#saveCaptionFindings')) throw new Error('Caption inspection could not restart');
  $('#closeModal').click();
  const count = async () => (await edit('project.get')).project.captions.length;
  const initial = await count();
  $('#removeCaptionRange').click();
  const firstRow = $('#captionRangeFirst'), lastRow = $('#captionRangeLast');
  fire(firstRow, 'compositionstart');
  fire(lastRow, 'compositionstart');
  fire(firstRow, 'compositionend');
  $('#confirmCaptionRange').click();
  if (!$('#modal').open || await count() !== initial) throw new Error('Caption range deleted during composition');
  fire(lastRow, 'compositionend');
  $('#confirmCaptionRange').click();
  if ($('#modal').open || await count() !== initial - 1) throw new Error('Caption range was not removed');
  $('#undoButton').click();
  if (await count() !== initial) throw new Error('Caption range undo failed');
  const cueText = async () => (await edit('project.get')).project.captions[0].text;
  const cue = $('#captionRows textarea'), original = await cueText();
  cue.focus();
  fire(cue, 'compositionstart');
  cue.value = 'ㅎ';
  cue.dispatchEvent(new Event('change', {bubbles:true}));
  if (await cueText() !== original) throw new Error('Caption saved a pre-edit buffer');
  cue.value = '한글';
  fire(cue, 'compositionend');
  cue.dispatchEvent(new Event('change', {bubbles:true}));
  if (await cueText() !== cue.value) throw new Error('Caption failed to commit');
  $('#undoButton').click();
  if (await cueText() !== original) throw new Error('Undo restored a partial caption');
  // Listeners belong to the shared panel root. Exercise a bubbling event
  // from a real child input and repeat after reusing that root.
  for (let visit = 0; visit < 2; visit++) {
    $('[data-panel="captions"]').click();
    await conflicts('#captionRows textarea');
    $('[data-panel="settings"]').click();
    await conflicts('#panelTrimEnd');
  }
}

function checkTemplateNames() {
  const $ = selector => document.querySelector(selector);
  const stored = () => localStorage.getItem('moment-templates-v1');
  $('[data-panel="templates"]').click();
  let id;
  for (const [action, selector, confirm, name] of [
    ['save', '#customTemplateName', '#saveCustomTemplate', '저장'],
    ['rename', '#renameTemplateName', '#confirmRenameTemplate', '변경'],
    ['duplicate', '#duplicateTemplateName', '#confirmDuplicateTemplate', '복제']
  ]) {
    const initial = stored();
    const open = action === 'save' ? '#saveMyTemplate' : '[data-' + action + '-template="' + id + '"]';
    $(open).click();
    const input = $(selector);
    input.focus();
    input.dispatchEvent(new CompositionEvent('compositionstart', {bubbles:true}));
    input.value = 'ㅎ';
    $(confirm).click();
    if (!$('#modal').open || stored() !== initial) throw new Error('Premature template ' + action);
    input.value = name;
    input.dispatchEvent(new CompositionEvent('compositionend', {bubbles:true, data:name}));
    const button = $(confirm);
    button.click();
    const after = stored();
    button.click();
    if (stored() !== after) throw new Error('Replayed template ' + action);
    const saved = JSON.parse(after).at(-1);
    if ($('#modal').open || saved.name !== name) throw new Error('Failed template ' + action);
    id = saved.id;
  }
  const initial = stored();
  $('[data-remove-template="' + id + '"]').click();
  const remove = $('#confirmRemoveTemplate');
  $('#cancelRemoveTemplate').click();
  $('[data-rename-template="' + id + '"]').click();
  remove.click();
  if (!$('#modal').open || stored() !== initial) throw new Error('Canceled deletion affected a later rename');
  $('#cancelRenameTemplate').click();
}

export async function checkInput(context, origin) {
  for (const [width, height] of [[1280,850], [390,844]]) {
    const page = await context.newPage();
    await page.setViewportSize({width, height});
    await page.goto(origin);
    await page.evaluate(() => window.moment.ready);
    await page.evaluate(checkDrafts);
    await page.evaluate(checkTemplateNames);
    await page.close();
  }
  return 'Input checks passed for composition events, stale trim controls and undo.';
}
