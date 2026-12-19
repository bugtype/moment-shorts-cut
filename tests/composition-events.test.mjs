import test from 'node:test';
import assert from 'node:assert/strict';
import {bindComposition} from '../dist/composition-events.mjs';

test('real EventTarget composition subscriptions replace only the editor owner and can be retired', () => {
  const root = new EventTarget(), input = new EventTarget(), calls = [];
  root.addEventListener('compositionstart', () => calls.push('other listener'));
  const bind = (target, name) => bindComposition(target,
    event => calls.push([name, event.type]), event => calls.push([name, event.type]));
  bind(root, 'old');
  bind(input, 'input');
  bind(root, 'new');
  root.dispatchEvent(new Event('compositionstart'));
  input.dispatchEvent(new Event('compositionstart'));
  root.dispatchEvent(new Event('compositionend'));
  bindComposition(root);
  root.dispatchEvent(new Event('compositionstart'));
  root.dispatchEvent(new Event('compositionend'));
  input.dispatchEvent(new Event('compositionend'));
  assert.deepEqual(calls, ['other listener', ['new', 'compositionstart'], ['input', 'compositionstart'],
    ['new', 'compositionend'], 'other listener', ['input', 'compositionend']]);
});
