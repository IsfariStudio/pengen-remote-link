import init, { connect, new_key } from './pengen_web.js';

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
    show(pc.name, 'Connected through a relay. Seeing and controlling the screen is not available yet.', { connected: true });
    $('disconnect').onclick = () => pc.disconnect();
    await pc.closed();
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
    await init();
    $('name').value = localStorage.getItem('name') ?? (/iPhone|iPad|Android/.exec(navigator.userAgent)?.[0] ?? 'Browser');
    ask('Enter the password you set on the computer.');
  }
} catch (err) {
  show('This browser cannot open Pengen Remote', String(err));
}
