// Fingers and keyboard. Draws nothing and knows nothing about the connection: it calls `send` with commands.

const TAP = 250; // ms
const HOLD = 400; // ms
const STILL = 8; // px a finger may shift during a tap
// iOS opens the keyboard only while a tap is being handled, others also a little later.
const opensLater = !('GestureEvent' in window);

// `scale` returns how many px on this device one point of the computer takes, `zoom(factor, x, y)` changes it.
export function trackpad(area, { send, scale, zoom, onTap }) {
  const fingers = new Map();
  let mode = ''; // tap, move, drag, two, scroll, pinch, done
  let began = 0;
  let last = 0;
  let hold;
  let start; // two fingers: their distance and middle
  let tapped = false;
  let moved = [0, 0];
  let scrolled = [0, 0];
  let frame = 0;

  // At most one message per picture on this device, and always before the click that follows.
  const flush = () => {
    cancelAnimationFrame(frame);
    frame = 0;
    if (moved[0] || moved[1]) send({ move: moved });
    if (scrolled[0] || scrolled[1]) send({ scroll: scrolled });
    moved = [0, 0];
    scrolled = [0, 0];
  };
  const add = (sum, dx, dy) => {
    sum[0] += dx;
    sum[1] += dy;
    frame ||= requestAnimationFrame(flush);
  };
  const button = (name, down) => {
    flush();
    send({ button: [name, down] });
  };
  const click = (name) => {
    button(name, true);
    button(name, false);
  };
  const two = () => {
    const [a, b] = [...fingers.values()];
    return { distance: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  };

  area.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    if (e.pointerType === 'mouse' && e.button === 2) return click('right');
    area.setPointerCapture(e.pointerId);
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (fingers.size === 1) {
      mode = 'tap';
      began = last = e.timeStamp;
      start = { x: e.clientX, y: e.clientY };
      hold = setTimeout(() => {
        if (mode !== 'tap') return;
        mode = 'drag';
        button('left', true);
        navigator.vibrate?.(10);
      }, HOLD);
    } else if (mode !== 'drag') {
      clearTimeout(hold);
      mode = fingers.size === 2 && mode !== 'done' ? 'two' : 'done';
      if (mode === 'two') start = two();
    }
  });

  area.addEventListener('pointermove', (e) => {
    const finger = fingers.get(e.pointerId);
    if (!finger) return;
    const dx = e.clientX - finger.x;
    const dy = e.clientY - finger.y;
    if (mode === 'tap') {
      // The way so far is not lost, it counts as soon as this turns out to be no tap.
      if (Math.hypot(e.clientX - start.x, e.clientY - start.y) < STILL) return;
      clearTimeout(hold);
      mode = 'move';
    }
    finger.x = e.clientX;
    finger.y = e.clientY;
    if (mode === 'move' || mode === 'drag') {
      // Like a trackpad: exact when slow, far when fast.
      const speed = Math.hypot(dx, dy) / Math.max(e.timeStamp - last, 1);
      const gain = 1 + (Math.max(1.5 / scale(), 1) - 1) * Math.min(speed / 0.8, 1);
      last = e.timeStamp;
      add(moved, dx * gain, dy * gain);
    } else if (mode === 'two') {
      const now = two();
      const spread = Math.abs(now.distance - start.distance);
      const way = Math.hypot(now.x - start.x, now.y - start.y);
      if (Math.max(spread, way) > STILL) {
        mode = spread > way ? 'pinch' : 'scroll';
        start = now;
      }
    } else if (mode === 'scroll') {
      const now = two();
      const gain = 1.5 / Math.max(scale(), 0.5);
      add(scrolled, (now.x - start.x) * gain, (now.y - start.y) * gain);
      start = now;
    } else if (mode === 'pinch') {
      const now = two();
      zoom(now.distance / start.distance, now.x, now.y);
      start = now;
    }
  });

  const up = (e) => {
    if (!fingers.delete(e.pointerId)) return;
    clearTimeout(hold);
    const quick = e.type === 'pointerup' && e.timeStamp - began < TAP;
    if (mode === 'drag') button('left', false);
    else if (mode === 'tap' && e.type === 'pointerup') {
      click('left');
      tapped = true;
    } else if (mode === 'two' && quick) click('right');
    // A finger that stays down after the others must not start to move the pointer.
    mode = fingers.size ? 'done' : '';
    flush();
  };
  area.addEventListener('pointerup', up);
  area.addEventListener('pointercancel', up);

  // Keeps the browser from zooming, selecting and closing the keyboard.
  area.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false });
  area.addEventListener('contextmenu', (e) => e.preventDefault());
  // Comes right after pointerup, and is where iOS allows the keyboard to open.
  area.addEventListener('touchend', () => {
    if (tapped) onTap();
    tapped = false;
  });
  area.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      add(scrolled, -e.deltaX, -e.deltaY);
    },
    { passive: false },
  );
}

const NAMED = /^(Escape|Tab|Enter|Backspace|Delete|Home|End|PageUp|PageDown|Arrow(Left|Right|Up|Down))$/;
// A phone reports a deletion only if there is something to delete.
const FILL = '\u00a0'.repeat(20);

// What changed in the field, as keys to press on the computer.
export function difference(before, after) {
  const [a, b] = [Array.from(before), Array.from(after)];
  let same = 0;
  while (same < a.length && a[same] === b[same]) same++;
  return { deleted: a.length - same, text: b.slice(same).join('') };
}

// `field` is an invisible text field, `keys` holds a button for each key that a phone does not have.
export function keyboard(field, keys, { send, onOpen }) {
  let before = '';
  let byItself = false;
  let here = false;
  const held = new Set();

  const reset = () => {
    field.value = before = FILL;
    field.setSelectionRange(FILL.length, FILL.length);
  };
  const release = () => {
    held.clear();
    for (const b of keys.querySelectorAll('[aria-pressed]')) b.setAttribute('aria-pressed', false);
  };
  const press = (key, modifiers = [...held]) => {
    send({ key: [key, modifiers] });
    release();
  };
  const open = (auto) => {
    byItself = auto;
    field.focus({ preventScroll: true });
  };

  field.addEventListener('focus', () => {
    reset();
    onOpen(true);
  });
  field.addEventListener('blur', () => {
    release();
    onOpen(false);
  });
  field.addEventListener('input', (e) => {
    const { deleted, text } = difference(before, field.value);
    before = field.value;
    for (let i = 0; i < deleted; i++) press('Backspace', i ? [] : undefined);
    if (held.size && text) press(text === '\n' ? 'Enter' : text);
    else if (text) send({ text });
    // Not while the phone still changes the word.
    if (!e.isComposing && (before.length > 500 || before.length < FILL.length || before.endsWith('\n'))) reset();
  });
  // Real keyboards. Phones report most keys only as input.
  field.addEventListener('keydown', (e) => {
    const modifiers = [e.shiftKey && 'shift', e.ctrlKey && 'control', e.altKey && 'alt', e.metaKey && 'meta'].filter(Boolean);
    const shortcut = (e.ctrlKey || e.metaKey) && e.key.length === 1;
    if (e.isComposing || !(shortcut || (NAMED.test(e.key) && !(e.key === 'Backspace' && !modifiers.length)))) return;
    e.preventDefault();
    press(e.key, [...new Set([...held, ...modifiers])]);
  });

  // The field must keep the focus, or the keyboard would close.
  keys.addEventListener('pointerdown', (e) => e.preventDefault());
  keys.addEventListener('mousedown', (e) => e.preventDefault());
  keys.addEventListener('click', (e) => {
    const { key, hold } = e.target.dataset;
    if (key) press(key);
    if (!hold) return;
    const on = !held.delete(hold);
    if (on) held.add(hold);
    e.target.setAttribute('aria-pressed', on);
  });

  const isOpen = () => document.activeElement === field;
  return {
    toggle: () => (isOpen() ? field.blur() : open(false)),
    close: () => field.blur(),
    // Whether the pointer is on a place for text. Unknown again as soon as it moves.
    setHere: (text) => (here = text),
    tapped: () => here && !isOpen() && open(true),
    // Returns whether the keyboard is wanted but could not be opened.
    typing(on) {
      if (on && !isOpen()) {
        if (!opensLater) return true;
        open(true);
      } else if (!on && isOpen() && byItself) field.blur();
      return false;
    },
  };
}
