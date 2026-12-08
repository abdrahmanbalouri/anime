export function talkingFaceStream() {
  let active;

  function stop() {
    if (!active) return;
    active.controller.abort();
    active.current?.image.close();
    active.frames.forEach(frame => frame.image.close());
    active = null;
  }

  async function receive(run, character, audio) {
    let reader;
    try {
      const response = await fetch(`/api/talking-face/${encodeURIComponent(character.id)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ audio }), signal: run.controller.signal,
      });
      if (!response.ok || !response.body || run !== active) return;
      reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let previous = -1;
      while (run === active) {
        const { done, value } = await reader.read();
        buffer += done ? decoder.decode() + '\n' : decoder.decode(value, { stream: true });
        let end;
        while (run === active && (end = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, end).trim();
          buffer = buffer.slice(end + 1);
          if (!line || line.length > 1_000_000) continue;
          const { time, image, mime = 'image/jpeg' } = JSON.parse(line);
          if (!Number.isFinite(time) || time < 0 || time < previous || typeof image !== 'string' || !['image/jpeg', 'image/png', 'image/webp'].includes(mime)) continue;
          previous = time;
          while (run === active && run.frames.length >= 24) {
            await new Promise(resolve => setTimeout(resolve, 25));
          }
          if (run !== active || time < (performance.now() - run.started) / 1000 - .22) continue;
          const bytes = Uint8Array.from(atob(image), char => char.charCodeAt(0));
          const bitmap = await createImageBitmap(new Blob([bytes], { type: mime }));
          if (run === active) run.frames.push({ time, image: bitmap });
          else bitmap.close();
        }
        if (done || buffer.length > 1_000_000) break;
      }
    } catch {
      // The reference portrait stays animated while the video backend is unavailable.
    } finally {
      if (reader) await reader.cancel().catch(() => {});
    }
  }

  function start(character, audio) {
    stop();
    if (!character.talking_face || !audio || !window.createImageBitmap) return;
    active = { controller: new AbortController(), started: performance.now(), frames: [], current: null };
    void receive(active, character, audio);
  }

  function frame() {
    if (!active) return null;
    const time = (performance.now() - active.started) / 1000;
    while (active.frames.length && active.frames[0].time <= time + .025) {
      active.current?.image.close();
      active.current = active.frames.shift();
    }
    if (active.current && time - active.current.time < .22) return active.current.image;
    return null;
  }

  return { start, stop, frame };
}
