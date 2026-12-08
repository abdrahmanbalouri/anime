import { loadPixi, loadScript } from './pixi.js';

let runtime;

export function live2dStage(stage, canvas) {
  let app;
  let model;
  let size;
  let zoom = 1;
  let revision = 0;
  let currentPose;

  function resize() {
    const width = stage.clientWidth;
    const height = stage.clientHeight;
    app.renderer.resize(width, height);
    if (model) {
      model.scale.set(Math.min(height * 1.22 / size.height, width * .87 / size.width) * zoom);
      model.position.set(width * (width < 500 ? .51 : .55), height * .018);
    }
  }

  function clearModel() {
    canvas.hidden = true;
    currentPose = null;
    if (model) {
      app.stage.removeChild(model);
      model.destroy();
      model = null;
      app.stop();
    }
  }

  async function select(url, framing = 1) {
    const requested = ++revision;
    clearModel();
    if (!url) return;

    try {
      runtime ??= (async () => {
        const PIXI = await loadPixi();
        if (!window.Live2DCubismCore) await loadScript('/static/vendor/live2dcubismcore-v5.min.js');
        if (!PIXI.live2d) await loadScript('/static/vendor/cubism4.min.js');
      })().catch(error => { runtime = null; throw error; });
      await runtime;
      if (requested !== revision) return;
      if (!app) {
        app = new window.PIXI.Application({
          view: canvas, backgroundAlpha: 0, antialias: true, autoStart: false,
          autoDensity: true, resolution: Math.min(devicePixelRatio, 2),
        });
        new ResizeObserver(resize).observe(stage);
      }
      const { Live2DModel, config } = window.PIXI.live2d;
      if (config) config.sound = false;
      Live2DModel.registerTicker(window.PIXI.Ticker);
      const loaded = await Live2DModel.from(url, { autoInteract: false });
      if (requested !== revision) {
        loaded.destroy();
        return;
      }
      const internal = loaded.internalModel;
      const core = internal.coreModel;
      const lipSync = internal.settings?.json?.Groups?.find(group => group.Name === 'LipSync')?.Ids;
      const mouthIds = lipSync?.length ? lipSync : ['ParamMouthOpenY'];
      internal.on('beforeModelUpdate', () => {
        if (!currentPose) return;
        const { tone, mouth, blink, breath, shape, gazeX, gazeY, movement } = currentPose;
        for (const id of mouthIds) core.setParameterValueById(id, mouth);
        core.setParameterValueById('ParamMouthForm', Math.max(-1, Math.min(1, tone.smile * .55 + shape)));
        core.setParameterValueById('ParamEyeBallX', gazeX * .72);
        core.setParameterValueById('ParamEyeBallY', -gazeY * .58);
        core.setParameterValueById('ParamAngleX', movement.yaw * 22);
        core.setParameterValueById('ParamAngleY', -movement.pitch * 23 + mouth * 1.4);
        core.setParameterValueById('ParamAngleZ', movement.roll * 140);
        core.setParameterValueById('ParamBodyAngleX', movement.yaw * 8, .5);
        core.setParameterValueById('ParamBodyAngleY', breath * .7 + movement.lean * 12 + mouth, .5);
        core.setParameterValueById('ParamBodyAngleZ', movement.roll * 52, .5);
        core.setParameterValueById('ParamEyeLOpen', tone.eyes * blink);
        core.setParameterValueById('ParamEyeROpen', tone.eyes * blink);
        core.setParameterValueById('ParamBrowLY', tone.lift / 12);
        core.setParameterValueById('ParamBrowRY', tone.lift / 12);
        core.setParameterValueById('ParamBrowLAngle', -tone.brow * 2);
        core.setParameterValueById('ParamBrowRAngle', -tone.brow * 2);
        core.setParameterValueById('ParamBreath', (breath + 2) / 4);
      });
      size = { width: loaded.width, height: loaded.height };
      zoom = framing;
      loaded.anchor.set(.5, 0);
      model = loaded;
      app.stage.addChild(loaded);
      resize();
      app.start();
      canvas.hidden = false;
      return true;
    } catch {
      if (requested === revision) clearModel();
      return false;
    }
  }

  const pose = (tone, mouth, blink, breath, shape, gazeX, gazeY, movement) => {
    currentPose = { tone, mouth, blink, breath, shape, gazeX, gazeY, movement };
  };
  return { select, get pose() { return model ? pose : null; } };
}
