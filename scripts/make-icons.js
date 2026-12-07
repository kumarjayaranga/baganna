'use strict';
/*
 * Renders public/icon.svg into the PNG and ICO files the app and installer use.
 * Run with: npm run icons   (uses Electron's own Chromium to draw the SVG, so there is nothing else to install)
 */
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const SIZES = [16, 24, 32, 48, 64, 128, 256, 1024];

/** Builds an .ico whose entries are PNG images. */
function ico(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  const dir = Buffer.alloc(16 * images.length);
  let offset = header.length + dir.length;
  images.forEach(({ size, data }, i) => {
    const p = i * 16;
    dir.writeUInt8(size >= 256 ? 0 : size, p);
    dir.writeUInt8(size >= 256 ? 0 : size, p + 1);
    dir.writeUInt16LE(1, p + 4);
    dir.writeUInt16LE(32, p + 6);
    dir.writeUInt32LE(data.length, p + 8);
    dir.writeUInt32LE(offset, p + 12);
    offset += data.length;
  });
  return Buffer.concat([header, dir, ...images.map((i) => i.data)]);
}

app.whenReady().then(async () => {
  const svg = fs.readFileSync(path.join(root, 'public', 'icon.svg'));
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
  await win.loadURL('about:blank');
  const urls = await win.webContents.executeJavaScript(`(async () => {
    const img = new Image();
    img.src = 'data:image/svg+xml;base64,${svg.toString('base64')}';
    await img.decode();
    const out = {};
    for (const size of ${JSON.stringify(SIZES)}) {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = size;
      canvas.getContext('2d').drawImage(img, 0, 0, size, size);
      out[size] = canvas.toDataURL('image/png');
    }
    return out;
  })()`);
  const png = (size) => Buffer.from(urls[size].split(',')[1], 'base64');

  fs.mkdirSync(path.join(root, 'build'), { recursive: true });
  fs.writeFileSync(path.join(root, 'build', 'icon.png'), png(1024));
  fs.writeFileSync(path.join(root, 'build', 'icon.ico'), ico([16, 24, 32, 48, 64, 128, 256].map((size) => ({ size, data: png(size) }))));
  fs.writeFileSync(path.join(root, 'public', 'icon.png'), png(256));
  fs.writeFileSync(path.join(root, 'public', 'favicon.ico'), ico([16, 32, 48].map((size) => ({ size, data: png(size) }))));
  console.log('Icons written to build/ and public/.');
  app.quit();
});
