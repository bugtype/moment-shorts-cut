import assert from 'node:assert/strict';

async function open(context, origin) {
  const page = await context.newPage();
  await page.goto(origin);
  await page.evaluate(() => window.moment.ready);
  return page;
}

async function checkTemplateTabs(first, second) {
  const attempt = (page, index) => page.evaluate(index => {
    const $ = selector => document.querySelector(selector);
    $('[data-panel="templates"]').click();
    const stars = document.querySelectorAll('[data-favorite]');
    stars[index].click();
    const favoriteWarning = $('#toast').dataset.i18n;
    $('#saveMyTemplate').click();
    $('#customTemplateName').value = index ? 'Stale template' : 'First template';
    $('#saveCustomTemplate').click();
    const result = {
      favorites: localStorage.getItem('moment-favorites-v1'),
      templates: localStorage.getItem('moment-templates-v1'),
      open: $('#modal').open, favoriteWarning,
      warning: $('#modalFeedback')?.dataset.i18n, draft: $('#customTemplateName')?.value
    };
    if (result.open) $('#closeModal').click();
    return result;
  }, index);
  const stored = await attempt(first, 0);
  assert.equal(stored.open, false);
  assert.equal(JSON.parse(stored.templates)[0].name, 'First template');
  assert.equal(JSON.parse(stored.favorites).length, 1);
  const stale = await attempt(second, 1);
  assert.equal(stale.templates, stored.templates);
  assert.equal(stale.favorites, stored.favorites);
  assert.equal(stale.open, true);
  assert.equal(stale.draft, 'Stale template');
  assert.equal(stale.favoriteWarning, 'templates.saveConflict');
  assert.equal(stale.warning, 'templates.saveConflict');
}

export async function checkTabs(context, origin) {
  const first = await open(context, origin);
  const second = await open(context, origin);
  await checkTemplateTabs(first, second);
  const edit = async (page, name) => {
    const result = await page.evaluate(name => window.moment.execute('project.update', {patch:{name}}), name);
    assert.ok(result.ok, result.error?.message);
  };
  const save = page => page.locator('#saveButton').click();
  const stored = (page, name) => page.waitForFunction(name =>
    JSON.parse(localStorage.getItem('moment-state-v1'))?.name === name, name);
  const conflict = page => page.waitForFunction(() =>
    document.querySelector('#saveStatusText')?.dataset.i18n === 'errors.saveConflict');

  await edit(second, 'Other tab');
  await save(second);
  await conflict(first);
  await edit(first, 'Local draft');
  await save(first);
  assert.equal(await first.evaluate(() => document.activeElement.id), 'cancelOverwrite');
  await edit(second, 'Later edit');
  await save(second);
  await stored(second, 'Later edit');
  await first.locator('#confirmOverwrite').click();
  assert.equal(await first.evaluate(() => JSON.parse(localStorage.getItem('moment-state-v1')).name),
    'Later edit', 'A stale confirmation overwrote a more recent edit');
  await save(first);
  await first.locator('#confirmOverwrite').click();
  await stored(first, 'Local draft');
  await conflict(second);
  const third = await open(context, origin);
  const restored = await third.evaluate(() => window.moment.execute('project.get'));
  assert.equal(restored.data.project.name, 'Local draft');
  return 'Two-tab checks passed for templates, favorites, stale project confirmation and explicit overwrite.';
}

// Run in a fresh profile. Exercise the real storage owners with tiny binary
// files, without a media decoder, a microphone or any user-selected assets.
async function exerciseQuota() {
  const {createProjectStore} = await import('/project-store.mjs');
  const {createProjectPersistence} = await import('/project-persistence.mjs');
  const {createDemoProject} = await import('/core/project.mjs');
  const {takeLocalMedia, matchesMedia} = await import('/media-identity.mjs');
  const file = byte => new File([new Uint8Array([byte, 12, 13])], 'same.dat', {lastModified:42});
  const sources = {videoFile:file(1), audioFile:null};
  const project = {...createDemoProject(), kind:'video', fileName:'same.dat', name:'A'};
  const key = 'moment-state-v1', filler = 'qa-occupy';
  let status;
  const persistence = createProjectPersistence({
    store:createProjectStore(), sources, getProject:() => project,
    saveStatus:value => { status = value.messageKey; }, toast() {},
  });
  persistence.restorePhase = 'ready';
  const read = async () => {
    const saved = JSON.parse(localStorage.getItem(key));
    const video = await createProjectStore().get('video');
    const reference = takeLocalMedia(saved);
    if (!reference || !await matchesMedia(reference, video, null))
      throw new Error('Saved settings and stored media have different contents');
    return {name:saved.name, byte:new Uint8Array(await video.arrayBuffer())[0],
      dirty:persistence.hasUnsavedChanges(), status};
  };
  await persistence.saveProject(true);
  const original = await read();
  let failed;
  try {
    // Fill to the actual limit without assuming the browser's exact quota.
    let size = 0, full = false;
    for (let step = 8 * 1024 * 1024; step >= 1; step = Math.floor(step / 2)) {
      try {
        localStorage.setItem(filler, 'x'.repeat(size + step));
        size += step;
      } catch (error) {
        if (error.name !== 'QuotaExceededError') throw error;
        full = true;
      }
    }
    if (!full) throw new Error('Storage quota not reached within the 16 MiB test limit');
    project.name = 'Replacement';
    sources.videoFile = file(2);
    persistence.persistMedia();
    await persistence.saveProject();
    failed = await read();
  } finally {
    localStorage.removeItem(filler);
  }
  await persistence.saveProject(true);
  return {original, failed, retry:await read()};
}

export async function checkQuota(context, origin) {
  const page = await open(context, origin);
  const results = await page.evaluate(exerciseQuota);
  assert.deepEqual(results, {
    original:{name:'A', byte:1, dirty:false, status:'errors.saved'},
    failed:{name:'A', byte:1, dirty:true, status:'errors.checkStorage'},
    retry:{name:'Replacement', byte:2, dirty:false, status:'errors.saved'},
  });
  return 'Storage checks passed for quota exhaustion, original recovery and explicit retry.';
}
