/**
 * Scene / web wallpaper adapter for VI All-in-one Launcher.
 *
 * This page is served from `we-scene://local/scene.html` and receives the
 * workshop project folder as `?base=we-scene://local/project/<token>`, which is
 * exactly the shape `webwallgl`'s `httpSource()` expects: it fetches
 * `${base}/project.json` and then dispatches on `project.type` to the scene,
 * web or media pipeline.
 *
 * The page talks back to the launcher through `window.__scene`, so the main
 * window can pause the animation while a modal is open or swap wallpapers
 * without reloading the iframe.
 */
const global = globalThis;

function params() {
  return new URLSearchParams(location.search);
}

function reportDiag(message) {
  try {
    const text = String(message || '').slice(0, 300);
    const img = new Image();
    img.src = `/diag?msg=${encodeURIComponent(text)}`;
  } catch {
    /* diagnostics are best effort */
  }
}

function showHint(text) {
  const hint = document.getElementById('hint');
  if (!hint) return;
  hint.textContent = text;
  hint.classList.add('show');
}

function hideHint() {
  const hint = document.getElementById('hint');
  if (hint) hint.classList.remove('show');
}

/** A `Source` for `type: "web"` wallpapers: WE stores the entry page on disk. */
function webSource(entryUrl) {
  return {
    key: entryUrl,
    async project() {
      return { type: 'web', file: 'index.html', title: 'web' };
    },
    async scenePkg() {
      return null;
    },
    async webEntry() {
      return { url: entryUrl };
    },
    async mediaEntry() {
      return null;
    },
  };
}

async function main() {
  const query = params();
  const base = query.get('base') || '';
  const type = (query.get('type') || 'scene').toLowerCase();
  const fit = query.get('fit') || 'cover';
  const fps = Math.max(5, Math.min(60, Number(query.get('fps')) || 30));
  const dpr = Math.max(0, Math.min(2, Number(query.get('dpr')) || 0));
  const localAssets = query.get('localAssets') || '0';
  const entry = query.get('entry') || '';

  const engine = global.WebWallGL;
  if (!engine || !base) {
    showHint(!engine ? '壁纸引擎未加载' : '缺少壁纸路径');
    global.__TEST = { ok: false, reason: !engine ? 'no-engine' : 'no-base' };
    return;
  }

  const host = document.getElementById('wp');
  const options = {
    fit,
    fps,
    volume: 0,
    renderDpr: dpr,
    autoplay: true,
    mountTimeoutMs: 20000,
    onDiagnostic: (event) => reportDiag(event && event.message ? event.message : event),
  };
  if (localAssets !== '0') options.localAssets = localAssets === '1' ? 'lazy' : localAssets;

  let instance = null;
  try {
    instance = engine.createScene(host, options);
    // `httpSource` already dispatches on `project.type`, so scene, web and
    // media projects all come through the same base URL. The explicit `entry`
    // override only exists for projects whose project.json is missing.
    const source = entry ? webSource(entry) : engine.httpSource(base);
    await instance.load(source);
    hideHint();
    global.__TEST = { ok: true, type, base, fit, fps };
  } catch (error) {
    const message = error && error.message ? error.message : String(error);
    reportDiag(`load failed: ${message}`);
    showHint(`这张壁纸加载失败：${message}`);
    global.__TEST = { ok: false, type, base, error: message };
    // Let the launcher fall back to the project preview so the user is never
    // left with an empty background.
    try {
      global.parent.postMessage({ type: 'launcher-scene-error', message }, '*');
    } catch {
      /* ignore */
    }
    return;
  }

  // Control surface used by the launcher's main window.
  global.__scene = {
    pause() {
      try {
        instance.pause();
      } catch {
        /* ignore */
      }
    },
    resume() {
      try {
        instance.resume();
      } catch {
        /* ignore */
      }
    },
    setFit(next) {
      try {
        instance.setFit(next);
      } catch {
        /* ignore */
      }
    },
    setFps(next) {
      try {
        instance.setFps(Math.max(5, Math.min(60, Number(next) || 30)));
      } catch {
        /* ignore */
      }
    },
    setVolume(next) {
      try {
        instance.setVolume(Math.max(0, Math.min(1, Number(next) || 0)));
      } catch {
        /* ignore */
      }
    },
    stats() {
      try {
        return instance.stats;
      } catch {
        return null;
      }
    },
    destroy() {
      try {
        instance.destroy();
      } catch {
        /* ignore */
      }
      instance = null;
    },
  };

  document.addEventListener('contextmenu', (event) => event.preventDefault());

  // The launcher pauses rendering while its window is hidden.
  addEventListener('message', (event) => {
    const data = event.data;
    if (!data || data.type !== 'launcher-scene-control') return;
    try {
      if (data.action === 'pause') instance.pause();
      else if (data.action === 'resume') instance.resume();
      else if (data.action === 'fit') instance.setFit(data.fit || 'cover');
      else if (data.action === 'fps') instance.setFps(Math.max(5, Math.min(60, Number(data.fps) || 30)));
    } catch {
      /* ignore */
    }
  });

  // Report a light-weight heartbeat to the launcher window. The page is a
  // separate origin, so postMessage is the only way the main window can tell a
  // running scene (frames advancing) from a stalled one.
  const beat = setInterval(() => {
    try {
      const stats = (instance && instance.stats) || {};
      global.parent.postMessage(
        {
          type: 'launcher-scene-stats',
          stats,
          keys: Object.keys(stats),
        },
        '*',
      );
    } catch {
      /* ignore */
    }
  }, 1000);

  addEventListener('pagehide', () => {
    clearInterval(beat);
    try {
      instance && instance.destroy();
    } catch {
      /* ignore */
    }
  });
}

main().catch((error) => {
  reportDiag(`fatal: ${error && error.message ? error.message : error}`);
  showHint('壁纸渲染器启动失败');
  global.__TEST = { ok: false, error: String(error && error.message ? error.message : error) };
});
