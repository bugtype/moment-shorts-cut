import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { identifyMedia, matchesMedia, takeLocalMedia, withLocalMedia } from '../dist/media-identity.mjs';
import { createProjectPersistence } from '../dist/project-persistence.mjs';
import { createDemoProject } from '../dist/core/project.mjs';

test('local identity covers ordered chunks including the tail and shares reads for unchanged files', async () => {
  const block = 4 * 1024 * 1024;
  const chunks = [Buffer.alloc(block, 1), Buffer.alloc(block, 2), Buffer.from('tail')];
  const hash = bytes => createHash('sha256').update(bytes).digest();
  const expected = hash(Buffer.concat(chunks.map(hash))).toString('hex');
  const file = new File(chunks, 'clip.mp4'), sizes = [];
  file.slice = (...range) => {
    const piece = Blob.prototype.slice.apply(file, range);
    sizes.push(piece.size);
    return piece;
  };
  file.arrayBuffer = () => assert.fail('never buffer the entire video');
  const [first, second] = await Promise.all([identifyMedia(file, null), identifyMedia(file, null)]);
  assert.deepEqual(first, {video:file.size + ':' + expected, audio:null});
  assert.deepEqual(second, first);
  assert.equal(await matchesMedia(first, file, null), true);
  assert.deepEqual(sizes, [block, block, 4]);
  assert.equal(await matchesMedia(first, new File(chunks, file.name, {lastModified:1}), null), true);
  assert.equal(await matchesMedia(first, new File([chunks[1], chunks[0], chunks[2]], file.name), null), false);
  assert.equal(await matchesMedia(first, new File([chunks[0], chunks[1], 'fail'], file.name), null), false);
  assert.equal(await matchesMedia(first, null, file), false);
  assert.equal(await matchesMedia(first, null, null), false);
});

test('wrong sizes, missing roles and malformed references reject before reading either file', async () => {
  const video = new File(['video'], 'v.mp4'), audio = new File(['audio'], 'a.wav');
  const wrong = new File(['edited'], 'a.wav');
  const expected = await identifyMedia(video, audio);
  let reads = 0;
  for (const file of [video, audio, wrong]) file.slice = (...args) => {
    reads++;
    return Blob.prototype.slice.apply(file, args);
  };
  const { signal } = new AbortController();
  for (const [reference, v, a] of [
    [expected, video, wrong], [expected, wrong, audio], [expected, video, null],
    [expected, null, audio], [{...expected, audio:null}, video, audio],
    [{...expected, audio:'5:broken'}, video, audio], [{}, video, audio],
  ]) assert.equal(await matchesMedia(reference, v, a, signal), false);
  assert.equal(reads, 0);
  assert.equal(await matchesMedia(expected, video, audio, signal), true);
  assert.equal(reads, 2, 'same sizes still require both content checks during relink');
});

test('a cancelled verification stays cancelled even if there are no chunks left to read', async () => {
  const file = new File([], 'empty.wav'), expected = await identifyMedia(null, file);
  const controller = new AbortController();
  const pending = matchesMedia(expected, null, file, controller.signal);
  controller.abort();
  await assert.rejects(pending, {name:'AbortError'});
  await assert.rejects(matchesMedia(expected, null, new File(['x'], file.name), controller.signal), {name:'AbortError'});
});

test('an unavailable source read is retryable and never silently downgrades the comparison', async () => {
  const file = new File(['test'], 'voice.wav');
  file.slice = () => { throw new Error('transient read failure'); };
  await assert.rejects(identifyMedia(null, file), /transient/);
  delete file.slice;
  const saved = await identifyMedia(null, file);
  assert.ok(saved.audio);
  assert.equal(await matchesMedia(saved, null, file), true);
  assert.equal(await matchesMedia(saved, null, {name:file.name}), false);
  assert.equal(await matchesMedia({}, null, file), false);
});

test('local file references cannot replace a same-key extension in an imported project', async () => {
  const user = {files:{video:'user data'}, original:123};
  const project = {...createDemoProject(), __momentLocalMediaV1:user};
  for (const files of [null, await identifyMedia(null, new File(['A'], 'voice.wav'))]) {
    const saved = JSON.parse(JSON.stringify(withLocalMedia(project, files)));
    assert.deepEqual(takeLocalMedia(saved), files);
    assert.deepEqual(saved, project);
    assert.equal(project.__momentLocalMediaV1, user);
  }
});

test('a media swap during a slow read cannot pair the old content with a new project', async () => {
  const project = createDemoProject(), writes = [];
  let start, release;
  const reading = new Promise(resolve => { start = resolve; });
  const blocked = new Promise(resolve => { release = resolve; });
  const old = new File(['A'], 'voice.wav'), replacement = new File(['B'], old.name);
  old.slice = () => ({arrayBuffer() { start(); return blocked; }});
  const sources = {videoFile:null, audioFile:old};
  const persistence = createProjectPersistence({
    sources, getProject:() => project, store:{setMedia:async () => {}}, saveStatus() {}, toast() {},
  }, {readSettings:() => writes.length ? JSON.stringify(writes.at(-1)) : null,
    writeSettings:(_key, value) => writes.push(JSON.parse(value))});
  persistence.restorePhase = 'ready';
  project.audioName = old.name;
  const save = persistence.saveProject(true);
  await reading;
  sources.audioFile = replacement;
  persistence.persistMedia();
  project.name = 'Latest edit';
  release(await old.arrayBuffer());
  await save;
  assert.equal(writes.length, 1);
  const reference = takeLocalMedia(writes[0]);
  assert.equal(await matchesMedia(reference, null, replacement), true);
  assert.equal(await matchesMedia(reference, null, old), false);
  assert.deepEqual(writes[0], project);
  assert.equal(persistence.hasUnsavedChanges(), false);
});
