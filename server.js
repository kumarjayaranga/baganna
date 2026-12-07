'use strict';
/*
 * Baganna — a small, local video downloader built around yt-dlp.
 * By Kumar Jayaranga. MIT licensed.
 *
 * This file is the whole backend. It uses no npm packages and listens on this
 * computer only (127.0.0.1). Run it on its own to use Baganna in your browser
 * (`node server.js --open`), or let the desktop app (main.js) start it.
 */
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');
const zlib = require('zlib');
const crypto = require('crypto');
const { Transform, Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { spawn, execFile, execFileSync } = require('child_process');

const APP_NAME = 'Baganna';
const APP_VERSION = require('./package.json').version;
const HOST = '127.0.0.1';
const IS_WIN = process.platform === 'win32';
const EXE = IS_WIN ? '.exe' : '';
const MAX_ACTIVE = 2;
const PUBLIC_DIR = path.join(__dirname, 'public');
const TEMP_ROOT = path.join(os.tmpdir(), 'baganna');
const CHILD_ENV = { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' };

// ---------- where things live ----------
function dataDir() {
  if (process.env.BAGANNA_DATA) return path.resolve(process.env.BAGANNA_DATA);
  if (IS_WIN) return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), APP_NAME);
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', APP_NAME);
  return path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'baganna');
}
const DATA_DIR = dataDir();
const ENGINES_DIR = path.join(DATA_DIR, 'engines');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');

function loadSettings() {
  try {
    const s = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
    return s && typeof s === 'object' ? s : {};
  } catch {
    return {};
  }
}
const settings = loadSettings();
function saveSettings() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2));
}

// The save folder: an environment variable wins, then the folder picked in the app, then the default.
const ENV_FOLDER = process.env.BAGANNA_DIR || process.env.VD_DIR || null;
let downloadDir = path.resolve(
  ENV_FOLDER || (typeof settings.folder === 'string' && settings.folder) || path.join(os.homedir(), 'Downloads', APP_NAME),
);

/** "C:\Users\me\Downloads\Baganna" reads better as "Downloads\Baganna". */
function shortPath(p, home = os.homedir()) {
  const rel = path.relative(home, p);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : p;
}

// ---------- the engines ----------
// Baganna drives three programs it does not ship: yt-dlp (downloads), FFmpeg (joins and
// converts) and Deno (a JavaScript runtime yt-dlp needs for YouTube). Each is used from
// Baganna's own engines folder when present, otherwise from PATH.
const engines = { ytdlp: null, ffmpeg: null, deno: null, version: null, managed: { ytdlp: false, ffmpeg: false, deno: false } };
const OWN = {
  ytdlp: path.join(ENGINES_DIR, `yt-dlp${EXE}`),
  ffmpeg: path.join(ENGINES_DIR, 'ffmpeg', `ffmpeg${EXE}`),
  deno: path.join(ENGINES_DIR, `deno${EXE}`),
};

function findOnPath(name) {
  try {
    const out = execFileSync(IS_WIN ? 'where.exe' : 'which', [name], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    return out.split(/\r?\n/).map((s) => s.trim()).find(Boolean) || null;
  } catch {
    return null;
  }
}

function readVersion() {
  if (!engines.ytdlp) return null;
  try {
    return execFileSync(engines.ytdlp, ['--version'], { encoding: 'utf8', windowsHide: true, timeout: 20000 }).trim();
  } catch {
    return null;
  }
}

function resolveEngines() {
  const pathName = { ytdlp: 'yt-dlp', ffmpeg: 'ffmpeg', deno: 'deno' };
  for (const key of Object.keys(OWN)) {
    const mine = fs.existsSync(OWN[key]);
    engines.managed[key] = mine;
    engines[key] = mine ? OWN[key] : findOnPath(pathName[key]);
  }
  engines.version = readVersion();
}

/** yt-dlp needs a JavaScript runtime for YouTube. Deno if we have it, else the Node that runs this file. */
function jsRuntimeArgs() {
  if (engines.deno) return ['--js-runtimes', `deno:${engines.deno}`];
  if (!process.versions.electron) return ['--js-runtimes', `node:${process.execPath}`];
  return [];
}
function hasJsRuntime() {
  return !!engines.deno || !process.versions.electron;
}

// ---------- engine setup (Windows): download, verify, unpack ----------
const CAN_SETUP = IS_WIN && (process.arch === 'x64' || process.arch === 'arm64');
const SOURCES = {
  ytdlp: { label: 'yt-dlp', repo: 'yt-dlp/yt-dlp', asset: 'yt-dlp.exe', sums: 'SHA2-256SUMS', mb: 24 },
  ffmpeg: { label: 'FFmpeg', repo: 'yt-dlp/FFmpeg-Builds', asset: 'ffmpeg-master-latest-win64-gpl-shared.zip', sums: 'checksums.sha256', mb: 93 },
  deno: { label: 'Deno', repo: 'denoland/deno', asset: 'deno-x86_64-pc-windows-msvc.zip', sums: 'deno-x86_64-pc-windows-msvc.zip.sha256sum', mb: 43 },
};
// Engines are only ever fetched from the projects' own GitHub releases.
const DOWNLOAD_HOSTS = /^(github\.com|[a-z0-9-]+\.githubusercontent\.com)$/i;

function httpsGet(url, hops = 0) {
  return new Promise((resolve, reject) => {
    let u;
    try {
      u = new URL(url);
    } catch {
      return reject(new Error('Bad download address.'));
    }
    if (u.protocol !== 'https:' || !DOWNLOAD_HOSTS.test(u.hostname)) return reject(new Error(`Refusing to download from ${u.hostname}.`));
    const req = https.get(u, { headers: { 'User-Agent': `${APP_NAME}/${APP_VERSION}` } }, (res) => {
      const { statusCode, headers } = res;
      if ([301, 302, 303, 307, 308].includes(statusCode) && headers.location) {
        res.resume();
        if (hops >= 5) return reject(new Error('Too many redirects.'));
        return resolve(httpsGet(new URL(headers.location, u).toString(), hops + 1));
      }
      if (statusCode !== 200) {
        res.resume();
        return reject(new Error(`Download failed (HTTP ${statusCode}).`));
      }
      resolve(res);
    });
    req.setTimeout(30000, () => req.destroy(new Error('The download timed out. Check your internet connection.')));
    req.on('error', (e) => reject(/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ENETUNREACH/.test(e.code || '') ? new Error('Could not reach github.com. Check your internet connection.') : e));
  });
}

async function fetchText(url) {
  const res = await httpsGet(url);
  const chunks = [];
  let size = 0;
  for await (const c of res) {
    size += c.length;
    if (size > 256 * 1024) throw new Error('Checksum file is too large.');
    chunks.push(c);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Downloads to `dest`, reports progress, resolves with the file's SHA-256. */
async function downloadFile(url, dest, onProgress) {
  const res = await httpsGet(url);
  const total = Number(res.headers['content-length']) || null;
  const hash = crypto.createHash('sha256');
  let done = 0;
  res.on('data', (c) => {
    hash.update(c);
    done += c.length;
    onProgress(done, total);
  });
  await pipeline(res, fs.createWriteStream(dest));
  return hash.digest('hex');
}

/** Finds the published SHA-256 for `asset` in a checksum file (plain "hash  name" lines, or Deno's "Hash : …"). */
function expectedHash(text, asset) {
  for (const line of String(text).split(/\r?\n/)) {
    const m = line.match(/^([a-f0-9]{64})\s+\*?(.+)$/i);
    if (m && m[2].trim() === asset) return m[1].toLowerCase();
  }
  const m = String(text).match(/^\s*Hash\s*:\s*([a-f0-9]{64})\s*$/im);
  return m ? m[1].toLowerCase() : null;
}

/**
 * A minimal zip reader: extracts the entries `pick(name)` returns a destination for.
 * `pick` decides every output path, so an archive cannot write outside the folder we choose.
 */
async function unzip(zipPath, pick) {
  const fd = await fs.promises.open(zipPath, 'r');
  const written = [];
  try {
    const { size } = await fd.stat();
    const tailLen = Math.min(size, 65557);
    const tail = Buffer.alloc(tailLen);
    await fd.read(tail, 0, tailLen, size - tailLen);
    const eocd = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    if (eocd < 0) throw new Error('The downloaded archive is not a zip file.');
    const count = tail.readUInt16LE(eocd + 10);
    const cdSize = tail.readUInt32LE(eocd + 12);
    const cdOffset = tail.readUInt32LE(eocd + 16);
    if (count === 0xffff || cdOffset === 0xffffffff) throw new Error('This zip format (zip64) is not supported.');
    const cd = Buffer.alloc(cdSize);
    await fd.read(cd, 0, cdSize, cdOffset);

    let p = 0;
    for (let i = 0; i < count; i++) {
      if (cd.readUInt32LE(p) !== 0x02014b50) throw new Error('The downloaded archive is damaged.');
      const method = cd.readUInt16LE(p + 10);
      const crc = cd.readUInt32LE(p + 16);
      const packed = cd.readUInt32LE(p + 20);
      const unpacked = cd.readUInt32LE(p + 24);
      const nameLen = cd.readUInt16LE(p + 28);
      const extraLen = cd.readUInt16LE(p + 30);
      const commentLen = cd.readUInt16LE(p + 32);
      const headerAt = cd.readUInt32LE(p + 42);
      const name = cd.toString('utf8', p + 46, p + 46 + nameLen);
      p += 46 + nameLen + extraLen + commentLen;

      const dest = name.endsWith('/') ? null : pick(name);
      if (!dest) continue;
      if (packed === 0xffffffff || unpacked === 0xffffffff || headerAt === 0xffffffff) throw new Error('This zip format (zip64) is not supported.');
      if (method !== 0 && method !== 8) throw new Error(`Cannot unpack ${name}.`);

      const local = Buffer.alloc(30);
      await fd.read(local, 0, 30, headerAt);
      if (local.readUInt32LE(0) !== 0x04034b50) throw new Error('The downloaded archive is damaged.');
      const dataAt = headerAt + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);

      await fs.promises.mkdir(path.dirname(dest), { recursive: true });
      let sum = 0;
      let bytes = 0;
      const check = new Transform({
        transform(chunk, _enc, cb) {
          sum = zlib.crc32(chunk, sum);
          bytes += chunk.length;
          cb(null, chunk);
        },
      });
      const steps = [];
      if (packed > 0) steps.push(fs.createReadStream(zipPath, { start: dataAt, end: dataAt + packed - 1 }));
      else steps.push(Readable.from([]));
      if (method === 8) steps.push(zlib.createInflateRaw());
      steps.push(check, fs.createWriteStream(dest));
      await pipeline(steps);
      if (bytes !== unpacked || sum !== crc) throw new Error(`${path.basename(dest)} did not unpack correctly.`);
      written.push(dest);
    }
  } finally {
    await fd.close();
  }
  return written;
}

const setup = { state: 'idle', step: null, label: null, percent: null, error: null };

function missingEngines() {
  const out = [];
  if (!engines.ytdlp) out.push('ytdlp');
  if (!engines.ffmpeg) out.push('ffmpeg');
  if (!hasJsRuntime()) out.push('deno');
  return out;
}

async function installEngine(key) {
  const src = SOURCES[key];
  const base = `https://github.com/${src.repo}/releases/latest/download/`;
  setup.step = key;
  setup.label = src.label;
  setup.percent = 0;
  await fs.promises.mkdir(ENGINES_DIR, { recursive: true });

  const part = path.join(ENGINES_DIR, `${src.asset}.part`);
  const report = (done, total) => {
    setup.percent = total ? Math.min(99, Math.floor((done / total) * 100)) : null;
  };
  let want = expectedHash(await fetchText(base + src.sums), src.asset);
  if (!want) throw new Error(`Could not find the published checksum for ${src.label}.`);
  let got = await downloadFile(base + src.asset, part, report);
  if (got !== want) {
    // A new release can land between the two requests. Read the checksum once more before giving up.
    want = expectedHash(await fetchText(base + src.sums), src.asset);
    if (got !== want) {
      await fs.promises.rm(part, { force: true });
      throw new Error(`${src.label} failed its checksum, so it was not installed. Try again.`);
    }
  }

  if (key === 'ytdlp') {
    await fs.promises.rename(part, OWN.ytdlp);
  } else if (key === 'deno') {
    const tmp = `${OWN.deno}.new`;
    const files = await unzip(part, (name) => (name === 'deno.exe' ? tmp : null));
    if (!files.length) throw new Error('The Deno archive did not contain deno.exe.');
    await fs.promises.rename(tmp, OWN.deno);
    await fs.promises.rm(part, { force: true });
  } else {
    // FFmpeg: keep the programs and their libraries from the archive's bin folder, side by side.
    const dir = path.dirname(OWN.ffmpeg);
    const fresh = `${dir}.new`;
    await fs.promises.rm(fresh, { recursive: true, force: true });
    const files = await unzip(part, (name) => {
      const m = name.match(/^[^/]+\/bin\/([A-Za-z0-9._+-]+\.(?:exe|dll))$/);
      return m && m[1].toLowerCase() !== 'ffplay.exe' ? path.join(fresh, m[1]) : null;
    });
    if (!files.some((f) => path.basename(f).toLowerCase() === 'ffmpeg.exe')) throw new Error('The FFmpeg archive did not contain ffmpeg.exe.');
    await fs.promises.rm(dir, { recursive: true, force: true });
    await fs.promises.rename(fresh, dir);
    await fs.promises.rm(part, { force: true });
  }
  setup.percent = 100;
}

function runSetup() {
  if (setup.state === 'running') return;
  if (!CAN_SETUP) {
    setup.state = 'error';
    setup.error = 'Automatic setup is only available on 64-bit Windows.';
    return;
  }
  const todo = missingEngines();
  if (!todo.length) {
    setup.state = 'done';
    return;
  }
  Object.assign(setup, { state: 'running', step: null, label: null, percent: null, error: null });
  (async () => {
    try {
      for (const key of todo) await installEngine(key);
      setup.state = 'done';
    } catch (err) {
      setup.state = 'error';
      setup.error = err && err.message ? err.message : 'Setup failed.';
    } finally {
      setup.step = null;
      setup.label = null;
      setup.percent = null;
      resolveEngines();
    }
  })();
}

// ---------- quality presets ----------
function videoPreset(maxHeight) {
  if (!engines.ffmpeg) {
    // Without FFmpeg we cannot join separate video + audio streams, so take a single file.
    return maxHeight ? ['-f', 'b', '-S', `res:${maxHeight}`] : ['-f', 'b'];
  }
  const args = ['-f', 'bv*+ba/b', '--merge-output-format', 'mp4'];
  // Capped presets prefer H.264 + AAC so the MP4 plays everywhere.
  if (maxHeight) args.push('-S', `res:${maxHeight},vcodec:h264,acodec:m4a`);
  return args;
}
const QUALITIES = { best: null, 1080: 1080, 720: 720, 480: 480, mp3: 'mp3' };
function presetArgs(quality) {
  if (quality === 'mp3') {
    // MP3 needs FFmpeg to convert; without it, save the best audio as-is (usually .m4a).
    return engines.ffmpeg ? ['-f', 'ba/b', '-x', '--audio-format', 'mp3', '--audio-quality', '0'] : ['-f', 'ba[ext=m4a]/ba/b'];
  }
  return videoPreset(QUALITIES[quality]);
}

// ---------- jobs ----------
const jobs = new Map();
const ACTIVE = new Set(['starting', 'downloading', 'processing']);
const FINISHED = new Set(['done', 'error', 'canceled']);
const BOT_CHECK = /confirm you.?re not a bot|sign in to confirm|use --cookies/i;

function newJob({ url, quality, playlist }) {
  const job = {
    id: crypto.randomBytes(6).toString('hex'),
    url,
    quality,
    playlist: !!playlist,
    status: 'queued',
    title: null,
    thumb: null,
    percent: null,
    speed: null,
    eta: null,
    item: null,
    items: null,
    file: null,
    files: [],
    error: null,
    created: Date.now(),
    _dir: downloadDir,
    _child: null,
    _attempts: 0,
    _canceled: false,
    _retryTimer: null,
  };
  jobs.set(job.id, job);
  pump();
  return job;
}

function publicJob(job) {
  const out = {};
  for (const [k, v] of Object.entries(job)) if (!k.startsWith('_')) out[k] = v;
  out.fileName = job.file ? path.basename(job.file) : null;
  return out;
}

function activeCount() {
  let n = 0;
  for (const j of jobs.values()) if (ACTIVE.has(j.status) || j.status === 'queued' || j.status === 'retrying') n++;
  return n;
}

function pump() {
  let active = 0;
  for (const j of jobs.values()) if (ACTIVE.has(j.status)) active++;
  for (const j of jobs.values()) {
    if (active >= MAX_ACTIVE) break;
    if (j.status === 'queued') {
      startJob(j);
      active++;
    }
  }
}

function jobTempDir(job) {
  return path.join(TEMP_ROOT, job.id);
}

function cleanupTemps(job) {
  fs.rm(jobTempDir(job), { recursive: true, force: true }, () => {});
}

/** Removes temp folders a crash left behind. Recent ones may belong to another running copy, so they stay. */
function sweepOldTemps() {
  let names = [];
  try {
    names = fs.readdirSync(TEMP_ROOT);
  } catch {
    return;
  }
  const cutoff = Date.now() - 3 * 24 * 3600 * 1000;
  for (const name of names) {
    const dir = path.join(TEMP_ROOT, name);
    try {
      if (fs.statSync(dir).mtimeMs < cutoff) fs.rm(dir, { recursive: true, force: true }, () => {});
    } catch { /* gone already */ }
  }
}

function startJob(job) {
  if (!engines.ytdlp) {
    job.status = 'error';
    job.error = 'The download engine is not installed yet. See the message at the top.';
    return;
  }
  fs.mkdirSync(job._dir, { recursive: true });
  const outTemplate = job.playlist
    ? '%(playlist_title,playlist_id|Playlist).80B/%(playlist_index|0)03d - %(title).120B [%(id)s].%(ext)s'
    : '%(title).150B [%(id)s].%(ext)s';
  const args = [
    '--newline',
    '--no-colors',
    '--no-simulate',
    '--progress',
    '--no-mtime',
    '--windows-filenames',
    '--no-part',
    '-P', job._dir,
    '-P', `temp:${jobTempDir(job)}`,
    '-o', outTemplate,
    '--progress-template', 'download:VDP %(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s|%(info.playlist_index)s|%(info.n_entries)s',
    '--print', 'video:VDT %(title)s',
    '--print', 'video:VDI %(thumbnail)s',
    '--print', 'after_move:VDF %(filepath)s',
    job.playlist ? '--yes-playlist' : '--no-playlist',
    ...jsRuntimeArgs(),
  ];
  if (engines.ffmpeg) args.push('--ffmpeg-location', path.dirname(engines.ffmpeg));
  args.push(...presetArgs(job.quality));
  args.push('--', job.url);

  job.status = 'starting';
  job.error = null;
  const child = spawn(engines.ytdlp, args, { env: CHILD_ENV, windowsHide: true });
  job._child = child;

  let outBuf = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    outBuf += chunk;
    let idx;
    while ((idx = outBuf.indexOf('\n')) >= 0) {
      const line = outBuf.slice(0, idx).replace(/\r$/, '');
      outBuf = outBuf.slice(idx + 1);
      if (line) handleLine(job, line);
    }
  });
  let errBuf = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    errBuf = (errBuf + chunk).slice(-8000);
  });

  child.on('error', (err) => {
    job.status = 'error';
    job.error = `Could not start yt-dlp: ${err.message}`;
    job._child = null;
    pump();
  });
  child.on('close', (code) => {
    if (outBuf.trim()) handleLine(job, outBuf.trim());
    job._child = null;
    job.speed = null;
    job.eta = null;
    if (job._canceled) {
      job.status = 'canceled';
      cleanupTemps(job);
    } else if (code === 0 || (job.playlist && job.files.length > 0)) {
      job.status = 'done';
      job.percent = 100;
      if (code !== 0) job.error = 'Some videos in the playlist could not be downloaded.';
      if (!job.file) {
        job.status = 'error';
        job.error = 'Nothing was downloaded from that link.';
      }
      cleanupTemps(job);
    } else {
      const raw = lastErrorLine(errBuf);
      // Sites sometimes refuse a download link for a moment. A fresh attempt gets fresh links.
      if (job._attempts < 2 && !BOT_CHECK.test(raw) && /HTTP Error (403|429|5\d\d)|timed out|connection (reset|aborted)|incomplete/i.test(raw)) {
        job._attempts++;
        job.status = 'retrying';
        job.percent = null;
        job._retryTimer = setTimeout(() => {
          job._retryTimer = null;
          if (job.status === 'retrying') startJob(job);
        }, 2500);
        return;
      }
      job.status = 'error';
      job.error = friendlyError(raw);
      cleanupTemps(job);
    }
    pump();
  });
}

function handleLine(job, line) {
  if (line.startsWith('VDP ')) {
    const [pct, speed, eta, idx, n] = line.slice(4).split('|').map((s) => s.trim());
    const p = parseFloat(pct);
    if (!Number.isNaN(p)) job.percent = Math.max(0, Math.min(100, p));
    job.speed = speed && !/^(NA|Unknown)/i.test(speed) ? speed : null;
    job.eta = eta && !/^(NA|Unknown)/i.test(eta) ? eta : null;
    job.item = /^\d+$/.test(idx) ? Number(idx) : null;
    job.items = /^\d+$/.test(n) ? Number(n) : null;
    if (job.status !== 'processing' || p < 100) job.status = 'downloading';
    return;
  }
  if (line.startsWith('VDT ')) {
    const t = line.slice(4).trim();
    if (t && t !== 'NA') job.title = t;
    return;
  }
  if (line.startsWith('VDI ')) {
    const t = line.slice(4).trim();
    if (/^https:\/\//.test(t)) job.thumb = t;
    return;
  }
  if (line.startsWith('VDF ')) {
    const f = line.slice(4).trim();
    if (f && f !== 'NA') {
      job.file = f;
      job.files.push(f);
    }
    return;
  }
  if (/^\[(Merger|ExtractAudio|VideoConvertor|FixupM3u8|FixupM4a|FixupStretched|Metadata)\]/.test(line)) {
    job.status = 'processing';
    job.speed = null;
    job.eta = null;
  }
}

function lastErrorLine(text) {
  const lines = String(text || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const err = [...lines].reverse().find((l) => l.startsWith('ERROR:'));
  return err || lines[lines.length - 1] || '';
}

function friendlyError(raw) {
  const r = String(raw || '');
  if (!r) return 'The download failed. Try again, or click "Update engine".';
  if (/Unsupported URL/i.test(r)) return 'This site or link is not supported.';
  if (BOT_CHECK.test(r)) return 'The site asked for a login or a "not a bot" check. This link can\'t be downloaded right now.';
  if (/Private video|members-only|This video is private/i.test(r)) return 'This video is private or members-only.';
  if (/login required|log in|sign in/i.test(r)) return 'This video needs a login to watch, so it can\'t be downloaded.';
  if (/Video unavailable|video is unavailable|has been removed|not available/i.test(r)) return 'This video is unavailable (removed, blocked in your country, or private).';
  if (/DRM/i.test(r)) return 'This video is DRM-protected and can\'t be downloaded.';
  if (/HTTP Error 404/i.test(r)) return 'The link was not found (404). Check the link.';
  if (/HTTP Error 403/i.test(r)) return 'The site refused the download (403). Try again, or click "Update engine".';
  if (/Unable to download webpage|getaddrinfo|Name or service not known|timed out/i.test(r)) return 'Could not reach the site. Check your internet connection.';
  if (/ffmpeg/i.test(r)) return 'FFmpeg failed while joining or converting the file.';
  const cleaned = r.replace(/^ERROR:\s*/, '').replace(/^\[[^\]]+\]\s*[^:]*:\s*/, '');
  return cleaned.length > 300 ? cleaned.slice(0, 300) + '…' : cleaned;
}

function killTree(child, wait) {
  if (!child || child.exitCode !== null) return;
  if (IS_WIN) {
    const args = ['/pid', String(child.pid), '/T', '/F'];
    if (!wait) return void execFile('taskkill', args, { windowsHide: true }, () => {});
    try {
      execFileSync('taskkill', args, { windowsHide: true, stdio: 'ignore', timeout: 5000 });
    } catch { /* it had already exited */ }
  } else {
    child.kill('SIGTERM');
  }
}

function cancelJob(job) {
  if (job.status === 'queued' || job.status === 'retrying') {
    if (job._retryTimer) clearTimeout(job._retryTimer);
    job._retryTimer = null;
    job.status = 'canceled';
    cleanupTemps(job);
    pump();
    return;
  }
  if (ACTIVE.has(job.status) && job._child) {
    job._canceled = true;
    killTree(job._child);
  }
}

// ---------- link preview ----------
let infoChild = null;
function getInfo(url) {
  return new Promise((resolve) => {
    if (!engines.ytdlp) return resolve({ error: 'The download engine is not installed yet.' });
    if (infoChild) killTree(infoChild);
    const args = ['-J', '--flat-playlist', '--no-playlist', '--no-warnings', '--skip-download', '--playlist-items', '1:200', ...jsRuntimeArgs(), '--', url];
    const child = spawn(engines.ytdlp, args, { env: CHILD_ENV, windowsHide: true });
    infoChild = child;
    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (c) => { if (out.length < 20e6) out += c; });
    child.stderr.on('data', (c) => { err = (err + c).slice(-4000); });
    const timer = setTimeout(() => killTree(child), 45000);
    child.on('error', (e) => { clearTimeout(timer); resolve({ error: e.message }); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (infoChild === child) infoChild = null;
      if (code !== 0) return resolve({ error: friendlyError(lastErrorLine(err)) });
      try {
        const j = JSON.parse(out);
        const thumbs = Array.isArray(j.thumbnails) ? j.thumbnails.filter((t) => t && /^https?:/.test(t.url)) : [];
        const thumb = j.thumbnail && /^https?:/.test(j.thumbnail) ? j.thumbnail : (thumbs.length ? thumbs[thumbs.length - 1].url : null);
        const isPlaylist = j._type === 'playlist';
        resolve({
          title: j.title || null,
          uploader: j.uploader || j.channel || null,
          duration: typeof j.duration === 'number' ? j.duration : null,
          site: j.extractor_key || j.extractor || null,
          thumbnail: thumb,
          isPlaylist,
          count: isPlaylist ? (j.playlist_count || (Array.isArray(j.entries) ? j.entries.length : null)) : null,
          hasList: !isPlaylist && /[?&]list=/.test(url),
        });
      } catch {
        resolve({ error: 'Could not read the link details.' });
      }
    });
  });
}

// ---------- engine update ----------
let updating = false;
function updateEngine() {
  return new Promise((resolve) => {
    if (!engines.ytdlp) return resolve({ ok: false, message: 'The download engine is not installed yet.' });
    if (updating) return resolve({ ok: false, message: 'Already updating.' });
    updating = true;
    execFile(engines.ytdlp, ['-U'], { env: CHILD_ENV, windowsHide: true, timeout: 180000 }, (err, stdout, stderr) => {
      updating = false;
      const text = `${stdout || ''}\n${stderr || ''}`;
      const before = engines.version;
      engines.version = readVersion();
      if (/is up to date/i.test(text)) return resolve({ ok: true, message: `Already up to date (${engines.version}).` });
      if (before !== engines.version && engines.version) return resolve({ ok: true, message: `Updated to ${engines.version}.` });
      if (/winget/i.test(text)) return resolve({ ok: false, message: 'Update with: winget upgrade yt-dlp.yt-dlp' });
      if (/pip/i.test(text)) return resolve({ ok: false, message: 'Update with: pip install -U yt-dlp' });
      resolve({ ok: !err, message: err ? 'Update failed. Check your internet connection.' : `Version ${engines.version}.` });
    });
  });
}

// ---------- open folder ----------
function isInside(dir, p) {
  const rel = path.relative(path.resolve(dir), path.resolve(p));
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}
function openFolder(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const cmd = IS_WIN ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  spawn(cmd, [dir], { detached: true, stdio: 'ignore' }).unref();
}
function showInFolder(job) {
  if (job && job.file && isInside(job._dir, job.file) && fs.existsSync(job.file)) {
    if (IS_WIN) return spawn('explorer.exe', [`/select,${path.resolve(job.file)}`], { detached: true, stdio: 'ignore' }).unref();
    return openFolder(path.dirname(job.file));
  }
  openFolder(job ? job._dir : downloadDir);
}

// ---------- http ----------
const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/icon.svg': ['icon.svg', 'image/svg+xml'],
  '/favicon.ico': ['favicon.ico', 'image/x-icon'],
  '/icon.png': ['icon.png', 'image/png'],
};
const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; img-src 'self' https: data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
};

function send(res, status, body, type = 'application/json; charset=utf-8') {
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': type, ...SECURITY_HEADERS });
  res.end(data);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 16 * 1024) {
        reject(new Error('Request too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch {
        reject(new Error('Bad JSON'));
      }
    });
    req.on('error', reject);
  });
}

function validUrl(u) {
  if (typeof u !== 'string' || u.length > 2000) return false;
  try {
    const x = new URL(u.trim());
    return x.protocol === 'http:' || x.protocol === 'https:';
  } catch {
    return false;
  }
}

let hooks = {};
let port = null;

function status() {
  return {
    app: APP_NAME,
    version: APP_VERSION,
    ytdlp: engines.version,
    ffmpeg: !!engines.ffmpeg,
    jsRuntime: hasJsRuntime(),
    missing: missingEngines().map((k) => ({ key: k, label: SOURCES[k].label, mb: SOURCES[k].mb })),
    canSetup: CAN_SETUP,
    setup: { ...setup },
    folder: downloadDir,
    folderLabel: shortPath(downloadDir),
    canPickFolder: typeof hooks.pickFolder === 'function' && !ENV_FOLDER,
    desktop: !!process.versions.electron,
  };
}

async function handle(req, res) {
  // Only answer this computer's own browser, so other websites can't drive the app.
  const host = String(req.headers.host || '').toLowerCase();
  if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return send(res, 403, 'Forbidden', 'text/plain');
  const route = (req.url || '/').split('?')[0];

  if (req.method === 'GET') {
    if (STATIC[route]) {
      const [file, type] = STATIC[route];
      return fs.readFile(path.join(PUBLIC_DIR, file), (err, data) => (err ? send(res, 404, 'Not found', 'text/plain') : send(res, 200, data, type)));
    }
    if (route === '/api/status') return send(res, 200, status());
    if (route === '/api/jobs') return send(res, 200, [...jobs.values()].sort((a, b) => b.created - a.created).map(publicJob));
    return send(res, 404, 'Not found', 'text/plain');
  }

  if (req.method !== 'POST') return send(res, 405, 'Method not allowed', 'text/plain');
  const origin = req.headers.origin;
  if (origin && origin !== `http://127.0.0.1:${port}` && origin !== `http://localhost:${port}`) return send(res, 403, { error: 'Forbidden' });
  if (!/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) return send(res, 415, { error: 'JSON only' });

  let body;
  try {
    body = await readJson(req);
  } catch (e) {
    return send(res, 400, { error: e.message });
  }

  if (route === '/api/info') {
    if (!validUrl(body.url)) return send(res, 400, { error: 'That does not look like a web link.' });
    return send(res, 200, await getInfo(body.url.trim()));
  }
  if (route === '/api/download') {
    if (!validUrl(body.url)) return send(res, 400, { error: 'Paste a full link that starts with https://' });
    const quality = String(body.quality || 'best');
    if (!Object.prototype.hasOwnProperty.call(QUALITIES, quality)) return send(res, 400, { error: 'Unknown quality.' });
    if (!engines.ytdlp) return send(res, 503, { error: 'The download engine is not installed yet.' });
    const job = newJob({ url: body.url.trim(), quality, playlist: !!body.playlist });
    return send(res, 200, publicJob(job));
  }
  if (route === '/api/cancel') {
    const job = jobs.get(String(body.id || ''));
    if (!job) return send(res, 404, { error: 'No such download.' });
    cancelJob(job);
    return send(res, 200, { ok: true });
  }
  if (route === '/api/clear') {
    for (const [id, j] of jobs) if (FINISHED.has(j.status)) jobs.delete(id);
    return send(res, 200, { ok: true });
  }
  if (route === '/api/open') {
    const job = body.id ? jobs.get(String(body.id)) : null;
    showInFolder(job);
    return send(res, 200, { ok: true });
  }
  if (route === '/api/update') return send(res, 200, await updateEngine());
  if (route === '/api/setup') {
    runSetup();
    return send(res, 200, status());
  }
  if (route === '/api/folder') {
    // The folder is chosen in the desktop app's own dialog; the page never sends a path.
    if (typeof hooks.pickFolder !== 'function' || ENV_FOLDER) return send(res, 400, { error: 'The folder can only be changed in the desktop app.' });
    const picked = await hooks.pickFolder(downloadDir);
    if (picked && typeof picked === 'string' && path.isAbsolute(picked)) {
      downloadDir = path.resolve(picked);
      settings.folder = downloadDir;
      try {
        saveSettings();
      } catch { /* the choice still holds for this run */ }
    }
    return send(res, 200, status());
  }
  return send(res, 404, { error: 'Not found' });
}

let server = null;
let stopped = false;

function openBrowser(url) {
  const cmd = IS_WIN ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  spawn(cmd, [url], { detached: true, stdio: 'ignore' }).unref();
}

/**
 * Starts Baganna's local server.
 * @param {{ port?: number, pickFolder?: (current: string) => Promise<string|null> }} [options]
 * @returns {Promise<{ url: string, port: number }>}
 */
function start(options = {}) {
  hooks = { pickFolder: options.pickFolder };
  port = Number(options.port) || Number(process.env.PORT) || 5178;
  resolveEngines();
  return new Promise((resolve, reject) => {
    server = http.createServer((req, res) => {
      handle(req, res).catch(() => {
        if (!res.headersSent) send(res, 500, { error: 'Something went wrong.' });
        else res.end();
      });
    });
    server.once('error', reject);
    server.listen(port, HOST, () => {
      stopped = false;
      sweepOldTemps();
      try {
        fs.mkdirSync(downloadDir, { recursive: true });
      } catch { /* created again when a download starts */ }
      resolve({ url: `http://${HOST}:${port}/`, port });
    });
  });
}

function stop() {
  if (stopped) return;
  stopped = true;
  const unfinished = [];
  for (const j of jobs.values()) {
    if (j._retryTimer) clearTimeout(j._retryTimer);
    if (ACTIVE.has(j.status) || j.status === 'queued' || j.status === 'retrying') unfinished.push(jobTempDir(j));
    if (j._child) killTree(j._child, true);
  }
  if (infoChild) killTree(infoChild, true);
  if (server) server.close();
  // A half-downloaded file is no use after quitting. The engines can take a moment to let go of it.
  for (const dir of unfinished) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
    } catch { /* cleared at a later start */ }
  }
}

module.exports = {
  APP_NAME,
  start,
  stop,
  activeCount,
  // Exposed for the tests in test/.
  _internals: { expectedHash, friendlyError, validUrl, shortPath, unzip, isInside, presetArgs, engines, lastErrorLine },
};

// ---------- run directly: use Baganna in the browser ----------
if (require.main === module) {
  const wantOpen = process.argv.includes('--open');
  start()
    .then(({ url }) => {
      console.log('');
      console.log(`  ${APP_NAME} is running.`);
      console.log(`  Open: ${url}`);
      console.log(`  Saves to: ${downloadDir}`);
      console.log(`  yt-dlp: ${engines.version || 'NOT FOUND'}   ffmpeg: ${engines.ffmpeg ? 'found' : 'NOT FOUND'}`);
      console.log('');
      console.log('  Keep this window open while downloading. Close it to stop.');
      if (wantOpen) openBrowser(url);
    })
    .catch((err) => {
      const url = `http://${HOST}:${port}/`;
      if (err.code === 'EADDRINUSE' && wantOpen) {
        // Probably already running in another window: just show it.
        console.log(`${APP_NAME} is already running. Opening ${url}`);
        openBrowser(url);
        setTimeout(() => process.exit(0), 500);
        return;
      }
      console.error(err.code === 'EADDRINUSE' ? `Port ${port} is already in use.` : err);
      process.exit(1);
    });
  const shutdown = () => {
    stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
