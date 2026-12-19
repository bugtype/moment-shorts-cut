import test from 'node:test';
import assert from 'node:assert/strict';
import {bindComposition, trackComposition} from '../dist/composition-events.mjs';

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

test('a late composition end cannot unlock another field in a dialog', () => {
  const first = new EventTarget(), last = new EventTarget();
  let current = true;
  const composing = trackComposition([first, last], () => current);
  assert.equal(composing(), false);
  first.dispatchEvent(new Event('compositionstart'));
  last.dispatchEvent(new Event('compositionstart'));
  first.dispatchEvent(new Event('compositionend'));
  assert.equal(composing(), true);
  last.dispatchEvent(new Event('compositionend'));
  assert.equal(composing(), false);
  assert.equal(composing({isComposing:true}), true);
  assert.equal(composing({keyCode:229}), true);
  current = false;
  first.dispatchEvent(new Event('compositionstart'));
  assert.equal(composing(), false);
});
