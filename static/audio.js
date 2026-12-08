const SAMPLE_COUNT = 512;

export function createAudio() {
  const samples = new Uint8Array(SAMPLE_COUNT).fill(128);
  const spectrum = new Uint8Array(SAMPLE_COUNT / 2);
  let context;
  let resuming;
  let output;
  let micSource;
  let input;
  let stopPlayback;
  let playingBuffer = false;
  let wordAt = -Infinity;
  let mouth = 0;
  let shape = 0;

  function unlock() {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) return;
    if (!context) {
      context = new AudioContext();
      output = context.createAnalyser();
      output.fftSize = SAMPLE_COUNT;
      output.connect(context.destination);
    }
    if (context.state !== 'running') resuming = context.resume().catch(() => {});
  }

  function attachMic(stream) {
    detachMic();
    if (!context) return;
    micSource = context.createMediaStreamSource(stream);
    input = context.createAnalyser();
    input.fftSize = SAMPLE_COUNT;
    micSource.connect(input);
  }

  function detachMic() {
    micSource?.disconnect();
    micSource = input = null;
  }

  function playBuffer(buffer) {
    return new Promise(resolve => {
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(output);
      const finish = () => {
        source.onended = null;
        source.disconnect();
        playingBuffer = false;
        stopPlayback = null;
        resolve(true);
      };
      stopPlayback = () => {
        source.stop();
        finish();
      };
      playingBuffer = true;
      source.onended = finish;
      source.start();
    });
  }

  function playNative(text, character) {
    if (!('speechSynthesis' in window)) return false;
    const local = speechSynthesis.getVoices().find(voice => voice.localService && /^en(?:[-_]|$)/i.test(voice.lang));
    if (!local) return false;
    return new Promise(resolve => {
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.voice = local;
      utterance.lang = 'en-US';
      utterance.pitch = character.pitch;
      utterance.rate = character.rate;
      function finish(ok) {
        utterance.onend = utterance.onerror = utterance.onboundary = utterance.onstart = null;
        wordAt = -Infinity;
        stopPlayback = null;
        resolve(ok);
      }
      stopPlayback = () => {
        finish(true);
        speechSynthesis.cancel();
      };
      utterance.onstart = utterance.onboundary = () => { wordAt = performance.now(); };
      utterance.onend = () => finish(true);
      utterance.onerror = () => finish(false);
      speechSynthesis.speak(utterance);
    });
  }

  async function play(frame, character, isCurrent, onStart) {
    let buffer;
    if (frame.audio && context) {
      try {
        const binary = atob(frame.audio);
        const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
        buffer = await context.decodeAudioData(bytes.buffer);
        if (context.state !== 'running' && resuming) {
          await Promise.race([resuming, new Promise(resolve => setTimeout(resolve, 500))]);
        }
      } catch {
        // The system voice remains available if this browser cannot decode the clip.
      }
    }
    if (!isCurrent()) return true;
    const synced = Boolean(buffer && context.state === 'running');
    onStart(synced);
    return synced ? playBuffer(buffer) : playNative(frame.text, character);
  }

  function levels(listening, now) {
    const analyser = playingBuffer ? output : listening ? input : null;
    if (analyser) analyser.getByteTimeDomainData(samples);
    else samples.fill(128);

    let target = Math.max(0, 1 - (now - wordAt) / 150) * .48;
    let form = 0;
    if (playingBuffer) {
      let squares = 0;
      for (const sample of samples) squares += ((sample - 128) / 128) ** 2;
      target = Math.max(0, Math.min(1, (Math.sqrt(squares / SAMPLE_COUNT) - .009) * 6.4));
      output.getByteFrequencyData(spectrum);
      const binHz = context.sampleRate / SAMPLE_COUNT;
      const low = spectrum[Math.round(550 / binHz)] + spectrum[Math.round(850 / binHz)];
      const high = spectrum[Math.round(1700 / binHz)] + spectrum[Math.round(2600 / binHz)];
      form = Math.max(-1, Math.min(1, (high - low) / 190)) * target;
    }
    mouth += (target - mouth) * (target > mouth ? .65 : .38);
    shape += (form - shape) * .3;
    return { samples, mouth, shape };
  }

  function stop() {
    stopPlayback?.();
    mouth = shape = 0;
  }

  return { unlock, attachMic, detachMic, play, levels, stop };
}

export function waveformRenderer(canvas) {
  const ctx = canvas.getContext('2d');
  let width = 0;
  let height = 0;
  new ResizeObserver(() => {
    const density = Math.min(devicePixelRatio, 2);
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    canvas.width = Math.round(width * density);
    canvas.height = Math.round(height * density);
    ctx.setTransform(density, 0, 0, density, 0, 0);
  }).observe(canvas);

  return (samples, active, violet) => {
    if (!width || !height) return;
    ctx.clearRect(0, 0, width, height);
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.strokeStyle = active ? (violet ? '#aaa2ef' : '#ffa170') : '#a56b585e';
    ctx.beginPath();
    const bars = Math.max(8, Math.floor(width / 5.5));
    for (let index = 0; index < bars; index++) {
      const x = 2 + (width - 4) * index / (bars - 1);
      const sample = Math.floor(index / bars * samples.length);
      const peak = Math.abs(samples[sample] - 128) / 128;
      const half = Math.min(height / 2 - 1, .7 + (index % 4 === 0 ? .7 : 0) + peak * height);
      ctx.moveTo(x, height / 2 - half);
      ctx.lineTo(x, height / 2 + half);
    }
    ctx.stroke();
  };
}
