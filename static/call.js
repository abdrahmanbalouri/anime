import { stageMotion } from './stage.js';
import { createAudio, waveformRenderer } from './audio.js';
import { live2dStage } from './live2d.js';
import { referenceStage } from './reference.js';
import { talkingFaceStream } from './talking-face.js';

const get = id => document.getElementById(id);
const ui = {
  room: get('room'), stage: get('stage'), connection: get('connection'), phase: get('phase'),
  phaseText: get('phase-text'), timer: get('timer'), name: get('character-name'),
  affiliation: get('affiliation'), caption: get('caption'), characters: get('character-list'),
  signal: get('signal-label'), talk: get('talk'), talkLabel: get('talk-label'), mute: get('mute'),
  end: get('end'), empty: get('empty'), messages: get('messages'), model: get('model'),
  composer: get('composer'), message: get('message'), send: get('send'),
  hint: get('hint'), notice: get('notice'),
  transcript: get('transcript'), transcriptToggle: get('transcript-toggle'),
  backdrop: get('portrait-backdrop'), artwork: get('artwork-prompt'), artworkPath: get('artwork-path'),
  artworkMessage: get('artwork-message'), checkArtwork: get('check-artwork'),
};
const audio = createAudio();
const motion = stageMotion(ui.stage);
const drawWaveform = waveformRenderer(get('waveform'));
const live2d = live2dStage(ui.stage, get('live2d'));
const talkingFace = talkingFaceStream();
const reference = referenceStage(get('reference-stage'), get('align-face'), notice, talkingFace);
const characters = new Map();
const labels = {
  standby: 'Standby', connecting: 'Connecting', ready: 'Connected', muted: 'Mic muted',
  listening: 'Listening', transcribing: 'Transcribing', thinking: 'Thinking', speaking: 'Speaking',
};

let character;
let socket;
let started = 0;
let clock;
let idleStatus = 'Ready to call';
let muted = false;
let micStream;
let micRequest;
let capture;
let turn = 0;
let generating = false;
let transcribing = false;
let sttReady = false;
let playing = false;
let queue = [];
let emotion = 'neutral';
let replyText;
let artworkRevision = 0;

function connected() {
  return started > 0 && socket?.readyState === WebSocket.OPEN;
}

function send(message) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}

function notice(text = '') {
  ui.notice.textContent = text;
  ui.notice.hidden = !text;
  ui.hint.hidden = !!text;
}

function setEmotion(value) {
  emotion = value;
  ui.stage.dataset.emotion = value;
}

function refresh() {
  const active = connected();
  let phase = 'standby';
  if (socket && !active) phase = 'connecting';
  if (active) {
    if (capture) phase = capture.released ? 'transcribing' : 'listening';
    else if (transcribing) phase = 'transcribing';
    else if (playing) phase = 'speaking';
    else if (generating) phase = 'thinking';
    else phase = muted ? 'muted' : 'ready';
  }
  if (ui.phase.dataset.phase !== phase) {
    ui.phase.dataset.phase = phase;
    ui.phaseText.textContent = labels[phase];
  }
  ui.connection.parentElement.dataset.status = idleStatus === 'Ready to call' ? '' : 'closed';
  ui.connection.textContent = active ? 'Call connected' : socket ? 'Connecting…' : idleStatus;
  ui.signal.textContent = phase === 'listening' ? 'Microphone' : playing ? 'Character audio' : 'Audio level';
  ui.talkLabel.textContent = active ? (phase === 'listening' ? 'Listening…' : muted ? 'Mic muted' : 'Hold to talk') : 'Start call';
  ui.talk.dataset.listening = String(phase === 'listening');
  ui.talk.disabled = !character || (!!socket && !active) || muted;
  ui.mute.disabled = !active;
  ui.mute.setAttribute('aria-pressed', String(muted));
  ui.mute.title = muted ? 'Unmute microphone' : 'Mute microphone';
  ui.mute.lastElementChild.textContent = muted ? 'Unmute' : 'Mute';
  ui.end.disabled = !socket;
  ui.message.disabled = !active;
  ui.send.disabled = !active || !ui.message.value.trim();
}

function tick() {
  const seconds = started ? Math.floor((Date.now() - started) / 1000) : 0;
  ui.timer.textContent = [Math.floor(seconds / 60), seconds % 60].map(v => String(v).padStart(2, '0')).join(':');
}

function log(author, text, theme = '') {
  ui.empty.hidden = true;
  const entry = document.createElement('div');
  entry.className = 'message-entry';
  entry.dataset.author = theme ? 'character' : 'you';
  entry.dataset.theme = theme;
  const label = document.createElement('b');
  label.textContent = author;
  const body = document.createElement('p');
  body.textContent = text;
  entry.append(label, body);
  ui.messages.append(entry);
  ui.messages.scrollTop = ui.messages.scrollHeight;
  return body;
}

function interrupt() {
  if (generating) send({ type: 'interrupt' });
  turn++;
  generating = false;
  transcribing = false;
  playing = false;
  queue = [];
  replyText = null;
  talkingFace.stop();
  audio.stop();
  ui.caption.hidden = true;
  setEmotion('neutral');
  motion.react('still');
}

async function playQueue(id) {
  if (playing || id !== turn) return;
  playing = true;
  const speaker = character;
  refresh();
  while (id === turn && queue.length) {
    const frame = queue.shift();
    const played = await audio.play(frame, speaker, () => id === turn, synced => {
      if (frame.gesture || frame.emotion !== emotion) motion.react(frame.gesture, frame.emotion);
      setEmotion(frame.emotion);
      ui.caption.textContent = frame.text;
      ui.caption.hidden = false;
      if (replyText) replyText.textContent += ` ${frame.text}`;
      else replyText = log(speaker.label, frame.text, speaker.theme);
      ui.messages.scrollTop = ui.messages.scrollHeight;
      if (synced && reference.pose) talkingFace.start(speaker, frame.audio);
    });
    if (id === turn) talkingFace.stop();
    if (!played && id === turn) {
      notice(frame.audio ? 'Audio playback failed. Check your browser sound permissions.'
        : 'A local speech voice is missing. Install a Piper model or eSpeak to hear replies.');
    }
  }
  if (id !== turn) return;
  playing = false;
  refresh();
}

function sendTurn(text) {
  text = text.trim().slice(0, 600);
  if (!text || !connected()) return;
  stopCapture();
  interrupt();
  notice();
  audio.unlock();
  log('You', text);
  generating = true;
  send({ type: 'turn', id: turn, text });
  refresh();
}

async function loadArtwork(entry) {
  const revision = ++artworkRevision;
  talkingFace.stop();
  ui.backdrop.hidden = ui.artwork.hidden = true;
  void reference.select(null);
  if (await live2d.select(entry.model, entry.model_zoom) || revision !== artworkRevision) return;

  const photo = await reference.select(entry.reference, entry.reference_face);
  if (revision !== artworkRevision) return;
  if (photo) {
    ui.backdrop.style.backgroundImage = `url(${JSON.stringify(entry.reference)})`;
    ui.backdrop.hidden = false;
    return;
  }
  ui.artworkPath.textContent = entry.reference ? entry.reference_file : `static/assets/characters/${entry.id}/`;
  ui.artworkPath.hidden = false;
  ui.artworkMessage.textContent = entry.model
    ? 'The Live2D model could not load. Check WebGL and the model files.'
    : entry.reference ? 'The image could not be read.'
      : 'This character needs a Live2D model and its textures.';
  ui.artwork.hidden = false;
}

function select(next) {
  if (character === next) return;
  stopCapture();
  interrupt();
  character = next;
  ui.room.dataset.theme = next.theme;
  ui.name.textContent = next.name;
  ui.affiliation.textContent = next.affiliation;
  for (const [id, button] of characters) button.setAttribute('aria-pressed', String(id === next.id));
  void loadArtwork(next);
  if (socket?.readyState === WebSocket.OPEN) {
    generating = true;
    send({ type: 'select', character: next.id, id: turn });
  }
  notice();
  refresh();
}

function startCall() {
  if (socket || !character) return;
  interrupt();
  audio.unlock();
  notice();
  idleStatus = 'Ready to call';
  ui.model.hidden = true;
  ui.messages.replaceChildren();
  ui.empty.hidden = false;
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  socket = ws;
  refresh();

  ws.addEventListener('open', () => {
    if (ws !== socket) return;
    generating = true;
    send({ type: 'select', character: character.id, id: turn });
  });
  ws.addEventListener('message', event => {
    if (ws !== socket) return;
    const frame = JSON.parse(event.data);
    if (frame.type === 'ready') {
      if (!started) {
        started = Date.now();
        tick();
        clock = setInterval(tick, 250);
      }
      sttReady = frame.stt;
      refresh();
    } else if (frame.id === turn) {
      if (frame.type === 'speech') {
        queue.push(frame);
        void playQueue(frame.id);
      } else if (frame.type === 'done') {
        generating = transcribing = false;
        refresh();
      } else if (frame.type === 'transcript') {
        transcribing = false;
        log('You', frame.text);
        refresh();
      } else if (frame.type === 'model') {
        ui.model.textContent = frame.model;
        ui.model.title = frame.model;
        ui.model.hidden = false;
      } else if (frame.type === 'notice') {
        notice(frame.text);
      }
    }
  });
  ws.addEventListener('close', () => {
    if (ws === socket) endCall(started ? 'The call disconnected. Start a new call to reconnect.' : 'Could not connect to the call server.');
  });
}

function endCall(message = '') {
  const ws = socket;
  if (!ws) return;
  stopCapture();
  interrupt();
  socket = null;
  if (ws.readyState < WebSocket.CLOSING) ws.close();
  micStream?.getTracks().forEach(track => track.stop());
  micStream = micRequest = null;
  audio.detachMic();
  clearInterval(clock);
  idleStatus = started ? 'Call ended' : message ? 'Unavailable' : 'Ready to call';
  started = 0;
  muted = false;
  sttReady = false;
  ui.model.hidden = true;
  ui.message.value = '';
  tick();
  notice(message);
  refresh();
}

function microphone() {
  if (micStream?.active) return Promise.resolve(micStream);
  if (!micRequest) {
    const owner = socket;
    const pending = navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    micRequest = pending.then(stream => {
      if (socket !== owner) {
        stream.getTracks().forEach(track => track.stop());
        return null;
      }
      stream.getAudioTracks().forEach(track => { track.enabled = false; });
      audio.attachMic(stream);
      micStream = stream;
      return stream;
    }).finally(() => {
      if (socket === owner) micRequest = null;
    });
  }
  return micRequest;
}

function stopCapture(take = capture) {
  if (!take || take !== capture) return false;
  capture = null;
  clearTimeout(take.timeout);
  if (take.recorder?.state === 'recording') take.recorder.stop();
  micStream?.getAudioTracks().forEach(track => { track.enabled = false; });
  return true;
}

async function sendRecording(take, chunks) {
  if (!take.released || capture !== take) return;
  try {
    const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
    if (!stopCapture(take)) return;
    if (bytes.length) {
      let binary = '';
      for (let offset = 0; offset < bytes.length; offset += 8192) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
      }
      generating = transcribing = true;
      send({ type: 'voice', id: turn, audio: btoa(binary) });
    } else {
      notice('No audio was recorded. Hold to talk and try again.');
    }
  } catch {
    stopCapture(take);
    notice('The recording could not be sent. Try again.');
  }
  refresh();
}

async function listen(take) {
  try {
    const stream = await microphone();
    if (!stream || capture !== take) return;
    const recorder = new MediaRecorder(stream, { audioBitsPerSecond: 64000 });
    const chunks = [];
    take.recorder = recorder;
    recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
    recorder.onstop = () => void sendRecording(take, chunks);
    recorder.onerror = () => {
      if (!stopCapture(take)) return;
      notice('Microphone recording failed. Try again or type a message.');
      refresh();
    };
    stream.getAudioTracks().forEach(track => { track.enabled = true; });
    recorder.start();
    take.timeout = setTimeout(() => releaseCapture(take.trigger), 18000);
  } catch (error) {
    if (stopCapture(take)) {
      notice(error.name === 'NotAllowedError'
        ? 'Microphone permission was blocked. You can type a message.'
        : 'Microphone unavailable. You can type a message.');
      refresh();
    }
  }
}

function beginCapture(trigger) {
  if (!connected() || muted || (capture && !capture.released)) return false;
  if (!sttReady || !window.MediaRecorder || !navigator.mediaDevices?.getUserMedia) {
    notice(sttReady ? 'Microphone recording needs HTTPS or localhost. You can type a message.'
      : 'Microphone transcription needs its local model. Run python setup_assets.py speech, or type a message.');
    return false;
  }
  stopCapture();
  interrupt();
  notice();
  audio.unlock();
  const take = { trigger, released: false };
  capture = take;
  refresh();
  void listen(take);
  return true;
}

function releaseCapture(trigger) {
  const take = capture;
  if (!take || take.trigger !== trigger || take.released) return;
  if (take.recorder?.state !== 'recording') {
    stopCapture(take);
  } else {
    take.released = true;
    clearTimeout(take.timeout);
    take.recorder.stop();
    micStream?.getAudioTracks().forEach(track => { track.enabled = false; });
  }
  refresh();
}

ui.talk.addEventListener('click', startCall);
ui.talk.addEventListener('pointerdown', event => {
  if (event.button === 0 && beginCapture(event.pointerId)) ui.talk.setPointerCapture(event.pointerId);
});
for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  ui.talk.addEventListener(name, event => releaseCapture(event.pointerId));
}
window.addEventListener('keydown', event => {
  if (!connected() || event.altKey || event.metaKey || event.ctrlKey) return;
  const talkKey = event.code === 'Space' && !event.target.closest?.('input, textarea, select, button:not(#talk), [contenteditable]');
  if (!talkKey && !(event.code === 'Enter' && event.target === ui.talk)) return;
  event.preventDefault();
  if (!event.repeat) beginCapture(event.code);
});
window.addEventListener('keyup', event => {
  if (capture?.trigger === event.code) {
    event.preventDefault();
    releaseCapture(event.code);
  }
});
window.addEventListener('blur', () => releaseCapture(capture?.trigger));
window.addEventListener('pagehide', () => endCall());
ui.mute.addEventListener('click', () => {
  muted = !muted;
  if (muted) stopCapture();
  refresh();
});
ui.end.addEventListener('click', () => endCall());
ui.checkArtwork.addEventListener('click', async () => {
  const entry = character;
  if (!entry) return;
  ui.checkArtwork.disabled = true;
  try {
    const updated = (await getCharacters()).find(item => item.id === entry.id);
    if (character !== entry) return;
    if (!updated) throw new Error('Character missing');
    Object.assign(entry, updated);
    setThumbnail(entry);
    await loadArtwork(entry);
  } catch {
    if (character === entry) ui.artworkMessage.textContent = 'Could not check files. Try again when the app is connected.';
  } finally {
    ui.checkArtwork.disabled = false;
  }
});
ui.transcriptToggle.addEventListener('click', () => {
  const visible = ui.transcript.hidden;
  ui.transcript.hidden = !visible;
  ui.room.dataset.transcript = visible ? 'open' : 'closed';
  ui.transcriptToggle.setAttribute('aria-expanded', String(visible));
});
ui.message.addEventListener('input', () => { ui.send.disabled = !connected() || !ui.message.value.trim(); });
ui.composer.addEventListener('submit', event => {
  event.preventDefault();
  const text = ui.message.value;
  ui.message.value = '';
  sendTurn(text);
});

async function getCharacters() {
  const response = await fetch('/api/characters', { cache: 'no-store' });
  if (!response.ok) throw new Error('Could not fetch characters');
  return response.json();
}

function setThumbnail(entry) {
  const button = characters.get(entry.id);
  const slot = document.createElement('span');
  slot.className = 'thumbnail';
  slot.setAttribute('aria-hidden', 'true');
  if (!entry.reference) {
    button.firstElementChild.replaceWith(slot);
    return;
  }
  const image = document.createElement('img');
  image.className = 'thumbnail';
  image.alt = '';
  image.addEventListener('error', () => image.replaceWith(slot), { once: true });
  image.src = entry.reference;
  button.firstElementChild.replaceWith(image);
}

async function loadCharacters() {
  try {
    const list = await getCharacters();
    if (!list.length) throw new Error('No characters configured');
    for (const entry of list) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'character';
      button.title = entry.name;
      button.dataset.theme = entry.theme;
      button.innerHTML = '<span class="thumbnail" aria-hidden="true"></span>' +
        '<span><span class="character-name"></span><span class="character-description"></span></span>' +
        '<i class="selected-dot" aria-hidden="true"></i>';
      button.querySelector('.character-name').textContent = entry.label;
      button.querySelector('.character-description').textContent = entry.description;
      button.addEventListener('click', () => select(entry));
      ui.characters.append(button);
      characters.set(entry.id, button);
      if (entry.reference) setThumbnail(entry);
    }
    select(list.find(entry => entry.model) || list.find(entry => entry.reference) || list[0]);
  } catch {
    ui.connection.parentElement.dataset.status = 'closed';
    ui.connection.textContent = 'Unavailable';
    notice('Characters could not load. Check that the server is running and reload.');
  }
}

function animate(time) {
  const listening = capture && !capture.released;
  const { samples, mouth, shape } = audio.levels(listening, time);
  motion.draw(character, emotion, mouth, time / 1000, reference.pose || live2d.pose, shape, ui.phase.dataset.phase);
  drawWaveform(samples, playing || listening, character?.theme === 'violet');
  requestAnimationFrame(animate);
}

void loadCharacters();
requestAnimationFrame(animate);
