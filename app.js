import init, { connect, new_key } from './pengen_web.js?6a1e0212';
import { keyboard, trackpad } from './control.js?6a1e0212';
import { Stage } from './stage.js?6a1e0212';

// iroh writes relay names with a final dot (iroh.link./relay). Safari rejects the certificate for those.
const undot = (url) => String(url).replace(/^(\w+:\/\/[^/:?#]+)\.(?=[/:?#]|$)/, '$1');
const { WebSocket: Socket, fetch: load } = window;
window.WebSocket = class extends Socket {
  constructor(url, protocols) {
    super(undot(url), protocols);
  }
};
window.fetch = (request, options) => {
  const url = request.url ?? String(request);
  const fixed = undot(url);
  return load(fixed === url ? request : request instanceof Request ? new Request(fixed, request) : fixed, options);
};

// Shown on the computer, so its owner recognises this device.
const deviceName = /iPhone|iPad|Android|Windows|Macintosh/.exec(navigator.userAgent)?.[0].replace('Macintosh', 'Mac') ?? 'Browser';

const $ = (id) => document.getElementById(id);
// The part after # never leaves the browser, so the host of this page does not learn which computer it is.
const computer = location.hash.slice(1);

function show(title, text, { form = false } = {}) {
  $('title').textContent = title;
  $('text').textContent = text;
  $('form').hidden = !form;
}

const wait = (ms) => new Promise((done) => setTimeout(done, ms));

// Turns the computer's messages into pictures on the canvas. One per path, because a path starts with a complete picture.
// Message: length (4 bytes), size of the decoder setup (1 byte, 0 if none), setup, video. Instead of the size, 253 and an
// index come before a frame of another display, 254 before information as JSON, 255 before a text.
class Player {
  // `restart` asks the computer for a new start of the picture.
  constructor(confirm, restart, onText, onInfo) {
    this.confirm = confirm;
    this.restart = restart;
    this.onText = onText;
    this.onInfo = onInfo;
    this.failures = 0;
    this.parts = [];
    this.size = 0;
    this.time = 0;
    this.decoders = [];
  }

  open(index) {
    return new VideoDecoder({
      output: (frame) => {
        stage.draw(index, frame);
        frame.close();
        stats.frames[index] = (stats.frames[index] ?? 0) + 1;
        $('notice').textContent = '';
        this.failures = 0;
      },
      // Happens now and then in Safari. A new start repairs it, unless this browser cannot show the video at all.
      error: (e) => {
        if (++this.failures > 3) return this.onText(`This browser could not show the picture: ${e.message}`);
        this.close();
        this.restart();
      },
    });
  }

  push(bytes) {
    this.parts.push(bytes);
    this.size += bytes.length;
    stats.bytes += bytes.length;
    let message;
    while ((message = this.take())) this.show(message);
  }

  take() {
    if (this.size < 4) return;
    if (this.parts[0].length < 4) this.join();
    const [a, b, c, d] = this.parts[0];
    const end = 4 + ((a << 24) | (b << 16) | (c << 8) | d);
    if (this.size < end) return;
    this.join();
    const all = this.parts[0];
    this.parts = [all.subarray(end)];
    this.size -= end;
    return all.subarray(4, end);
  }

  join() {
    if (this.parts.length === 1) return;
    const all = new Uint8Array(this.size);
    let at = 0;
    for (const p of this.parts) {
      all.set(p, at);
      at += p.length;
    }
    this.parts = [all];
  }

  show(message, index = 0) {
    const setup = message[0];
    if (setup === 253) return this.show(message.subarray(2), message[1]);
    if (setup === 254) {
      const info = JSON.parse(new TextDecoder().decode(message.subarray(1)));
      // The frames after this one belong to a new choice of displays.
      if (info.displays) this.close();
      return this.onInfo(info);
    }
    if (setup === 255) return this.onText(new TextDecoder().decode(message.subarray(1)));
    // Confirmed on arrival and not once shown: some decoders hold a picture back until the next one comes.
    this.confirm(index);
    if (setup && !this.decoders[index]) this.decoders[index] = this.open(index);
    const decoder = this.decoders[index];
    if (!decoder || decoder.state === 'closed') return;
    if (setup) {
      // Safari's decoder fails without the size.
      const codedWidth = (message[1] << 8) | message[2];
      const codedHeight = (message[3] << 8) | message[4];
      const description = message.slice(5, 1 + setup);
      const codec = 'avc1.' + [...description.subarray(1, 4)].map((b) => b.toString(16).padStart(2, '0')).join('');
      decoder.configure({ codec, codedWidth, codedHeight, description, optimizeForLatency: true });
    }
    decoder.decode(new EncodedVideoChunk({ type: setup ? 'key' : 'delta', timestamp: this.time++, data: message.subarray(1 + setup) }));
  }

  close() {
    for (const d of this.decoders) if (d && d.state !== 'closed') d.close();
    this.decoders = [];
  }
}

const stats = { frames: [], bytes: 0 };
const stage = new Stage($('area'), $('stage'));

// One attempt at a path over the local network, with the picture on it. Ends when the path does.
async function direct(pc, onOpen, onDelay, onText, onInfo) {
  const rtc = new RTCPeerConnection();
  let player;
  try {
    const channel = rtc.createDataChannel('main');
    channel.binaryType = 'arraybuffer';
    const lost = new Promise((done) => {
      channel.onclose = done;
      rtc.onconnectionstatechange = () => /failed|closed|disconnected/.test(rtc.connectionState) && done();
    });
    const open = new Promise((done) => (channel.onopen = () => done(true)));
    await rtc.setLocalDescription();
    // The computer needs none of our addresses: this side makes the first contact.
    await rtc.setRemoteDescription({ type: 'answer', sdp: await pc.direct(rtc.localDescription.sdp) });
    if (!(await Promise.race([open, lost, wait(8000)]))) return;
    let sent = 0;
    let answered = performance.now();
    const send = (data) => channel.readyState === 'open' && channel.send(data);
    player = new Player((index) => send(new Uint8Array([index])), () => send('watch'), onText, onInfo);
    channel.onmessage = ({ data }) => {
      answered = performance.now();
      if (typeof data === 'string') onDelay(Math.round(answered - sent));
      else player.push(new Uint8Array(data));
    };
    let ended = false;
    lost.then(() => (ended = true));
    onOpen(send);
    channel.send('watch');
    while (!ended && performance.now() - answered < 10000) {
      sent = performance.now();
      channel.send('ping');
      await Promise.race([lost, wait(2000)]);
      // A page in the background sleeps. That time does not count as silence.
      if (performance.now() - sent > 5000) answered = performance.now();
    }
  } finally {
    player?.close();
    rtc.close();
  }
}

// The picture through the relay, until stopped.
async function relayed(pc, restart, onText, onInfo) {
  const video = await pc.watch();
  const player = new Player((index) => video.confirm(index), restart, onText, onInfo);
  let stopped = false;
  (async () => {
    let bytes;
    while (!stopped && (bytes = await video.read())) if (!stopped) player.push(bytes);
  })();
  const stop = () => {
    stopped = true;
    player.close();
    video.stop();
  };
  return { stop, send: (text) => video.send(text) };
}

// Everything the viewer does, on whichever path is open. Returns what to do with news from the computer.
function controls(link) {
  const send = (command) => link.send?.(JSON.stringify(command));
  let wanted; // ids of the chosen displays, kept when the path changes
  const area = $('area');
  const keys = keyboard($('field'), $('keys'), {
    send,
    onOpen(open) {
      // A computer has these keys itself.
      document.body.classList.toggle('typing', open && navigator.maxTouchPoints > 0);
      $('keyboard').setAttribute('aria-pressed', open);
      if (open) $('keyboard').classList.remove('wanted');
    },
  });
  trackpad(area, {
    send(command) {
      if (command.move) keys.setHere(false);
      if (command.button) {
        $('hint').textContent = '';
        localStorage.setItem('knows', '1');
      }
      send(command);
    },
    scale: () => stage.scale,
    zoom: (factor, x, y) => stage.zoom(factor, x, y),
    onTap: () => keys.tapped(),
  });
  $('keyboard').onclick = () => keys.toggle();

  const choose = (all, shown) => {
    const names = all.map((d, i) => [String(i + 1), `Screen ${i + 1}`, [d.id]]);
    if (all.length > 1) names.push(['All', 'All screens', all.map((d) => d.id)]);
    $('displays').hidden = all.length < 2;
    $('displays').replaceChildren(
      ...names.map(([text, label, ids]) => {
        const b = document.createElement('button');
        b.textContent = text;
        b.setAttribute('aria-label', label);
        b.setAttribute('aria-pressed', String(ids) === String(shown));
        b.onclick = () => send({ show: (wanted = ids) });
        return b;
      }),
    );
  };

  return (info) => {
    if (info.displays) {
      const { all, shown } = info.displays;
      const still = wanted?.filter((id) => all.some((d) => d.id === id));
      if (still?.length && String(still) !== String(shown)) return send({ show: still });
      choose(all, shown);
      stage.show(shown.map((id) => all.find((d) => d.id === id)));
    }
    if ('control' in info) {
      $('keyboard').hidden = !info.control;
      const help = 'Your finger moves the pointer, tap to click. Two fingers scroll, and tap for a right click. Hold, then move to drag. Pinch to zoom.';
      $('hint').textContent = !info.control ? 'Only viewing. To control this computer, allow it in Pengen Remote on the computer.' : localStorage.getItem('knows') ? '' : help;
      if (info.control && !navigator.maxTouchPoints) $('field').focus();
    }
    if (info.pointer) stage.follow(...info.pointer);
    if ('text_here' in info) keys.setHere(info.text_here);
    if ('typing' in info) $('keyboard').classList.toggle('wanted', keys.typing(info.typing));
  };
}

// The keyboard of a phone covers the page instead of making it smaller.
const fit = () => {
  const { height, offsetTop } = window.visualViewport;
  $('viewer').style.height = `${height}px`;
  $('viewer').style.top = `${offsetTop}px`;
};
window.visualViewport?.addEventListener('resize', fit);
window.visualViewport?.addEventListener('scroll', fit);

const link = {};
const onInfo = controls(link);

async function view(pc, isOver) {
  const onText = (text) => ($('notice').textContent = text);
  let path = 'Connecting…';
  let delay = '';
  const start = performance.now();
  let since = start;
  const timer = setInterval(() => {
    const now = performance.now();
    const seconds = (now - since) / 1000;
    since = now;
    const frames = stats.frames.map((n) => Math.round((n ?? 0) / seconds)).join(' + ') || 0;
    const megabits = ((stats.bytes * 8) / 1e6 / seconds).toFixed(1);
    stats.frames = stats.frames.map(() => 0);
    stats.bytes = 0;
    // Versions before 0.3.0 do not answer when asked for the picture.
    if (!stage.drawn && now - start > 20000 && !$('notice').textContent) onText('No picture yet. Check that Pengen Remote on the computer is version 0.3.0 or later.');
    $('stats').textContent = `${path}${delay} · ${frames} fps · ${megabits} Mbit/s · ${stage.size}`;
  }, 1000);
  let stopRelay;
  const startRelay = async () => {
    if (stopRelay || isOver()) return;
    path = 'Internet, through a relay';
    delay = '';
    let wanted = true;
    link.send = undefined;
    stopRelay = () => (wanted = false);
    const restart = () => {
      stopRelay?.();
      stopRelay = undefined;
      startRelay();
    };
    const { stop, send } = await relayed(pc, restart, onText, onInfo).catch(() => ({ stop() {} }));
    // The local network may have taken over in the meantime.
    if (wanted) {
      stopRelay = stop;
      link.send = send;
    } else stop();
  };
  while (!isOver()) {
    // The local network usually answers within a second. Until then nothing is spent on mobile data.
    const late = setTimeout(startRelay, stopRelay ? 0 : 3000);
    const onOpen = (send) => {
      link.send = send;
      clearTimeout(late);
      stopRelay?.();
      stopRelay = undefined;
      onText('');
      path = 'Local network';
    };
    await direct(pc, onOpen, (ms) => (delay = ` ${ms} ms`), onText, onInfo).catch(() => {});
    clearTimeout(late);
    await startRelay();
    await wait(15000);
  }
  stopRelay?.();
  clearInterval(timer);
}

const ask = (text) => show('Connect to your computer', text, { form: true });

// Only recognises this browser. Without the password it opens nothing.
function key() {
  let k = localStorage.getItem('key');
  if (!k) localStorage.setItem('key', (k = new_key()));
  return k;
}

$('form').onsubmit = async (e) => {
  e.preventDefault();
  $('error').textContent = '';
  $('submit').disabled = true;
  $('text').textContent = 'Looking for the computer…';
  try {
    const pc = await connect(key(), computer, deviceName, $('password').value, () => {
      $('text').textContent = 'Checking. If this is the first time, approve this device on the computer.';
    });
    $('password').value = '';
    document.title = pc.name;
    document.body.classList.add('viewing');
    stage.reset();
    $('notice').textContent = window.VideoDecoder ? '' : 'This browser is too old to show the screen. An iPhone needs iOS 16.4 or later.';
    $('disconnect').onclick = () => pc.disconnect();
    let over = false;
    if (window.VideoDecoder) view(pc, () => over);
    await pc.closed();
    over = true;
    link.send = undefined;
    $('field').blur();
    document.body.classList.remove('viewing', 'typing');
    ask('Disconnected.');
  } catch (err) {
    ask('Enter the password you set on the computer.');
    $('error').textContent = String(err);
  }
  $('submit').disabled = false;
};

window.onhashchange = () => location.reload();

try {
  if (!/^[0-9a-f]{64}$/.test(computer)) {
    show('Open the full link', 'Scan the QR code or copy the link from Pengen Remote on your computer.');
  } else {
    await init({ module_or_path: 'pengen_web_bg.wasm?6a1e0212' });
    ask('Enter the password you set on the computer.');
  }
} catch (err) {
  show('This browser cannot open Pengen Remote', String(err));
}
