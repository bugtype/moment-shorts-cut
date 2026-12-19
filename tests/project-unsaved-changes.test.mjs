import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {createAppFixture} from './fixtures/app.mjs';
import {createMediaStorageFixture} from './fixtures/media-storage.mjs';
import {createProjectStore} from '../dist/project-store.mjs';
import {createProjectPersistence} from '../dist/project-persistence.mjs';
import {createDemoProject} from '../dist/core/project.mjs';

const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return {promise,resolve}; };
async function appFixture() {
  const f = await createAppFixture(), events = new Map(), timers = [], writes = [];
  let fail = false;
  f.context.window.addEventListener = (name, callback) => events.set(name, callback);
  f.context.setTimeout = (callback, delay) => { const timer = {callback,delay}; timers.push(timer); return timer; };
  f.context.clearTimeout = timer => { if (timer) timer.cancelled = true; };
  const store = f.context.localStorage.setItem;
  f.context.localStorage.setItem = (key, value) => {
    if (fail) throw new DOMException('Synthetic quota failure', 'QuotaExceededError');
    store(key, value);
    writes.push([key,value]);
  };
  vm.runInContext('bindUi(app)', f.context);
  const run = code => vm.runInContext(code, f.context);
  const leaves = () => {
    const event = {prevented:false, preventDefault() { this.prevented = true; }};
    events.get('beforeunload')(event);
    return event;
  };
  return {...f, run, leaves, timers, writes, events, fail(value = true) { fail = value; }};
}

async function twoTabs() {
  const f = await appFixture(), storage = f.context.localStorage, media = [];
  const key = 'moment-state-v1';
  let raw = null;
  f.context.window.localStorage = storage;
  const write = storage.setItem;
  storage.getItem = name => name === key ? raw : null;
  storage.setItem = (name, value) => { write(name, value); if (name === key) raw = value; };
  f.context.writeMedia = async (...files) => media.push(files);
  f.run('projectStore.setMedia = writeMedia');
  const notify = (name = key, area = storage) => f.events.get('storage')({key:name, storageArea:area, newValue:raw});
  const change = (name, send = true) => {
    raw = name === null ? null : JSON.stringify({...f.evaluate('state'), name});
    if (send) notify(name === null ? null : key);
  };
  return {...f, change, notify, media, stored:() => JSON.parse(raw)?.name};
}

test('an external save pauses pending and future saves while retaining this tab for manual backup', async () => {
  const f = await twoTabs();
  f.run("edit(() => state.name = 'My draft')");
  const timer = f.timers.findLast(timer => timer.delay === 500);
  f.change('Other tab');
  assert.equal(timer.cancelled, true);
  await timer.callback();
  f.run("edit(() => state.name = 'Still editing'); persistMedia()");
  await f.run('saveProject()');
  assert.equal(f.stored(), 'Other tab');
  assert.equal(f.evaluate('state.name'), 'Still editing');
  assert.equal(f.leaves().prevented, true);
  assert.equal(f.element('#saveStatusText').getAttribute('data-i18n'), 'errors.saveConflict');
  assert.equal(f.element('#projectFilesButton').getAttribute('aria-describedby'), 'saveStatusText');
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.media, []);
  f.element('#saveButton').onclick();
  assert.equal(f.evaluate('modal.open'), true);
  f.element('#cancelOverwrite').onclick({});
  assert.equal(f.evaluate('modal.open'), false);
  assert.equal(f.stored(), 'Other tab');
  assert.deepEqual(f.media, []);
});

test('overwrite confirmation is one-shot, tied to the latest observed save and rewrites both media roles', async () => {
  const f = await twoTabs();
  f.run("edit(() => state.name = 'This tab')");
  f.change('Other tab');
  f.element('#saveButton').onclick();
  const stale = f.element('#confirmOverwrite').onclick;
  f.change('Newer edit');
  await stale({});
  assert.equal(f.stored(), 'Newer edit');
  assert.deepEqual(f.media, []);
  f.element('#saveButton').onclick();
  const confirm = f.element('#confirmOverwrite').onclick;
  await confirm({isComposing:true});
  assert.deepEqual(f.writes, []);
  await confirm({});
  await confirm({});
  assert.equal(f.stored(), 'This tab');
  assert.equal(f.writes.length, 1);
  assert.equal(f.media.length, 1);
  assert.equal(f.leaves().prevented, false);
  f.run("edit(() => state.name = 'Resumed')");
  await f.timers.findLast(timer => timer.delay === 500).callback();
  assert.equal(f.stored(), 'Resumed');
});

for (const step of ['settings', 'media', 'waiting']) {
  test(`a delayed storage event cannot hide an external change before writing ${step}`, async () => {
    const f = await twoTabs(), waiting = deferred();
    f.run("edit(() => state.name = 'Local')");
    let save;
    if (step === 'waiting') {
      f.context.pending = waiting.promise;
      save = f.run('persistence.pendingSave = pending; saveProject()');
    }
    f.change('Remote', false);
    if (step === 'media') f.run('persistMedia()');
    if (step === 'settings') await f.run('saveProject()');
    waiting.resolve();
    await save;
    assert.deepEqual(f.media, []);
    assert.deepEqual(f.writes, []);
    assert.equal(f.stored(), 'Remote');
    assert.equal(f.element('#saveStatusText').getAttribute('data-i18n'), 'errors.saveConflict');
    f.notify();
    f.element('#saveButton').onclick();
    await f.element('#confirmOverwrite').onclick({});
    assert.equal(f.stored(), 'Local');
  });
}

test('an external save while a media write is in flight prevents the old settings from publishing', async () => {
  const f = await twoTabs(), writing = deferred();
  f.context.writeMedia = () => writing.promise;
  f.run("projectStore.setMedia = writeMedia; sources.audioFile = {name:'voice.wav'}; state.audioName = 'voice.wav'");
  const saving = f.run('saveProject(true)');
  f.change('Concurrent');
  writing.resolve();
  await saving;
  assert.equal(f.stored(), 'Concurrent');
  assert.equal(f.leaves().prevented, true);
  assert.equal(f.element('#saveStatusText').getAttribute('data-i18n'), 'errors.saveConflict');
  assert.deepEqual(f.writes, []);
});

test('a replaced modal or changed local project cannot reuse an overwrite decision', async () => {
  const f = await twoTabs();
  f.change('Other tab');
  f.element('#saveButton').onclick();
  const confirm = f.element('#confirmOverwrite').onclick;
  f.run("modalOpen('Different dialog', 'Other content')");
  await confirm({});
  assert.equal(f.evaluate('modal.open'), true);
  f.run('modal.close()');
  f.element('#saveButton').onclick();
  f.run("edit(() => state.name = 'Changed locally')");
  await f.element('#confirmOverwrite').onclick({});
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.media, []);
  assert.equal(f.stored(), 'Other tab');
  assert.equal(f.leaves().prevented, true);
});

test('a transient storage read failure protects writes without asking to overwrite a nonexistent conflict', async () => {
  const f = await twoTabs();
  await f.run('saveProject(true)');
  const read = f.context.localStorage.getItem, previous = f.stored();
  f.context.localStorage.getItem = () => { throw new DOMException('Denied', 'SecurityError'); };
  f.run("edit(() => state.name = 'Pending retry'); persistMedia()");
  await f.run('saveProject(true)');
  assert.equal(f.stored(), previous);
  assert.equal(f.leaves().prevented, true);
  assert.equal(f.element('#saveStatusText').getAttribute('data-i18n'), 'errors.checkStorage');
  assert.equal(f.evaluate('!!modal.open'), false);
  assert.deepEqual(f.media, []);
  f.context.localStorage.getItem = read;
  await f.run('saveProject(true)');
  assert.equal(f.stored(), 'Pending retry');
  assert.equal(f.leaves().prevented, false);
  assert.equal(f.media.length, 1);
});

test('unrelated storage, stale events and an unchanged saved value never suspend the editor', async () => {
  const f = await twoTabs();
  await f.run('saveProject(true)');
  f.notify('moment-ui-locale-v1');
  f.notify('moment-state-v1', {});
  f.notify();
  assert.equal(f.leaves().prevented, false);
  f.change(null);
  assert.equal(f.leaves().prevented, true);
  assert.equal(f.element('#saveStatusText').getAttribute('data-i18n'), 'errors.saveConflict');
  assert.equal(f.element('#toast').getAttribute('data-i18n'), null);
});

test('actual leave guard warns during the metadata debounce gap without saving or toasting on unload', async () => {
  const f = await appFixture();
  assert.equal(f.leaves().prevented, false, 'untouched fresh demo is clean');
  f.run("edit(() => state.name = 'Unsaved synthetic edit')");
  const timer = f.timers.findLast(timer => timer.delay === 500), before = f.evaluate('({state,history,future})');
  const notices = f.element('#toast').textContent;
  assert.equal(f.leaves().prevented, true);
  assert.equal(f.leaves().returnValue, true);
  assert.equal(timer.cancelled, undefined, 'warning does not flush or cancel the pending save');
  assert.deepEqual(f.writes, []);
  assert.equal(f.element('#toast').textContent, notices);
  assert.deepEqual(f.evaluate('({state,history,future})'), before);
  await timer.callback();
  assert.equal(f.leaves().prevented, false);
  assert.equal(f.writes.length, 1);
});

test('actual failed settings save keeps leave warning until a successful explicit retry', async () => {
  const f = await appFixture();
  f.run("edit(() => state.name = 'Keep this after failure')"); f.fail();
  await f.run('saveProject()');
  assert.equal(f.element('#saveStatusText').getAttribute('data-i18n'), 'errors.checkStorage');
  assert.equal(f.leaves().prevented, true);
  assert.equal(f.writes.length, 0);
  f.fail(false); await f.run('saveProject(true)');
  assert.equal(f.leaves().prevented, false);
  assert.equal(JSON.parse(f.writes.at(-1)[1]).name, 'Keep this after failure');
});

test('an autosave failure stays visible through queued edits and locale changes until retry succeeds', async () => {
  const f = await appFixture(), status = f.element('#saveStatus'), label = f.element('#saveStatusText');
  f.fail();
  f.run("edit(() => state.name = 'First')");
  await f.timers.findLast(timer => timer.delay === 500).callback();
  assert.equal(status.getAttribute('data-save-failed'), 'true');
  f.run("edit(() => state.name = 'Latest')");
  assert.equal(label.getAttribute('data-i18n'), 'errors.checkStorage');
  f.run("setLocale('en', {persist:false})");
  assert.equal(label.textContent, 'Not saved · Check storage');
  assert.equal(f.writes.length, 0);
  assert.equal(f.leaves().prevented, true);
  f.fail(false);
  await f.element('#saveButton').onclick();
  assert.equal(status.getAttribute('data-save-failed'), null);
  assert.equal(label.getAttribute('data-i18n'), 'errors.saved');
  assert.equal(JSON.parse(f.writes.at(-1)[1]).name, 'Latest');
  assert.equal(f.leaves().prevented, false);
});

test('a failed browser save guides a file backup and clears the prompt only after recovery', async () => {
  const f=await appFixture(), downloads=[];
  f.context.capture=(blob,name)=>downloads.push({blob,name});
  f.run("download=capture;edit(() => state.name='Export this edit')");
  f.fail();
  await f.run('saveProject(true)');
  const trigger=f.element('#projectFilesButton');
  assert.equal(trigger.getAttribute('aria-describedby'),'saveStatusText');
  assert.match(f.element('#toast').textContent,/프로젝트 파일.*편집 설정 저장/);
  trigger.onclick();
  assert.match(f.element('#modal').innerHTML,/shell\.settingsBackupNotice/);
  assert.equal(downloads.length,0,'the user chooses when to download');
  f.element('#downloadProjectSettingsButton').onclick();
  assert.equal(downloads.length,1);
  assert.equal(JSON.parse(await downloads[0].blob.text()).project.name,'Export this edit');
  assert.equal(f.leaves().prevented,true,'a backup does not repair local storage');
  assert.equal(f.writes.length,0);
  f.fail(false);
  await f.run('saveProject()');
  assert.equal(trigger.getAttribute('aria-describedby'),null);
  assert.equal(f.element('#projectSettingsNotice').getAttribute('data-i18n'),'shell.settingsNotice');
  assert.equal(f.leaves().prevented,false);
});

test('actual Undo to confirmed state clears metadata warning and Redo restores it', async () => {
  const f = await appFixture();
  await f.run('saveProject()');
  f.run("edit(() => state.name = 'Changed after saving')");
  assert.equal(f.leaves().prevented, true);
  f.run('undo()'); assert.equal(f.leaves().prevented, false);
  f.run('undo(true)'); assert.equal(f.leaves().prevented, true);
  await f.run('saveProject()'); assert.equal(f.leaves().prevented, false);
});

test('actual save waits for latest media promise and captures edits made during the wait', async () => {
  const f = await appFixture(), first = deferred(), latest = deferred();
  f.context.firstSave = first.promise; f.context.latestSave = latest.promise;
  f.run("edit(() => state.name = 'First edit'); persistence.pendingSave = firstSave");
  const saving = f.run('saveProject()');
  f.run("edit(() => state.name = 'Latest edit'); persistence.pendingSave = latestSave");
  first.resolve(); await Promise.resolve(); await Promise.resolve();
  assert.equal(f.leaves().prevented, true); assert.equal(f.writes.length, 0);
  latest.resolve(); await saving;
  assert.equal(JSON.parse(f.writes.at(-1)[1]).name, 'Latest edit');
  assert.equal(f.leaves().prevented, false);
  f.run("edit(() => state.name = 'Even newer edit')");
  assert.equal(f.leaves().prevented, true);
});

for (const active of ['export', 'recording']) {
  test(`existing active-operation leave guard remains after a successful save: ${active}`, async () => {
    const f = await appFixture(); await f.run('saveProject()');
    assert.equal(f.leaves().prevented, false);
    if (active === 'export') f.run('exporting=true');
    else {
      f.context.navigator = {mediaDevices:{getUserMedia:async () => ({getTracks:() => [{stop() {}}]})}};
      f.context.MediaRecorder = class {
        state = 'inactive';
        start() { this.state = 'recording'; }
        stop() { this.state = 'inactive'; this.onstop?.(); }
      };
      await f.run('audioRecording.start(() => true)');
      assert.equal(f.run('audioRecording.current.state'), 'recording');
    }
    assert.equal(f.leaves().prevented, true);
    if (active === 'recording') f.run('audioRecording.stop()');
  });
}

test('actual failed-recovery edits remain protected and Undo returns to the recovery baseline', async () => {
  const f = await appFixture();
  f.context.localStorage.getItem = key => key === 'moment-state-v1' ? 'invalid' : null;
  await f.run('persistence.restore()');
  assert.equal(f.leaves().prevented, false);
  f.run("edit(() => state.name = 'Recovery-only edit')");
  assert.equal(f.leaves().prevented, true);
  await f.run('saveProject(true)');
  assert.equal(f.leaves().prevented, true); assert.equal(f.writes.length, 0);
  f.run('undo()'); assert.equal(f.leaves().prevented, false);
});

async function persistenceFixture(raw = null, files = {}) {
  const storage = createMediaStorageFixture(Object.entries(files)), requests = [], writes = [], statuses = [], notices = [];
  const store = createProjectStore({open() { const request = storage.factory.open(); requests.push(request); return request; }});
  let project = createDemoProject();
  const native = {raw, afterWrite() {}, fail:false};
  const sources = {videoFile:null, audioFile:null, async restore(_project, read) {
    [this.videoFile,this.audioFile] = await Promise.all([read('video'),read('audio')]);
  }};
  const persistence = createProjectPersistence({
    store, sources, getProject:() => project, replaceProject:value => { project = value; },
    saveStatus:(...args) => statuses.push(args), toast:value => notices.push(value), pause() {},
  }, {
    readSettings:() => native.raw,
    writeSettings:(key,value) => {
      if (native.fail) throw new DOMException('Synthetic settings failure','QuotaExceededError');
      native.raw = value; writes.push([key,value]); native.afterWrite();
    },
    clearTimer() {}, setTimer() {},
  });
  await persistence.restore();
  return {persistence, store, storage, sources, requests, native, writes, statuses, notices,
    project:() => project, dirty:() => persistence.hasUnsavedChanges?.() ?? false};
}

for (const action of ['replace', 'delete', 'explicit save']) {
  test(`a queued ${action} checks for other tabs again immediately before opening a media transaction`, async () => {
    const f = await persistenceFixture();
    if (action !== 'delete') f.sources.audioFile = new File(['local'], 'voice.wav');
    f.project().name = 'Local';
    const saving = action === 'explicit save' ? f.persistence.saveProject(true) : f.persistence.persistMedia();
    // A different tab commits while this tab is waiting on the queue or the database.
    // The storage event has not yet reached this tab.
    const other = new File(['remote'], 'voice.wav');
    f.storage.records.set('audio', other);
    f.native.raw = JSON.stringify({...createDemoProject(), name:'Remote', audioName:other.name});
    await f.persistence.pendingSave;
    await saving;
    assert.deepEqual(f.storage.attempts, []);
    assert.equal(f.storage.records.get('audio'), other);
    assert.equal(f.statuses.at(-1)[0].messageKey, 'errors.saveConflict');
    assert.equal(f.dirty(), true);
    await f.persistence.saveProject();
    assert.equal(JSON.parse(f.native.raw).name, 'Remote');
    assert.deepEqual(f.writes, []);
  });
}

test('an unreadable settings record at the front of the queue keeps a pending removal retryable', async () => {
  const audio = new File(['voice'], 'voice.wav');
  const raw = JSON.stringify({...createDemoProject(), audioName:audio.name});
  const f = await persistenceFixture(raw, {audio});
  f.sources.audioFile = null;
  f.project().audioName = '';
  f.persistence.persistMedia();
  Object.defineProperty(f.native, 'raw', {configurable:true, get() { throw new DOMException('Denied','SecurityError'); }});
  await f.persistence.pendingSave;
  assert.deepEqual(f.storage.attempts, []);
  assert.equal(f.storage.records.get('audio'), audio);
  assert.equal(f.statuses.at(-1)[0].messageKey, 'errors.checkStorage');
  assert.equal(f.dirty(), true);
  Object.defineProperty(f.native, 'raw', {value:raw, writable:true});
  await f.persistence.saveProject(true);
  assert.equal(f.storage.records.has('audio'), false);
  assert.equal(JSON.parse(f.native.raw).audioName, '');
  assert.equal(f.dirty(), false);
});

test('a superseded media failure cannot cancel a save waiting for the latest replacement', async () => {
  const f = await persistenceFixture();
  f.storage.failures.push(new Error('Old write failed'));
  f.sources.audioFile = {name:'first.wav'};
  f.project().audioName = 'first.wav';
  const saving = f.persistence.saveProject(true);
  f.sources.audioFile = {name:'latest.wav'};
  f.project().audioName = 'latest.wav';
  f.persistence.persistMedia();
  await saving;
  await f.persistence.pendingSave;
  assert.deepEqual(f.storage.events, ['error','abort','complete']);
  assert.equal(f.storage.records.get('audio').name, 'latest.wav');
  assert.equal(f.writes.length, 1);
  assert.equal(JSON.parse(f.writes[0][1]).audioName, 'latest.wav');
  assert.equal(f.dirty(), false);
  assert.deepEqual(f.statuses.map(([message]) => message.messageKey), ['errors.saveInBrowser','errors.saved']);
  assert.deepEqual(f.notices.map(message => message.messageKey), ['errors.savedNotice']);
});

test('normalized restored state, not raw pre-migration JSON, is the clean baseline', async () => {
  const original = createDemoProject(); delete original.schemaVersion;
  const raw = JSON.stringify(original, null, 2), f = await persistenceFixture(raw);
  assert.equal(f.persistence.restorePhase, 'ready');
  assert.equal(f.project().schemaVersion, 4); assert.notEqual(JSON.stringify(f.project()), raw);
  assert.equal(f.dirty(), false);
  f.project().name = 'Changed migrated project'; assert.equal(f.dirty(), true);
  await f.persistence.saveProject(); assert.equal(f.dirty(), false);
});

for (const type of ['versionchange', 'close']) for (const kind of ['video', 'audio', 'both']) {
  test(`${type}: ${kind} media invalidation stays dirty after metadata saves until explicit media repair`, async () => {
    const video = {name:'original.mp4'}, audio = {name:'voice.wav'};
    const files = {...(kind !== 'audio' ? {video} : {}), ...(kind !== 'video' ? {audio} : {})};
    const project = {...createDemoProject(), ...(files.video ? {kind:'video',fileName:video.name} : {}), audioName:files.audio?.name || ''};
    const f = await persistenceFixture(JSON.stringify(project), files);
    assert.equal(f.dirty(), false);
    const db = f.requests.at(-1).result; db[type === 'close' ? 'onclose' : 'onversionchange']();
    f.storage.records.clear();
    assert.equal(f.dirty(), true);
    f.project().name = 'Metadata saved with unconfirmed media'; await f.persistence.saveProject();
    assert.equal(f.dirty(), true);
    assert.equal(f.statuses.at(-1)[0].messageKey, 'errors.checkStorage');
    const before = {requests:f.requests.length, attempts:f.storage.attempts.length, writes:f.writes.length, statuses:f.statuses.length, notices:f.notices.length};
    f.dirty(); f.dirty();
    assert.deepEqual({requests:f.requests.length, attempts:f.storage.attempts.length, writes:f.writes.length, statuses:f.statuses.length, notices:f.notices.length}, before);
    assert.equal(f.storage.records.size, 0, 'query never repopulates deleted media');
    await f.persistence.saveProject(true);
    assert.equal(f.dirty(), false);
    assert.deepEqual(Object.fromEntries(f.storage.records), files);
  });
}

test('metadata baseline uses the exact written snapshot, not a newer project observed after the write', async () => {
  const f = await persistenceFixture(); f.project().name = 'Written snapshot';
  f.native.afterWrite = () => { f.project().name = 'Newer in-memory edit'; };
  await f.persistence.saveProject();
  assert.equal(JSON.parse(f.writes.at(-1)[1]).name, 'Written snapshot');
  assert.equal(f.dirty(), true);
  f.native.afterWrite = () => {}; await f.persistence.saveProject(); assert.equal(f.dirty(), false);
});

test('successful metadata baseline advances independently of unconfirmed media', async () => {
  const f = await persistenceFixture();
  f.sources.audioFile = {name:'unsaved.wav'}; f.project().audioName = 'unsaved.wav';
  f.project().name = 'Saved metadata'; await f.persistence.saveProject();
  assert.equal(f.dirty(), true);
  await f.store.setMedia(null, f.sources.audioFile);
  assert.equal(f.dirty(), false, 'confirming media needs no redundant metadata save');
});

for (const kind of ['video', 'audio']) {
  test(`a same-name ${kind} replacement needs a successful settings write before leaving`, async () => {
    const file = {name:kind === 'video' ? 'clip.mp4' : 'voice.wav', size:1234};
    const project = {...createDemoProject(), ...(kind === 'video' ?
      {kind,fileName:file.name} : {audioName:file.name})};
    const f = await persistenceFixture(JSON.stringify(project), {[kind]:file});
    assert.equal(f.dirty(), false);
    f.native.fail = true;
    await f.persistence.saveProject(true);
    assert.equal(f.dirty(), false, 'no changes if the original pair is still stored');
    const replacement = {...file, contents:'replacement'};
    f.sources[kind + 'File'] = replacement;
    f.persistence.persistMedia();
    await f.persistence.pendingSave;
    assert.equal(f.dirty(), true, 'the replacement alone is not a complete save');
    await f.persistence.saveProject();
    assert.equal(f.dirty(), true, 'a settings failure keeps the leave warning');
    assert.equal(f.writes.length, 0);
    assert.deepEqual(f.storage.attempts, [[[kind,replacement]], [[kind,file]]],
      'a failed replacement restores the original bytes even for a legacy save');
    f.native.fail = false;
    await f.persistence.saveProject(true);
    assert.equal(f.dirty(), false);
    await f.persistence.saveProject(true);
    assert.deepEqual(f.storage.attempts.slice(2), [[[kind,replacement]]], 'only the first retry needs a media write');
  });
}

test('late pending save and retained timer cannot clear protected restored state', async () => {
  const f = await appFixture(), pending = deferred();
  f.context.pendingMedia = pending.promise;
  f.run("edit(() => state.name = 'Old edit'); persistence.pendingSave = pendingMedia");
  const timer = f.timers.findLast(timer => timer.delay === 500), saving = f.run('saveProject()');
  f.context.localStorage.getItem = key => key === 'moment-state-v1' ? 'invalid' : null;
  await f.run('persistence.restore()');
  f.run("edit(() => state.name = 'Protected newer edit')");
  pending.resolve(); await saving; await timer.callback();
  assert.equal(f.leaves().prevented, true); assert.equal(f.writes.length, 0);
});

test('restoring does not compare against an unrelated old saved baseline', async () => {
  const f = await persistenceFixture(); f.project().name = 'Old unsaved edit';
  const reading = deferred(); f.sources.restore = () => reading.promise;
  f.native.raw = JSON.stringify(createDemoProject());
  const restoring = f.persistence.restore();
  assert.equal(f.persistence.restorePhase, 'restoring'); assert.equal(f.dirty(), false);
  reading.resolve(); await restoring;
  assert.equal(f.dirty(), false);
});


test('actual leave guard includes name and desktop trim drafts without committing them', async () => {
  const f = await appFixture(); f.run('renderInspector()'); await f.run('saveProject()');
  assert.equal(f.leaves().prevented, false);
  const name = f.element('#projectName'), original = name.value;
  name.value = 'Uncommitted name'; assert.equal(f.leaves().prevented, true);
  name.value = original; assert.equal(f.leaves().prevented, false);
  const start = f.element('#trimStart'); start.value = '0.500';
  assert.equal(f.leaves().prevented, true);
  start.value = '0.000'; assert.equal(f.leaves().prevented, false);
  start.value = '0.5'; f.element('#trimButton').onclick();
  assert.equal(f.leaves().prevented, true);
  await f.run('saveProject()'); assert.equal(f.leaves().prevented, false);
});
