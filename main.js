'use strict';
/*
 * Baganna desktop app (Electron).
 * Starts the local server from server.js on a free port and shows it in one window.
 * The page gets no Node access: it talks to the server over 127.0.0.1 like a browser would.
 */
const { app, BrowserWindow, Menu, dialog, shell, session, nativeTheme } = require('electron');
const net = require('net');
const path = require('path');
const backend = require('./server.js');

const APP_ID = 'com.kumarjayaranga.baganna';
const BG = { dark: '#0b0d10', light: '#eef0f3' };
const INK = { dark: '#f2f4f7', light: '#111418' };

let win = null;
let origin = null;
let quitting = false;

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

function theme() {
  return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
}

async function pickFolder(current) {
  const result = await dialog.showOpenDialog(win, {
    title: 'Choose where Baganna saves downloads',
    defaultPath: current,
    properties: ['openDirectory', 'createDirectory'],
  });
  return result.canceled || !result.filePaths.length ? null : result.filePaths[0];
}

function createWindow(url) {
  origin = new URL(url).origin;
  win = new BrowserWindow({
    width: 940,
    height: 860,
    minWidth: 460,
    minHeight: 620,
    show: false,
    title: backend.APP_NAME,
    backgroundColor: BG[theme()],
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#00000000', symbolColor: INK[theme()], height: 44 },
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false },
  });

  // Links never open inside the app window; web links go to the default browser.
  win.webContents.setWindowOpenHandler(({ url: target }) => {
    if (/^https:\/\//i.test(target)) shell.openExternal(target);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, target) => {
    if (new URL(target).origin !== origin) event.preventDefault();
  });

  win.once('ready-to-show', () => win.show());
  win.on('close', (event) => {
    if (quitting || backend.activeCount() === 0) return;
    const choice = dialog.showMessageBoxSync(win, {
      type: 'question',
      buttons: ['Keep downloading', 'Quit anyway'],
      defaultId: 0,
      cancelId: 0,
      title: backend.APP_NAME,
      message: 'Downloads are still running.',
      detail: 'Quitting now cancels them.',
    });
    if (choice === 0) event.preventDefault();
  });
  win.on('closed', () => {
    win = null;
  });
  win.loadURL(url);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.setAppUserModelId(APP_ID);
  Menu.setApplicationMenu(null);

  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });

  nativeTheme.on('updated', () => {
    if (!win) return;
    win.setBackgroundColor(BG[theme()]);
    win.setTitleBarOverlay({ color: '#00000000', symbolColor: INK[theme()], height: 44 });
  });

  app.whenReady().then(async () => {
    // The page may read the clipboard for its Paste button. Nothing else is allowed.
    const allowed = new Set(['clipboard-read', 'clipboard-sanitized-write']);
    const fromApp = (wc) => !!wc && !!origin && new URL(wc.getURL() || 'about:blank').origin === origin;
    session.defaultSession.setPermissionRequestHandler((wc, permission, done) => done(allowed.has(permission) && fromApp(wc)));
    session.defaultSession.setPermissionCheckHandler((wc, permission) => allowed.has(permission) && fromApp(wc));

    try {
      const { url } = await backend.start({ port: await freePort(), pickFolder });
      createWindow(url);
    } catch (err) {
      dialog.showErrorBox(backend.APP_NAME, `Could not start: ${err && err.message ? err.message : err}`);
      app.quit();
    }
  });

  app.on('window-all-closed', () => {
    quitting = true;
    backend.stop();
    app.quit();
  });
  app.on('before-quit', () => {
    quitting = true;
    backend.stop();
  });
}
