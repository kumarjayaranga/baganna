'use strict';
// Run with: npm test   (plain Node, no packages needed)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

// Keep the tests away from any real Baganna data on this computer.
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'baganna-test-'));
process.env.BAGANNA_DATA = path.join(scratch, 'data');
process.env.BAGANNA_DIR = path.join(scratch, 'downloads');
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const { _internals: t } = require('../server.js');

/** Builds a small zip in memory. `entries` is [{ name, data, store }]. */
function makeZip(entries) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const { name, data, store } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const body = store ? data : zlib.deflateRawSync(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(store ? 0 : 8, 8);
    local.writeUInt32LE(zlib.crc32(data), 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(20, 6);
    head.writeUInt16LE(store ? 0 : 8, 10);
    head.writeUInt32LE(zlib.crc32(data), 16);
    head.writeUInt32LE(body.length, 20);
    head.writeUInt32LE(data.length, 24);
    head.writeUInt16LE(nameBuf.length, 28);
    head.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, body);
    central.push(head, nameBuf);
    offset += local.length + nameBuf.length + body.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

test('expectedHash reads "hash  name" checksum lines', () => {
  const a = 'a'.repeat(64);
  const b = 'B'.repeat(64);
  const text = `${a}  yt-dlp\n${b}  yt-dlp.exe\n${'c'.repeat(64)} *other.zip\n`;
  assert.equal(t.expectedHash(text, 'yt-dlp.exe'), 'b'.repeat(64));
  assert.equal(t.expectedHash(text, 'other.zip'), 'c'.repeat(64));
  assert.equal(t.expectedHash(text, 'missing.exe'), null);
});

test('expectedHash reads the PowerShell style file Deno publishes', () => {
  const hash = 'CBA84B26E0DF5AE7F74FC66B86A95B866872A86292EBD84FA1E959927EDD93BF';
  const text = `\r\nAlgorithm : SHA256\r\nHash      : ${hash}\r\nPath      : C:\\a\\deno.zip\r\n\r\n`;
  assert.equal(t.expectedHash(text, 'deno-x86_64-pc-windows-msvc.zip'), hash.toLowerCase());
});

test('validUrl only accepts web links', () => {
  assert.equal(t.validUrl('https://example.com/watch?v=1'), true);
  assert.equal(t.validUrl('  http://example.com/a  '), true);
  assert.equal(t.validUrl('file:///c:/windows/win.ini'), false);
  assert.equal(t.validUrl('--exec calc'), false);
  assert.equal(t.validUrl('javascript:alert(1)'), false);
  assert.equal(t.validUrl(42), false);
  assert.equal(t.validUrl(`https://example.com/${'a'.repeat(3000)}`), false);
});

test('friendlyError turns yt-dlp errors into plain messages', () => {
  assert.match(t.friendlyError('ERROR: Unsupported URL: https://example.com'), /not supported/);
  assert.match(t.friendlyError('ERROR: [youtube] abc: This video is unavailable'), /unavailable/);
  assert.match(t.friendlyError('ERROR: [youtube] abc: Sign in to confirm you’re not a bot'), /not a bot/);
  assert.match(t.friendlyError('ERROR: unable to download video data: HTTP Error 403: Forbidden'), /403/);
  assert.match(t.friendlyError(''), /failed/);
  assert.equal(t.friendlyError('ERROR: [generic] abc123: something odd happened'), 'something odd happened');
});

test('lastErrorLine prefers the last ERROR line', () => {
  assert.equal(t.lastErrorLine('WARNING: a\nERROR: first\nERROR: second\nnoise\n'), 'ERROR: second');
  assert.equal(t.lastErrorLine('just noise\n'), 'just noise');
});

test('shortPath hides the home folder', () => {
  const home = path.join(scratch, 'home');
  assert.equal(t.shortPath(path.join(home, 'Downloads', 'Baganna'), home), path.join('Downloads', 'Baganna'));
  assert.equal(t.shortPath(path.join(scratch, 'elsewhere'), home), path.join(scratch, 'elsewhere'));
});

test('isInside rejects paths outside the folder', () => {
  const dir = path.join(scratch, 'dl');
  assert.equal(t.isInside(dir, path.join(dir, 'a.mp4')), true);
  assert.equal(t.isInside(dir, path.join(dir, 'list', 'b.mp4')), true);
  assert.equal(t.isInside(dir, path.join(dir, '..', 'secret.txt')), false);
  assert.equal(t.isInside(dir, dir), false);
});

test('unzip extracts only the entries it is asked for', async () => {
  const big = Buffer.from('ffmpeg-bytes '.repeat(5000));
  const zipPath = path.join(scratch, 'ok.zip');
  fs.writeFileSync(zipPath, makeZip([
    { name: 'pkg/', data: Buffer.alloc(0), store: true },
    { name: 'pkg/bin/ffmpeg.exe', data: big },
    { name: 'pkg/bin/avutil.dll', data: Buffer.from('dll'), store: true },
    { name: 'pkg/doc/readme.txt', data: Buffer.from('skip me') },
    { name: '../../evil.exe', data: Buffer.from('nope') },
  ]));
  const out = path.join(scratch, 'out');
  const written = await t.unzip(zipPath, (name) => {
    const m = name.match(/^[^/]+\/bin\/([A-Za-z0-9._+-]+\.(?:exe|dll))$/);
    return m ? path.join(out, m[1]) : null;
  });
  assert.deepEqual(written.map((f) => path.basename(f)).sort(), ['avutil.dll', 'ffmpeg.exe']);
  assert.deepEqual(fs.readFileSync(path.join(out, 'ffmpeg.exe')), big);
  assert.equal(fs.readFileSync(path.join(out, 'avutil.dll'), 'utf8'), 'dll');
  assert.deepEqual(fs.readdirSync(out).sort(), ['avutil.dll', 'ffmpeg.exe']);
});

test('unzip refuses a damaged entry', async () => {
  const zip = makeZip([{ name: 'deno.exe', data: Buffer.from('deno-bytes '.repeat(2000)) }]);
  zip.writeUInt32LE(0xdeadbeef, zip.length - 22 - 46 - 'deno.exe'.length + 16); // wrong CRC in the directory
  const zipPath = path.join(scratch, 'bad.zip');
  fs.writeFileSync(zipPath, zip);
  await assert.rejects(t.unzip(zipPath, () => path.join(scratch, 'bad-out', 'deno.exe')), /did not unpack correctly/);
});

test('unzip refuses something that is not a zip', async () => {
  const notZip = path.join(scratch, 'not.zip');
  fs.writeFileSync(notZip, 'hello');
  await assert.rejects(t.unzip(notZip, () => null), /not a zip/);
});

test('quality presets fall back sensibly without FFmpeg', () => {
  const saved = t.engines.ffmpeg;
  try {
    t.engines.ffmpeg = null;
    assert.deepEqual(t.presetArgs('720'), ['-f', 'b', '-S', 'res:720']);
    assert.deepEqual(t.presetArgs('mp3'), ['-f', 'ba[ext=m4a]/ba/b']);
    t.engines.ffmpeg = 'ffmpeg';
    assert.ok(t.presetArgs('best').includes('--merge-output-format'));
    assert.ok(t.presetArgs('mp3').includes('mp3'));
  } finally {
    t.engines.ffmpeg = saved;
  }
});
