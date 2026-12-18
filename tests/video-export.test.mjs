import test from 'node:test';
import assert from 'node:assert/strict';
import { createVideoExport } from '../dist/video-export.mjs';

function fixture({ failClone = false, failRecorder = false, onRelease } = {}) {
  const tracks = [], releases = [], recorders = [];
  const track = () => {
    const item = { stops: 0, stop() { this.stops++; } };
    tracks.push(item);
    return item;
  };
  const session = createVideoExport({
    createCanvas: () => ({
      getContext: () => ({ kind: '2d' }),
      captureStream(fps) {
        assert.equal(fps, 30);
        const owned = [track()];
        return { addTrack: item => owned.push(item), getTracks: () => owned };
      },
    }),
    createRecorder: (stream, options) => {
      if (failRecorder) throw new Error('recorder construction');
      const recorder = { stream, options, mimeType: options.mimeType };
      recorders.push(recorder);
      return recorder;
    },
    onRelease: () => { releases.push(session.request); onRelease?.(); },
  });
  const audio = { getAudioTracks: () => [{ clone() {
    if (failClone) throw new Error('clone');
    return track();
  } }] };
  return { session, tracks, releases, recorders, audio };
}

test('export surface geometry, capture options and completed chunks preserve their request', () => {
  for (const [ratio, quality, dimensions] of [['9:16', 1080, [1080, 1920]], ['16:9', 720, [1280, 720]], ['1:1', 720, [720, 720]], ['4:5', 720, [720, 900]], ['4:5', 1080, [1080, 1350]]]) {
    const f = fixture(), token = f.session.begin();
    f.session.createSurface(ratio, quality);
    assert.deepEqual([f.session.canvas.width, f.session.canvas.height], dimensions);
    assert.equal(f.session.context.kind, '2d');
    const output = [];
    const recorder = f.session.capture(token, { mime: 'video/webm' }, quality, f.audio, {
      onError: () => assert.fail('unexpected error'), onStop: blob => output.push(blob),
    });
    assert.deepEqual(recorder.options, {
      mimeType: 'video/webm', videoBitsPerSecond: quality === 1080 ? 8000000 : 4500000,
      audioBitsPerSecond: 128000,
    });
    recorder.ondataavailable({ data: new Blob([]) });
    recorder.ondataavailable({ data: new Blob(['hello']) });
    recorder.ondataavailable({ data: new Blob([' world']) });
    recorder.onstop();
    assert.equal(output.length, 1);
    assert.equal(output[0].size, 11);
    assert.equal(output[0].type, 'video/webm');
    f.session.release(token);
    assert.ok(f.tracks.every(track => track.stops === 1));
    assert.equal(f.session.recorder, null);
    assert.equal(f.session.canvas, null);
    assert.equal(f.session.context, null);
  }
});

test('release invalidates before notification, clears once and isolates retained callbacks from replacement', () => {
  const f = fixture(), token = f.session.begin();
  f.session.createSurface('9:16', 720);
  let errors = 0, stops = 0;
  const callbacks = { onError: () => errors++, onStop: () => stops++ };
  const old = f.session.capture(token, { mime: 'video/webm' }, 720, f.audio, callbacks);
  const late = { data: old.ondataavailable, error: old.onerror, stop: old.onstop };
  f.session.release(token);
  f.session.release(token);
  assert.deepEqual(f.releases, [token + 1]);
  assert.equal(f.session.owns(token), false);
  assert.equal(old.onstop, null);
  const next = f.session.begin();
  f.session.createSurface('1:1', 720);
  const current = f.session.capture(next, { mime: 'video/webm' }, 720, f.audio, callbacks);
  late.data({ data: new Blob(['old']) });late.error();late.stop();
  f.session.release(token);
  assert.equal(f.session.recorder, current);
  assert.deepEqual(f.tracks.map(track => track.stops), [1, 1, 0, 0]);
  assert.equal(errors, 0);assert.equal(stops, 0);
  current.onerror();assert.equal(errors, 1);
  f.session.release(next);
  assert.ok(f.tracks.every(track => track.stops === 1));
});

test('partial native capture failures retain acquired tracks for cleanup', () => {
  for (const options of [{ failClone: true }, { failRecorder: true }]) {
    const f = fixture(options), token = f.session.begin();
    f.session.createSurface('9:16', 720);
    assert.throws(() => f.session.capture(token, { mime: 'video/webm' }, 720, f.audio, {
      onError() {}, onStop() {},
    }), /clone|recorder construction/);
    f.session.release(token);
    f.session.release(token);
    assert.ok(f.tracks.every(track => track.stops === 1));
    assert.equal(f.releases.length, 1);
  }
});

test('a rejected addTrack releases its orphaned clone as well as capture tracks', () => {
  const f = fixture(), token = f.session.begin();
  f.session.createSurface('9:16', 720);
  const capture = f.session.canvas.captureStream;
  const failure = new DOMException('Synthetic stream error', 'InvalidStateError');
  f.session.canvas.captureStream = fps => ({...capture(fps), addTrack() { throw failure; }});
  assert.throws(() => f.session.capture(token, {mime:'video/webm'}, 720, f.audio, {}), error => error === failure);
  f.session.release(token);
  assert.deepEqual(f.tracks.map(track => track.stops), [1, 1]);
  assert.equal(f.recorders.length, 0);
});

test('a single failed track stop cannot strand the other tracks or the next export', () => {
  const f = fixture(), token = f.session.begin();
  f.session.createSurface('9:16', 720);
  const old = f.session.capture(token, {mime:'video/webm'}, 720, f.audio, {});
  f.tracks[0].stop = () => { throw new Error('Synthetic track stop failure'); };
  assert.doesNotThrow(() => f.session.release(token));
  assert.equal(f.tracks[1].stops, 1);
  assert.equal(old.onstop, null);
  assert.equal(f.session.recorder, null);
  assert.equal(f.session.canvas, null);
  assert.equal(f.releases.length, 1);
});

test('release notification can start a new capture without the old cleanup touching it', () => {
  let fresh, next;
  const f = fixture({onRelease() {
    if (fresh) return;
    next = f.session.begin({includeAudio:false});
    f.session.createSurface('1:1', 720);
    fresh = f.session.capture(next, {mime:'video/webm'}, 720, null, {});
  }});
  const token = f.session.begin();
  f.session.createSurface('9:16', 720);
  const old = f.session.capture(token, {mime:'video/webm'}, 720, f.audio, {});
  f.session.release(token);
  assert.equal(old.onstop, null);
  assert.equal(f.session.recorder, fresh);
  assert.equal(f.session.owns(next), true);
  assert.equal(f.session.renderOptions.includeAudio, false);
  assert.deepEqual(f.tracks.map(track => track.stops), [1, 1, 0]);
  f.session.release(next);
  assert.deepEqual(f.tracks.map(track => track.stops), [1, 1, 1]);
});

test('capture holds are idempotent, token-owned and resume only their paused recorder', () => {
  const f = fixture(), token = f.session.begin();
  f.session.createSurface('9:16', 720);
  const recorder = f.session.capture(token, {mime:'video/webm'}, 720, f.audio, {});
  let pauses = 0, resumes = 0;
  Object.assign(recorder, {state:'inactive',
    pause() {pauses++; this.state = 'paused';}, resume() {resumes++; this.state = 'recording';}});
  assert.equal(f.session.pauseCapture(token), false);
  assert.equal(f.session.resumeCapture(token), false);
  recorder.state = 'recording';
  assert.equal(f.session.pauseCapture(token), true);
  assert.equal(f.session.pauseCapture(token), true);
  assert.equal(pauses, 1);
  assert.equal(f.session.resumeCapture(token - 1), false);
  assert.equal(f.session.resumeCapture(token), true);
  assert.equal(f.session.resumeCapture(token), false);
  assert.equal(resumes, 1);
  recorder.state = 'paused';
  assert.equal(f.session.resumeCapture(token), false, 'an unowned pause cannot be resumed');
  f.session.release(token);
  assert.equal(f.session.pauseCapture(token), false);
  assert.equal(f.session.resumeCapture(token), false);
});

test('reentrant pause or resume cannot assign a hold to a replacement recorder', () => {
  for (const operation of ['pause', 'resume']) {
    const f = fixture(), oldToken = f.session.begin();
    f.session.createSurface('9:16', 720);
    const old = f.session.capture(oldToken, {mime:'video/webm'}, 720, f.audio, {});
    let fresh, token;
    const replace = () => {
      f.session.release(oldToken); token = f.session.begin(); f.session.createSurface('9:16', 720);
      fresh = f.session.capture(token, {mime:'video/webm'}, 720, f.audio, {});
      Object.assign(fresh, {state:'recording', pause() {this.state='paused';}, resume() {this.state='recording';}});
    };
    Object.assign(old, {state:'recording', pause() {this.state='paused';}, resume() {this.state='recording';}});
    if (operation === 'resume') assert.equal(f.session.pauseCapture(oldToken), true);
    old[operation] = replace;
    assert.equal(f.session[operation + 'Capture'](oldToken), false);
    assert.equal(f.session.recorder, fresh);
    assert.equal(f.session.resumeCapture(token), false);
    assert.equal(f.session.pauseCapture(token), true);
    assert.equal(f.session.resumeCapture(token), true);
    f.session.release(token);
  }
});

test('caption rendering choice is copied per request and reset without stale-release leakage', () => {
  const f = fixture(), options = { includeCaptions: false }, first = f.session.begin(options);
  options.includeCaptions = true;
  assert.equal(f.session.renderOptions.includeCaptions, false);
  assert.ok(Object.isFrozen(f.session.renderOptions));
  f.session.release(first);
  assert.equal(f.session.renderOptions.includeCaptions, true);
  const second = f.session.begin();
  f.session.release(first);
  assert.equal(f.session.request, second);
  assert.equal(f.session.renderOptions.includeCaptions, true);
});

test('audio omission adds zero tracks without reading audio source and retains source ownership', () => {
  for (const includeAudio of [true,false]) {
    const f=fixture(), source={stops:0,clones:0,stop(){this.stops++;},clone(){this.clones++;return {stop(){source.cloneStops=(source.cloneStops||0)+1;}};}};
    let reads=0;
    const audio={get getAudioTracks(){reads++;if(!includeAudio)throw new Error('off must never read audio');return ()=>[source];}};
    const options={includeAudio,includeCaptions:false}, token=f.session.begin(options);options.includeAudio=!includeAudio;
    f.session.createSurface('9:16',720);
    const recorder=f.session.capture(token,{mime:'video/webm'},720,audio,{onError(){},onStop(){}});
    assert.equal(recorder.stream.getTracks().length,includeAudio?2:1);
    assert.equal(reads,includeAudio?1:0);assert.equal(source.clones,includeAudio?1:0);
    assert.equal(f.session.renderOptions.includeCaptions,false);
    f.session.release(token);
    assert.equal(source.stops,0);assert.equal(source.cloneStops||0,includeAudio?1:0);
    assert.equal(f.tracks[0].stops,1);assert.equal(f.session.renderOptions.includeAudio,true);
  }
});

test('video-only recorder failure still releases video tracks and resets both request options',()=>{
  const f=fixture({failRecorder:true}),token=f.session.begin({includeAudio:false,includeCaptions:false});
  f.session.createSurface('9:16',720);
  assert.throws(()=>f.session.capture(token,{mime:'video/webm'},720,null,{}),/recorder construction/);
  f.session.release(token);assert.equal(f.tracks.length,1);assert.equal(f.tracks[0].stops,1);
  assert.deepEqual(f.session.renderOptions,{includeAudio:true,includeCaptions:true});
});

test('unavailable export surfaces fail before capture and permit an explicit healthy retry', () => {
  for (const failure of ['null', 'lost', 'before-capture']) {
    let invalid = failure === 'null', lost = failure === 'lost';
    const counts = {captures:0, recorders:0, audioReads:0, clones:0, stops:0, releases:0};
    const context = {isContextLost: () => lost};
    const track = () => ({stop() { counts.stops++; }});
    const session = createVideoExport({
      createCanvas: () => ({
        getContext: () => invalid ? null : context,
        captureStream() {
          counts.captures++;
          const tracks = [track()];
          return {getTracks: () => tracks, addTrack: item => tracks.push(item)};
        },
      }),
      createRecorder: () => { counts.recorders++; return {}; },
      onRelease: () => counts.releases++,
    });
    const audio = {getAudioTracks() {
      counts.audioReads++;
      return [{clone() { counts.clones++; return track(); }}];
    }};
    const token = session.begin(), capture = () => session.capture(token, {mime:'video/webm'}, 720, audio, {});
    if (failure === 'before-capture') {
      session.createSurface('9:16', 720); lost = true;
      assert.throws(capture, /context unavailable/);
    } else assert.throws(() => session.createSurface('9:16', 720), /context unavailable/);
    assert.deepEqual(counts, {captures:0,recorders:0,audioReads:0,clones:0,stops:0,releases:0});
    session.release(token); session.release(token);
    assert.equal(counts.releases, 1);
    assert.equal(session.canvas, null); assert.equal(session.context, null); assert.equal(session.recorder, null);

    invalid = lost = false;
    const retry = session.begin();
    session.createSurface('9:16', 720);
    const recorder = session.capture(retry, {mime:'video/webm'}, 720, audio, {});
    session.release(token);
    assert.equal(session.recorder, recorder, 'the old release cannot clear the retry');
    session.release(retry);
    assert.deepEqual(counts, {captures:1,recorders:1,audioReads:1,clones:1,stops:2,releases:2});
  }
});
