import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const scripts = [
  ['scripts/serve.mjs', /PORT must be an integer/],
  ['qa/browser.mjs', /Usage: node qa\/browser\.mjs --chrome/],
  ['qa/export-calibration.mjs', /Usage: node qa\/export-calibration\.mjs/],
  ['qa/export-matrix.mjs', /Usage: node qa\/export-matrix\.mjs/],
];

function run(args) {
  // Invalid arguments exercise startup without opening a port or running FFmpeg.
  return spawnSync(process.execPath, args, {
    env: { ...process.env, PORT: '0' }, encoding: 'utf8', timeout: 10000,
  });
}

test('preview and QA scripts start through a linked checkout path', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'moment-entry-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const linked = join(temp, '편집 #1');
  await symlink(root, linked, 'junction');
  for (const [file, usage] of scripts) {
    const result = run([join(linked, file)]);
    assert.equal(result.status, 1, file + ': ' + result.stderr);
    assert.match(result.stderr, usage);
  }
});

test('importing preview and QA scripts has no CLI side effects', () => {
  const imports = scripts.map(([file]) => `import ${JSON.stringify(pathToFileURL(join(root, file)).href)};`);
  const result = run(['--input-type=module', '--eval', imports.join('\n'), 'not-a-script']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, '');
});
