const { app, BrowserWindow, dialog, ipcMain, protocol, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

// Register privileged custom protocol BEFORE app.whenReady() so ES modules,
// fetch(), and WebAssembly streaming work 100% offline with zero open TCP ports.
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.task': 'application/octet-stream',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

// Allowlist of file paths written during this session so shell.showItemInFolder
// cannot be abused with arbitrary OS paths.
const savedOutputPaths = new Set();

function getResourceDirectories() {
  if (app.isPackaged) {
    return {
      webDir: path.join(process.resourcesPath, 'app-web'),
      modelsDir: path.join(process.resourcesPath, 'offline-models'),
      iconPath: path.join(process.resourcesPath, 'app.ico'),
    };
  }
  return {
    webDir: path.resolve(__dirname, '../dist'),
    modelsDir: path.resolve(__dirname, 'offline-models'),
    iconPath: path.resolve(__dirname, '../public/app.ico'),
  };
}

function safeResolveWithin(baseDir, relativeRequestPath) {
  const cleaned = relativeRequestPath.replace(/^\/+/, '');
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, cleaned);
  if (
    resolvedTarget !== resolvedBase &&
    !resolvedTarget.startsWith(resolvedBase + path.sep)
  ) {
    return null;
  }
  return resolvedTarget;
}

function guessMime(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_TYPES[ext] || 'application/octet-stream';
}

function createResponseFromFile(filePath, isImmutableModel = false) {
  const data = fs.readFileSync(filePath);
  return new Response(data, {
    status: 200,
    headers: {
      'Content-Type': guessMime(filePath),
      'Content-Length': String(data.byteLength),
      // Enables SharedArrayBuffer for multi-threaded SIMD WASM inference offline
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Cache-Control': isImmutableModel ? 'public, max-age=86400, immutable' : 'public, max-age=3600',
    },
  });
}

function registerAppProtocol() {
  const { webDir, modelsDir } = getResourceDirectories();

  protocol.handle('app', (request) => {
    try {
      const url = new URL(request.url);
      let pathname = decodeURIComponent(url.pathname || '/');

      // Serve pre-bundled offline AI models from app://local/models/*
      if (pathname.startsWith('/models/')) {
        const rel = pathname.slice('/models/'.length);
        const modelFile = safeResolveWithin(modelsDir, rel);
        if (modelFile && fs.existsSync(modelFile) && fs.statSync(modelFile).isFile()) {
          return createResponseFromFile(modelFile, true);
        }
        return new Response('Model asset not found', { status: 404 });
      }

      if (pathname === '/' || pathname === '') {
        pathname = '/index.html';
      }

      let targetFile = safeResolveWithin(webDir, pathname);
      if (!targetFile || !fs.existsSync(targetFile) || !fs.statSync(targetFile).isFile()) {
        // SPA fallback to index.html for unknown routes
        targetFile = path.join(webDir, 'index.html');
      }

      if (!fs.existsSync(targetFile)) {
        return new Response('Application bundle missing', { status: 404 });
      }
      return createResponseFromFile(targetFile);
    } catch (err) {
      return new Response(`Protocol error: ${err.message}`, { status: 500 });
    }
  });
}

function registerIpcHandlers() {
  ipcMain.handle('desktop:open-portrait', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const result = await dialog.showOpenDialog(win || undefined, {
      title: 'Select Portrait Photo',
      properties: ['openFile'],
      filters: [
        { name: 'Portrait Images', extensions: ['jpg', 'jpeg', 'png', 'webp'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    });

    if (result.canceled || !result.filePaths.length) {
      return { cancelled: true };
    }

    const filePath = result.filePaths[0];
    const buffer = await fs.promises.readFile(filePath);
    const ext = path.extname(filePath).toLowerCase();
    const mimeType =
      ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';

    return {
      cancelled: false,
      name: path.basename(filePath),
      mimeType,
      bytes: new Uint8Array(buffer),
    };
  });

  ipcMain.handle('desktop:save-print', async (event, payload) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const suggestedName =
      payload && typeof payload.suggestedName === 'string'
        ? path.basename(payload.suggestedName)
        : 'VisaReady.jpg';

    const result = await dialog.showSaveDialog(win || undefined, {
      title: 'Save U.S. Visa Photo Print Sheet (600 DPI)',
      defaultPath: path.join(app.getPath('pictures'), suggestedName),
      filters: [
        { name: 'JPEG Image (600 DPI)', extensions: ['jpg', 'jpeg'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    });

    if (result.canceled || !result.filePath) {
      return { cancelled: true };
    }

    const rawBytes = payload?.bytes;
    if (!rawBytes || !(rawBytes instanceof Uint8Array || Buffer.isBuffer(rawBytes))) {
      throw new Error('Invalid image buffer received for save.');
    }

    await fs.promises.writeFile(result.filePath, Buffer.from(rawBytes));
    savedOutputPaths.add(result.filePath);

    return {
      cancelled: false,
      filePath: result.filePath,
    };
  });

  ipcMain.handle('desktop:open-in-explorer', async (_event, filePath) => {
    if (typeof filePath !== 'string' || !savedOutputPaths.has(filePath)) {
      return false;
    }
    if (!fs.existsSync(filePath)) {
      return false;
    }
    shell.showItemInFolder(filePath);
    return true;
  });
}

function createMainWindow() {
  const { iconPath } = getResourceDirectories();

  const win = new BrowserWindow({
    width: 1180,
    height: 840,
    minWidth: 960,
    minHeight: 700,
    title: 'US Visa Photo Automator',
    backgroundColor: '#121214',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });

  win.setMenuBarVisibility(false);

  // Reveal the dark studio shell as soon as DOM is ready or first paint completes to minimize cold-open delay
  let shown = false;
  const revealWindow = () => {
    if (shown || win.isDestroyed()) return;
    shown = true;
    win.show();
  };
  win.webContents.once('dom-ready', revealWindow);
  win.once('ready-to-show', revealWindow);

  // Prevent navigation to external URLs inside the desktop shell
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  win.loadURL('app://local/index.html');
}

app.whenReady().then(() => {
  registerAppProtocol();
  registerIpcHandlers();
  createMainWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
