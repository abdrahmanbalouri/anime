const expressions = {
  neutral: { eyes: 1, brow: .12, lift: 0, smile: .22, tilt: 0 },
  happy: { eyes: .84, brow: .01, lift: 4, smile: .92, tilt: -.043 },
  determined: { eyes: .9, brow: .32, lift: -2, smile: .28, tilt: .023 },
  smug: { eyes: .75, brow: .14, lift: 1, smile: .61, tilt: .05 },
  annoyed: { eyes: .7, brow: .34, lift: -3, smile: -.58, tilt: -.044 },
  serious: { eyes: .92, brow: .21, lift: -2, smile: -.12, tilt: .012 },
  surprised: { eyes: 1.26, brow: .02, lift: 8, smile: .12, tilt: -.025 },
};

const gestures = {
  nod: { duration: .94, yaw: 0, pitch: .62, roll: .014, lean: .012 },
  tilt: { duration: 1.3, yaw: -.16, pitch: -.10, roll: .13, lean: .022 },
  shake: { duration: 1.12, yaw: .62, pitch: .06, roll: .045, lean: -.012 },
  lean: { duration: 1.24, yaw: .12, pitch: .22, roll: -.025, lean: .088 },
};
const emotionGestures = {
  happy: 'nod', determined: 'nod', smug: 'tilt', annoyed: 'shake', serious: 'lean', surprised: 'tilt',
};

export function stageMotion(stage) {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const neutral = expressions.neutral;
  const tone = { ...neutral };
  const keys = Object.keys(neutral);
  const movement = { yaw: 0, pitch: 0, roll: 0, lean: 0 };
  let speaker, reaction, blinkAt = 0;
  let targetX = 0, targetY = 0, gazeX = 0, gazeY = 0, previous = 0;

  stage.addEventListener('pointermove', event => {
    const bounds = stage.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    targetX = (event.clientX - bounds.left) / bounds.width * 2 - 1;
    targetY = (event.clientY - bounds.top) / bounds.height * 2 - 1;
  });
  stage.addEventListener('pointerleave', () => { targetX = targetY = 0; });

  function react(gesture, emotion) {
    const name = gesture || emotionGestures[emotion];
    reaction = Object.hasOwn(gestures, name) ? { name, start: performance.now() / 1000 } : null;
  }

  function draw(character, emotion, mouth, seconds, render, shape, phase) {
    if (!character || !render) return;
    const elapsed = Math.max(0, Math.min(.08, seconds - previous));
    const step = 1 - Math.exp(-elapsed * 14);
    const follow = 1 - Math.exp(-elapsed * 10);
    previous = seconds;
    const target = expressions[emotion] || neutral;
    const { expression = 1, gaze = 1, pace = 1 } = character.motion || {};
    if (speaker !== character.id) {
      speaker = character.id;
      gazeX = gazeY = 0;
      Object.assign(tone, neutral);
      Object.assign(movement, { yaw: 0, pitch: 0, roll: 0, lean: 0 });
      blinkAt = seconds + 1.7 / pace;
    }
    for (const key of keys) {
      const next = neutral[key] + (target[key] - neutral[key]) * expression;
      tone[key] += (next - tone[key]) * step;
    }
    const thinking = phase === 'thinking';
    const listening = phase === 'listening' || phase === 'transcribing';
    const t = seconds * pace;
    const sway = Math.sin(t * 1.05);
    const looking = reduced.matches ? 0 : gaze;
    gazeX += ((targetX * .82 + (thinking ? .18 : .063 * sway)) * looking - gazeX) * step;
    gazeY += ((targetY * .78 - (thinking ? .17 : .048 * Math.cos(t))) * looking - gazeY) * step;
    if (seconds > blinkAt + .19) blinkAt = seconds + (2.45 + Math.random() * 2.55) / pace;
    const blinking = seconds >= blinkAt && !reduced.matches;
    const blink = blinking ? 1 - .94 * Math.sin(Math.PI * (seconds - blinkAt) / .19) : 1;
    const breath = reduced.matches ? 0 : Math.sin(t * (listening ? 1.42 : 1.7)) * 2;

    let yaw = gazeX * .72 + sway * .096;
    let pitch = gazeY * .7 + Math.cos(t * 1.21) * .067 + mouth * .1 + (listening ? .09 : 0);
    let roll = tone.tilt * .65 + sway * .011 + (listening ? -.025 : 0);
    let lean = (listening ? .037 : 0) + mouth * .012;
    if (reaction) {
      const cue = gestures[reaction.name];
      const progress = Math.max(0, (seconds - reaction.start) / cue.duration);
      if (progress >= 1) reaction = null;
      else {
        const pulse = Math.sin(progress * Math.PI) ** 2 * expression;
        const swing = reaction.name === 'shake' ? Math.sin(progress * Math.PI * 4) : 1;
        yaw += cue.yaw * pulse * swing;
        pitch += cue.pitch * pulse;
        roll += cue.roll * pulse * swing;
        lean += cue.lean * pulse;
      }
    }
    movement.yaw += ((reduced.matches ? 0 : yaw) - movement.yaw) * follow;
    movement.pitch += ((reduced.matches ? 0 : pitch) - movement.pitch) * follow;
    movement.roll += ((reduced.matches ? 0 : roll) - movement.roll) * follow;
    movement.lean += ((reduced.matches ? 0 : lean) - movement.lean) * follow;
    render(tone, mouth, blink, breath, shape, gazeX, gazeY, movement);
  }
  return { draw, react };
}
