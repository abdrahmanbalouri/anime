export function portraitMesh(PIXI, renderer, surface, rig) {
  const { width, height } = surface;
  const { center, eyeLine, distance, lips, angle, eyes } = rig;
  const pivot = eyeLine + distance * .25;
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  const texture = PIXI.Texture.from(surface);
  const plane = new PIXI.SimplePlane(texture, 41, 49);
  plane.autoUpdate = false;
  const buffer = plane.geometry.getBuffer('aVertexPosition');
  const original = buffer.data.slice();
  const weights = [];
  for (let i = 0; i < original.length; i += 2) {
    const x = original[i], y = original[i + 1];
    const dx = x - center, dy = y - pivot;
    const edge = Math.min(1, x / (width * .06), (width - x) / (width * .06),
      y / (height * .06), (height - y) / (height * .06));
    const head = edge * Math.exp(-((dx / (distance * 1.24)) ** 2 + (dy / (distance * 1.28)) ** 2));
    const shoulders = edge * Math.max(0, Math.min(1, (y - eyeLine) / Math.max(1, height - eyeLine)));
    const jaw = edge * Math.exp(-(((x - lips[0]) / distance) ** 2
      + ((y - lips[1] - distance * .23) / (distance * .51)) ** 2));
    let eyelid = 0, iris = 0, eyebrow = 0;
    for (const eye of eyes) {
      const ex = x - eye.x, ey = y - eye.y;
      const along = (ex * cosine + ey * sine) / distance;
      const across = (ey * cosine - ex * sine) / distance;
      eyelid += across * distance * Math.exp(-((along / .34) ** 4 + (across / .16) ** 4));
      iris += Math.exp(-((along / .15) ** 2 + (across / .11) ** 2));
      if (eye.brow) eyebrow += Math.exp(-((along / .33) ** 2 + ((across + .27) / .115) ** 2));
    }
    weights.push({ dx, dy, head, shoulders, jaw, eyelid, iris, eyebrow });
  }

  return {
    draw(motion, tone, mouth, blink, breath, gazeX, gazeY, textureChanged) {
      const { yaw, pitch, roll } = motion;
      const turn = yaw * distance * .24;
      const nod = pitch * distance * .24;
      const perspective = Math.abs(yaw) * .10;
      const blinkAmount = Math.max(.12, tone.eyes * blink) - 1;
      const browLift = tone.lift * distance * .012;
      const lookX = gazeX * distance * .042;
      const lookY = gazeY * distance * .032;
      for (let i = 0; i < weights.length; i++) {
        const { dx, dy, head, shoulders, jaw, eyelid, iris, eyebrow } = weights[i];
        const eyeMotion = eyelid * blinkAmount - eyebrow * browLift;
        buffer.data[i * 2] = original[i * 2]
          + head * (turn - roll * dy - perspective * dx)
          + shoulders * breath * dx * .009 + iris * lookX - eyeMotion * sine;
        buffer.data[i * 2 + 1] = original[i * 2 + 1]
          + head * (nod + roll * dx)
          + jaw * mouth * distance * .07 - shoulders * breath * distance * .014
          + iris * lookY + eyeMotion * cosine;
      }
      buffer.update();
      if (textureChanged) texture.baseTexture.update();
      renderer.render(plane);
      return renderer.view;
    },
    destroy() { plane.destroy({ texture: true, baseTexture: true }); },
  };
}
