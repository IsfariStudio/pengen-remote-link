import init, { connect, new_key } from './pengen_web.js?43c9c5db';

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

const $ = (id) => document.getElementById(id);
// The part after # never leaves the browser, so the host of this page does not learn which computer it is.
const computer = location.hash.slice(1);

function show(title, text, { form = false, connected = false } = {}) {
  $('title').textContent = title;
  $('text').textContent = text;
  $('form').hidden = !form;
  $('disconnect').hidden = !connected;
}

const wait = (ms) => new Promise((done) => setTimeout(done, ms));

// One attempt at a path over the local network. Reports each round trip, and ends when the path does.
async function direct(pc, onPath) {
  const rtc = new RTCPeerConnection();
  try {
    const channel = rtc.createDataChannel('main');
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
    channel.onmessage = () => {
      answered = performance.now();
      onPath(Math.round(answered - sent));
    };
    let ended = false;
    lost.then(() => (ended = true));
    while (!ended && performance.now() - answered < 10000) {
      sent = performance.now();
      channel.send('ping');
      await Promise.race([lost, wait(2000)]);
      // A page in the background sleeps. That time does not count as silence.
      if (performance.now() - sent > 5000) answered = performance.now();
    }
  } finally {
    rtc.close();
  }
}

async function followPath(pc, isOver) {
  const say = (text) => isOver() || ($('text').textContent = `${text} Seeing and controlling the screen is not available yet.`);
  while (!isOver()) {
    say('Connected over the internet, through a relay.');
    // Fails on other networks, and on computers with an older version. The relay keeps working.
    await direct(pc, (ms) => say(`Connected over your local network (${ms} ms).`)).catch(() => {});
    await wait(5000);
  }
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
  const name = $('name').value.trim();
  $('error').textContent = '';
  $('submit').disabled = true;
  $('text').textContent = 'Looking for the computer…';
  try {
    localStorage.setItem('name', name);
    const pc = await connect(key(), computer, name, $('password').value, () => {
      $('text').textContent = 'Checking. If this is the first time, approve this device on the computer.';
    });
    $('password').value = '';
    show(pc.name, '', { connected: true });
    $('disconnect').onclick = () => pc.disconnect();
    let over = false;
    followPath(pc, () => over);
    await pc.closed();
    over = true;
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
    await init({ module_or_path: 'pengen_web_bg.wasm?43c9c5db' });
    $('name').value = localStorage.getItem('name') ?? (/iPhone|iPad|Android/.exec(navigator.userAgent)?.[0] ?? 'Browser');
    ask('Enter the password you set on the computer.');
  }
} catch (err) {
  show('This browser cannot open Pengen Remote', String(err));
}
