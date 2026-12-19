import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

for (const kind of ['range', 'shift', 'speaker', 'split', 'replace', 'keywords', 'overlap']) {
  test(`caption ${kind} dialogs release retired project and media`, () => {
    const fixture = fileURLToPath(new URL('./fixtures/caption-dialog-retention.mjs', import.meta.url));
    const runs = JSON.parse(execFileSync(process.execPath, ['--expose-gc', fixture, kind],
      {encoding:'utf8', timeout:30000}));
    for (const {mode, retained, file, history, future} of runs) {
      const active = mode === 'active';
      assert.deepEqual(retained, [active, active, active], mode);
      assert.equal(file, active ? 'previous.mp4' : 'next.mp4');
      assert.equal(history, 0);
      assert.equal(future, 0);
    }
  });
}
