import { loadPixi } from './pixi.js';
import { portraitMesh } from './portrait-mesh.js';

const defaultPoints = [[.39, .36], [.61, .36], [.50, .52]];
const faceSteps = ['left eye', 'right eye', 'mouth'];

function offscreen(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(width);
  canvas.height = Math.ceil(height);
  return canvas;
}

function sprite(source, x, y, rx, ry, fill) {
  const image = offscreen(rx * 2, ry * 2);
  const ctx = image.getContext('2d');
  if (fill) {
    ctx.fillStyle = fill;
    ctx.fillRect(0, 0, image.width, image.height);
  } else {
    ctx.drawImage(source, x - rx, y - ry, rx * 2, ry * 2, 0, 0, image.width, image.height);
  }
  ctx.globalCompositeOperation = 'destination-in';
  ctx.setTransform(image.width / 2, 0, 0, image.height / 2, image.width / 2, image.height / 2);
  const edge = ctx.createRadialGradient(0, 0, .71, 0, 0, 1);
  edge.addColorStop(0, '#fff');
  edge.addColorStop(1, '#fff0');
  ctx.fillStyle = edge;
  ctx.fillRect(-1, -1, 2, 2);
  return { image, x, y, rx, ry };
}

function rigFor(image, points, face) {
  const [left, right, lips] = points.map(([x, y]) => [x * image.width, y * image.height]);
  const distance = Math.max(12, right[0] - left[0]);
  const center = (left[0] + right[0]) / 2;
  const eyeLine = (left[1] + right[1]) / 2;
  const sample = image.getContext('2d').getImageData(Math.round(center), Math.round(Math.min(image.height - 1, eyeLine + .29 * distance)), 1, 1).data;
  const skin = sample[3] > 200 && sample[0] > 120 ? `rgb(${sample[0]},${sample[1]},${sample[2]})` : '#ecc8ad';
  const eyes = [left, right].map(([x, y], index) => ({
    eye: sprite(image, x, y, distance * .46, distance * .26),
    eyeCover: sprite(image, x, y, distance * .49, distance * .28, skin),
    ...(face.brows === false ? {} : {
      brow: sprite(image, x, y - distance * .33, distance * .46, distance * .16),
      browCover: sprite(image, x, y - distance * .33, distance * .49, distance * .18, skin),
    }),
    x, y, side: index ? 1 : -1,
  }));
  const width = face.mouth_width ? face.mouth_width * image.width : distance * .60;
  return {
    eyes, lips, center, eyeLine, distance, width, angle: Math.atan2(right[1] - left[1], right[0] - left[0]),
    lipCover: sprite(image, lips[0], lips[1],
      face.mouth_width ? width * .84 : distance * .59,
      face.mouth_width ? Math.max(width * .32, distance * .15) : distance * .30, skin),
  };
}

function drawSprite(ctx, layer, height = 1, offset = 0, tilt = 0) {
  ctx.save();
  ctx.translate(layer.x, layer.y + offset);
  ctx.rotate(tilt);
  ctx.drawImage(layer.image, -layer.rx, -layer.ry * height, layer.rx * 2, layer.ry * 2 * height);
  ctx.restore();
}

function drawEyes(ctx, rig, tone, blink) {
  const openness = Math.max(.06, tone.eyes * blink);
  const distance = rig.distance;
  for (const eye of rig.eyes) {
    const lift = -tone.lift * distance * .011;
    if (eye.brow && (Math.abs(lift) > .8 || tone.brow > .18)) {
      drawSprite(ctx, eye.browCover);
      drawSprite(ctx, eye.brow, 1, lift, tone.brow * eye.side * .36);
    }
    if (Math.abs(openness - 1) > .09) {
      drawSprite(ctx, eye.eyeCover);
      drawSprite(ctx, eye.eye, openness);
    }
  }
}

function drawMouth(ctx, rig, tone, mouth, shape) {
  if (mouth < .04) return;
  const { distance } = rig;
  ctx.save();
  ctx.globalAlpha = Math.min(1, mouth * 7);
  drawSprite(ctx, rig.lipCover, 1, 0, rig.angle);
  ctx.translate(...rig.lips);
  ctx.rotate(rig.angle);
  const halfWidth = rig.width * (.5 + mouth * .085 + shape * .16);
  const opening = Math.min(distance * .78, rig.width * 1.4) * mouth * (.34 - shape * .10);
  const corners = tone.smile * distance * .075;
  ctx.beginPath();
  ctx.moveTo(-halfWidth, -corners * .7);
  ctx.quadraticCurveTo(0, -opening * .3, halfWidth, -corners);
  ctx.quadraticCurveTo(halfWidth * .65, opening, 0, opening * .72);
  ctx.quadraticCurveTo(-halfWidth * .65, opening * .8, -halfWidth, -corners * .7);
  const cavity = ctx.createLinearGradient(0, -opening * .3, 0, opening);
  cavity.addColorStop(0, '#321b29');
  cavity.addColorStop(1, '#62303d');
  ctx.fillStyle = cavity;
  ctx.fill();
  if (opening > distance * .07) {
    ctx.clip();
    ctx.fillStyle = '#f4e5dd';
    ctx.fillRect(-halfWidth * .87, -opening * .4, halfWidth * 1.74, opening * .31);
    ctx.fillStyle = '#d8848e';
    ctx.beginPath();
    ctx.ellipse(0, opening * .75, halfWidth * .53, opening * .27, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function storedPoints(url, fallback) {
  try {
    const points = JSON.parse(localStorage.getItem(`animecall-face:${url}`));
    if (Array.isArray(points) && points.length === 3 && points.every(point => Array.isArray(point) && point.length === 2 && point.every(value => Number.isFinite(value) && value > 0 && value < 1))) return points;
  } catch {
    // A private browsing session can still calibrate for the current page.
  }
  return fallback;
}

export function referenceStage(canvas, alignButton, notice, video) {
  const ctx = canvas.getContext('2d');
  let selected = 0;
  let portrait;
  let pixi, renderer;
  let marks;
  let hitbox;

  function rebuildMesh() {
    if (!renderer || !portrait) return;
    portrait.mesh?.destroy();
    portrait.mesh = null;
    try {
      const { image, rig } = portrait;
      renderer.resize(image.width, image.height);
      portrait.surface ??= offscreen(image.width, image.height);
      portrait.mesh = portraitMesh(pixi, renderer, portrait.surface, rig);
      portrait.mouthDrawn = true;
    } catch (error) {
      console.warn('The portrait mesh could not initialize.', error);
    }
  }

  function alignment(active) {
    marks = active ? [] : null;
    hitbox = null;
    canvas.dataset.aligning = String(active);
    alignButton.setAttribute('aria-pressed', String(active));
    alignButton.textContent = active ? 'Cancel alignment' : 'Align face';
  }

  alignButton.addEventListener('click', () => {
    if (!portrait) return;
    alignment(!marks);
    notice(marks ? `Click the ${faceSteps[0]} as it appears on screen.` : '');
  });
  canvas.addEventListener('click', event => {
    if (!marks || !hitbox) return;
    const x = (event.offsetX - hitbox.x) / hitbox.width;
    const y = (event.offsetY - hitbox.y) / hitbox.height;
    if (x <= 0 || x >= 1 || y <= 0 || y >= 1) return;
    marks.push([x, y]);
    if (marks.length < 3) {
      notice(`Click the ${faceSteps[marks.length]} as it appears on screen.`);
      return;
    }
    if (marks[1][0] - marks[0][0] < .025 || marks[2][1] <= Math.max(marks[0][1], marks[1][1])) {
      alignment(true);
      notice('Choose the left eye, right eye, then the mouth in that order.');
      return;
    }
    portrait.rig = rigFor(portrait.image, marks, portrait.face);
    rebuildMesh();
    try { localStorage.setItem(`animecall-face:${portrait.url}`, JSON.stringify(marks)); } catch {}
    alignment(false);
    notice('Face alignment saved.');
  });

  async function select(url, face = {}) {
    const revision = ++selected;
    portrait?.mesh?.destroy();
    portrait = null;
    alignment(false);
    canvas.hidden = alignButton.hidden = true;
    if (!url) return false;
    try {
      const original = new Image();
      original.src = url;
      await original.decode();
      if (revision !== selected) return false;
      const scale = Math.min(1.5, 1024 / Math.max(original.naturalWidth, original.naturalHeight));
      const image = offscreen(original.naturalWidth * scale, original.naturalHeight * scale);
      const source = image.getContext('2d', { willReadFrequently: true });
      source.drawImage(original, 0, 0, image.width, image.height);
      if (face.soften_edges) {
        source.globalCompositeOperation = 'destination-in';
        for (const [x, y] of [[image.width, 0], [0, image.height]]) {
          const fade = source.createLinearGradient(0, 0, x, y);
          fade.addColorStop(0, '#fff0');
          fade.addColorStop(.055, '#fff');
          fade.addColorStop(.945, '#fff');
          fade.addColorStop(1, '#fff0');
          source.fillStyle = fade;
          source.fillRect(0, 0, image.width, image.height);
        }
        source.globalCompositeOperation = 'source-over';
      }
      portrait = { image, url, face, rig: rigFor(image, storedPoints(url, face.points || defaultPoints), face) };
      canvas.hidden = alignButton.hidden = false;
      void loadPixi().then(PIXI => {
        if (revision !== selected) return;
        pixi = PIXI;
        renderer ??= new PIXI.Renderer({
          backgroundAlpha: 0, antialias: true, preserveDrawingBuffer: true, resolution: 1,
        });
        rebuildMesh();
      }).catch(error => console.warn('Using Canvas for the portrait.', error));
      return true;
    } catch {
      return false;
    }
  }

  function pose(tone, mouth, blink, breath, shape, gazeX, gazeY, movement) {
    const { clientWidth: width, clientHeight: height } = canvas;
    if (!portrait || !width || !height) return;
    const density = Math.min(devicePixelRatio, 2);
    const pixels = [Math.round(width * density), Math.round(height * density)];
    if (canvas.width !== pixels[0] || canvas.height !== pixels[1]) [canvas.width, canvas.height] = pixels;
    ctx.setTransform(density, 0, 0, density, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const { image, rig, face } = portrait;
    const scale = Math.min(width * (marks ? .94 : .9) / image.width, height * (marks ? .90 : .995) / image.height);
    const x = (width - image.width * scale) / 2;
    const y = (height - image.height * scale) / 2;
    if (marks) {
      hitbox = { x, y, width: image.width * scale, height: image.height * scale };
      ctx.drawImage(image, x, y, hitbox.width, hitbox.height);
      for (const [px, py] of marks) {
        ctx.beginPath();
        ctx.arc(x + px * hitbox.width, y + py * hitbox.height, 5, 0, Math.PI * 2);
        ctx.fillStyle = '#ff9d74';
        ctx.fill();
      }
      return;
    }

    const frame = video.frame();
    let artwork = frame || image;
    if (!frame && portrait.mesh) {
      try {
        const movingMouth = mouth >= .04;
        const textureChanged = movingMouth || portrait.mouthDrawn;
        if (textureChanged) {
          const surface = portrait.surface.getContext('2d');
          surface.clearRect(0, 0, image.width, image.height);
          surface.drawImage(image, 0, 0);
          drawMouth(surface, rig, tone, mouth, shape);
        }
        portrait.mouthDrawn = movingMouth;
        artwork = portrait.mesh.draw(movement, tone, mouth, blink, breath, gazeX, gazeY, textureChanged);
      } catch (error) {
        console.warn('Using Canvas for the portrait.', error);
        portrait.mesh.destroy();
        portrait.mesh = null;
      }
    }
    ctx.save();
    ctx.translate(width / 2 + movement.yaw * width * .009, height / 2 + breath * .55 + movement.pitch * 5);
    ctx.rotate(movement.roll * (portrait.mesh && !frame ? .24 : .85));
    const zoom = scale * (face.zoom || 1) * (1 + movement.lean);
    ctx.scale(zoom, zoom);
    const [focusX, focusY] = face.focus || [.5, .5];
    ctx.translate(-image.width * focusX, -image.height * focusY);
    ctx.drawImage(artwork, 0, 0, image.width, image.height);
    if (!frame && !portrait.mesh) {
      drawEyes(ctx, rig, tone, blink);
      drawMouth(ctx, rig, tone, mouth, shape);
    }
    ctx.restore();
  }

  return { select, get pose() { return portrait && pose; } };
}

