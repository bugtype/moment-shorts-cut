import test from 'node:test';
import assert from 'node:assert/strict';
import {createProjectStore} from '../dist/project-store.mjs';
import {createProjectPersistence} from '../dist/project-persistence.mjs';
import {createDemoProject} from '../dist/core/project.mjs';
import {matchesMedia, takeLocalMedia} from '../dist/media-identity.mjs';
import {createMediaStorageFixture} from './fixtures/media-storage.mjs';

const file = (value, name = 'same.mp4') => new File([value], name, {lastModified:42});
const quota = () => new DOMException('Full', 'QuotaExceededError');

async function fixture() {
  const db = createMediaStorageFixture(), store = createProjectStore(db.factory);
  const sources = {videoFile:file('A'), audioFile:file('a', 'voice.wav')};
  const project = {...createDemoProject(), kind:'video', name:'First',
    fileName:sources.videoFile.name, audioName:sources.audioFile.name};
  const statuses = [];
  let raw = null, beforeWrite;
  const persistence = createProjectPersistence({
    store, sources, getProject:() => project, saveStatus:value => statuses.push(value.messageKey), toast() {},
  }, {
    readSettings:() => raw,
    writeSettings:(_key, value) => { beforeWrite?.(); raw = value; },
  });
  persistence.restorePhase = 'ready';
  await persistence.saveProject(true);
  assert.equal(persistence.hasUnsavedChanges(), false);
  const original = raw;
  const consistent = async () => {
    const saved = JSON.parse(raw);
    return matchesMedia(takeLocalMedia(saved), db.records.get('video'), db.records.get('audio'));
  };
  return {db, store, sources, project, persistence, statuses, original, consistent,
    raw:() => raw, remote:value => { raw = value; },
    intercept:callback => { beforeWrite = callback; }};
}

for (const replacement of ['video', 'audio', 'both', 'remove']) {
  test('failed settings publish restores the prior media for ' + replacement + ' and keeps the draft retryable', async () => {
    const f = await fixture();
    const {db, sources, project, persistence} = f;
    if (replacement === 'remove') {
      sources.videoFile = sources.audioFile = null;
      Object.assign(project, createDemoProject());
    } else {
      if (replacement !== 'audio') sources.videoFile = file('B');
      if (replacement !== 'video') sources.audioFile = file('b', 'voice.wav');
    }
    const draft = {...sources};
    project.name = 'Latest';
    f.intercept(() => { throw quota(); });
    persistence.persistMedia();
    await persistence.saveProject();
    assert.equal(f.raw(), f.original);
    assert.ok(await f.consistent(), 'reopening must still pair old settings with old bytes');
    assert.deepEqual(db.attempts[2].map(([key]) => key), db.attempts[1].map(([key]) => key),
      'restoring audio alone never rewrites video');
    assert.equal(project.name, 'Latest');
    assert.equal(sources.videoFile, draft.videoFile);
    assert.equal(sources.audioFile, draft.audioFile);
    assert.equal(persistence.hasUnsavedChanges(), true);
    assert.equal(f.statuses.at(-1), 'errors.checkStorage');
    f.intercept(null);
    await persistence.saveProject();
    assert.equal(f.raw(), f.original, 'background edits cannot publish against the restored originals');
    assert.equal(db.attempts.length, 3);
    await persistence.saveProject(true);
    assert.equal(JSON.parse(f.raw()).name, 'Latest');
    if (replacement === 'remove') assert.equal(db.records.size, 0);
    else assert.ok(await f.consistent());
    assert.equal(persistence.hasUnsavedChanges(), false);
  });
}

test('a rollback failure stays unsaved and a later explicit Save recovers the current files', async () => {
  const f = await fixture();
  f.sources.videoFile = file('B');
  f.intercept(() => { f.db.failures.push(quota()); throw quota(); });
  await f.persistence.saveProject(true);
  assert.equal(f.db.attempts.length, 3);
  assert.equal(f.raw(), f.original);
  assert.equal(f.persistence.hasUnsavedChanges(), true);
  f.intercept(null);
  await f.persistence.saveProject();
  assert.equal(f.raw(), f.original);
  await f.persistence.saveProject(true);
  assert.ok(await f.consistent());
  assert.equal(await f.db.records.get('video').text(), 'B');
  assert.equal(f.persistence.hasUnsavedChanges(), false);
});

test('a different saved project takes priority over a pending rollback', async () => {
  const f = await fixture();
  f.sources.videoFile = file('B');
  const remote = JSON.stringify({...f.project, name:'Another tab'});
  f.intercept(() => {
    f.remote(remote);
    f.db.records.set('video', file('C'));
    throw quota();
  });
  await f.persistence.saveProject(true);
  assert.equal(f.raw(), remote);
  assert.equal(await f.db.records.get('video').text(), 'C');
  assert.equal(f.db.attempts.length, 2);
  assert.equal(f.statuses.at(-1), 'errors.saveConflict');
  assert.equal(f.persistence.hasUnsavedChanges(), true);
});

test('content read failures restore both originals after multiple replacements and do not poison a retry', async () => {
  const f = await fixture();
  f.sources.videoFile = file('B');
  f.persistence.persistMedia();
  await f.persistence.pendingSave;
  f.sources.audioFile = file('b', 'voice.wav');
  f.sources.audioFile.slice = () => { throw new Error('Cannot read'); };
  f.persistence.persistMedia();
  await f.persistence.saveProject();
  assert.equal(f.raw(), f.original);
  assert.ok(await f.consistent());
  assert.equal(f.persistence.hasUnsavedChanges(), true);
  delete f.sources.audioFile.slice;
  await f.persistence.saveProject(true);
  assert.ok(await f.consistent());
  assert.equal(await f.db.records.get('video').text(), 'B');
  assert.equal(await f.db.records.get('audio').text(), 'b');
  assert.equal(f.persistence.hasUnsavedChanges(), false);
});

test('a replacement while recovery is queued wins without an extra write or stale warning', async () => {
  const f = await fixture();
  f.sources.videoFile = file('B');
  let latest;
  f.intercept(() => {
    f.intercept(null);
    queueMicrotask(() => {
      f.sources.videoFile = file('C');
      f.project.name = 'Third';
      latest = f.persistence.saveProject(true);
    });
    throw quota();
  });
  await f.persistence.saveProject(true);
  await latest;
  assert.equal(f.db.attempts.length, 3, 'only A, B and C are written');
  assert.equal(JSON.parse(f.raw()).name, 'Third');
  assert.equal(await f.db.records.get('video').text(), 'C');
  assert.ok(await f.consistent());
  assert.equal(f.statuses.at(-1), 'errors.saved');
  assert.equal(f.persistence.hasUnsavedChanges(), false);
});

test('metadata-only failures do not write media or disable later metadata autosaves', async () => {
  const f = await fixture();
  f.project.name = 'New metadata';
  f.intercept(() => { throw quota(); });
  await f.persistence.saveProject();
  assert.equal(f.raw(), f.original);
  f.intercept(null);
  await f.persistence.saveProject();
  assert.equal(f.db.attempts.length, 1);
  assert.equal(JSON.parse(f.raw()).name, 'New metadata');
  assert.equal(f.persistence.hasUnsavedChanges(), false);
});
