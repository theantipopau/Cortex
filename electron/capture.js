'use strict';
const nodeFs = require('node:fs');
const path = require('node:path');

/** Screenshots to <project>/.cortex/captures. desktopCapturer is Electron's (injected for tests). */
function createCapture({ desktopCapturer, getProjectPath, now = Date.now, fs = nodeFs }) {
  return {
    async capture({ target = 'screen', windowTitle } = {}) {
      const project = getProjectPath();
      if (!project) throw new Error('no project loaded');
      const win = target === 'window';
      if (win && (typeof windowTitle !== 'string' || !windowTitle.trim())) throw new Error('windowTitle is required for target window');
      const sources = await desktopCapturer.getSources({ types: [win ? 'window' : 'screen'], thumbnailSize: { width: 3840, height: 2160 } });
      const src = win ? sources.find((s) => String(s.name).toLowerCase().includes(windowTitle.trim().toLowerCase())) : sources[0];
      if (!src) throw new Error(win ? `no window title contains "${windowTitle}"` : 'no screen found');
      const png = src.thumbnail.toPNG();
      if (!png || !png.length) throw new Error('capture returned an empty image');
      const dir = path.join(project, '.cortex', 'captures');
      fs.mkdirSync(dir, { recursive: true });
      const stamp = new Date(now()).toISOString().replace(/[:.]/g, '-');
      const slug = win ? `-${windowTitle.trim().replace(/[^\w-]+/g, '_').slice(0, 40)}` : '';
      const file = path.join(dir, `${stamp}${slug}.png`);
      fs.writeFileSync(file, png);
      return { path: file };
    },
  };
}

module.exports = { createCapture };
