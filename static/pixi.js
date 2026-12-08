let pixi;

export function loadScript(url) {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    const failed = () => {
      clearTimeout(timeout);
      script.remove();
      reject(new Error(`Could not load ${url}`));
    };
    const timeout = setTimeout(failed, 6000);
    script.onload = () => { clearTimeout(timeout); resolve(); };
    script.onerror = failed;
    script.src = url;
    document.head.append(script);
  });
}

export function loadPixi() {
  if (window.PIXI) return Promise.resolve(window.PIXI);
  pixi ??= loadScript('/static/vendor/pixi.min.js')
    .then(() => window.PIXI)
    .catch(error => { pixi = null; throw error; });
  return pixi;
}
