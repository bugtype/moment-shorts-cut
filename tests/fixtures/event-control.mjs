// Give standalone DOM doubles real listener registration and dispatch.
// Expose callbacks to tests that explicitly replay a retired binding.
export class EventControl extends EventTarget {
  constructor(fields = {}) {
    super();
    Object.defineProperties(this, Object.getOwnPropertyDescriptors(fields));
  }
  addEventListener(name, listener, options) {
    super.addEventListener(name, listener, options);
    if (name === 'compositionstart' || name === 'compositionend') this['on' + name] = listener;
  }
  removeEventListener(name, listener, options) {
    super.removeEventListener(name, listener, options);
    if (this['on' + name] === listener) this['on' + name] = null;
  }
}
