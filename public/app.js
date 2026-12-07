'use strict';
/* Baganna by Kumar Jayaranga — the page. Talks to server.js on this computer only. */
(() => {
  const $ = (id) => document.getElementById(id);
  const els = {
    engine: $('engine'), form: $('form'), url: $('url'), paste: $('paste'),
    setup: $('setup'), setupTitle: $('setup-title'), setupText: $('setup-text'), setupBar: $('setup-bar'),
    setupGo: $('setup-go'), setupNote: $('setup-note'),
    preview: $('preview'), thumb: $('thumb'), pvTitle: $('pv-title'), pvMeta: $('pv-meta'), hint: $('hint'),
    seg: $('seg'), segThumb: $('seg-thumb'),
    plrow: $('plrow'), playlist: $('playlist'), pltext: $('pltext'), go: $('go'),
    clear: $('clear'), empty: $('empty'), jobs: $('jobs'),
    folder: $('folder'), openfolder: $('openfolder'), changefolder: $('changefolder'),
    update: $('update'), updateMsg: $('update-msg'), version: $('version'),
  };

  // Inside the desktop app the window has no title bar of its own, so leave room for one.
  if (/\bElectron\//.test(navigator.userAgent)) document.documentElement.classList.add('desktop');

  async function api(path, body) {
    const opts = body === undefined
      ? {}
      : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
    const res = await fetch(path, opts);
    let data = null;
    try { data = await res.json(); } catch { /* not JSON */ }
    if (!res.ok) throw new Error((data && data.error) || `Request failed (${res.status})`);
    return data;
  }

  function looksLikeUrl(s) {
    try {
      const u = new URL(s.trim());
      return u.protocol === 'http:' || u.protocol === 'https:';
    } catch {
      return false;
    }
  }

  function fmtDuration(sec) {
    if (typeof sec !== 'number' || !isFinite(sec)) return null;
    sec = Math.round(sec);
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
  }

  function joinNames(names) {
    if (names.length < 2) return names.join('');
    return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  }

  function setHint(text, isError) {
    els.hint.textContent = text || '';
    els.hint.classList.toggle('err', !!isError);
  }

  // ---------- glass details ----------
  // The quality control's thumb slides under the chosen option.
  function moveThumb() {
    const input = els.seg.querySelector('input:checked');
    if (!input) return;
    const label = input.parentElement;
    els.segThumb.style.width = `${label.offsetWidth}px`;
    els.segThumb.style.transform = `translateX(${label.offsetLeft}px)`;
    requestAnimationFrame(() => els.seg.classList.add('ready'));
  }
  els.seg.addEventListener('change', moveThumb);
  new ResizeObserver(moveThumb).observe(els.seg);

  // The highlight on the main panel follows the pointer, like light moving across glass.
  for (const el of document.querySelectorAll('[data-glow]')) {
    el.addEventListener('pointermove', (e) => {
      const r = el.getBoundingClientRect();
      el.style.setProperty('--mx', `${e.clientX - r.left}px`);
      el.style.setProperty('--my', `${e.clientY - r.top}px`);
    });
    el.addEventListener('pointerleave', () => {
      el.style.removeProperty('--mx');
      el.style.removeProperty('--my');
    });
  }

  // ---------- status / setup ----------
  let ready = false;
  let statusTimer = null;

  function manualSetupText() {
    const p = navigator.platform || '';
    if (/Win/i.test(p)) return ['Install them from PowerShell, then reopen Baganna:', 'winget install yt-dlp.yt-dlp Gyan.FFmpeg'];
    if (/Mac/i.test(p)) return ['Install them from Terminal, then reopen Baganna:', 'brew install yt-dlp ffmpeg'];
    return ['Install yt-dlp and ffmpeg with your package manager, then reopen Baganna.', null];
  }

  function renderSetup(s) {
    const missing = s.missing || [];
    const st = s.setup || {};
    const names = joinNames(missing.map((m) => m.label));
    const mb = missing.reduce((sum, m) => sum + m.mb, 0);
    const show = (title, text, { button, note, bar, bad } = {}) => {
      els.setupTitle.textContent = title;
      els.setupText.replaceChildren(...[].concat(text));
      els.setupGo.hidden = !button;
      if (button) els.setupGo.textContent = button;
      els.setupNote.textContent = note || '';
      els.setupBar.hidden = bar === undefined;
      if (bar !== undefined) {
        const known = typeof bar === 'number';
        els.setupBar.classList.toggle('busy', !known);
        els.setupBar.firstElementChild.style.width = known ? `${bar}%` : '';
      }
      els.setup.classList.toggle('bad', !!bad);
      els.setup.hidden = false;
    };

    if (st.state === 'running') {
      const text = st.label ? `Downloading ${st.label}${st.percent !== null ? ` · ${st.percent}%` : '…'}` : 'Starting…';
      return show('Setting up Baganna', text, { bar: st.percent === null ? null : st.percent, note: 'Keep Baganna open. This happens once.' });
    }
    if (!missing.length) {
      els.setup.hidden = true;
      return;
    }
    if (st.state === 'error') {
      return show('Setup did not finish', st.error || 'Something went wrong.', { button: s.canSetup ? 'Try again' : null, bad: true });
    }
    if (!s.canSetup) {
      const [line, command] = manualSetupText();
      const parts = [`Baganna needs ${names} to work. ${line} `];
      if (command) {
        const code = document.createElement('code');
        code.textContent = command;
        parts.push(code);
      }
      return show(`${names} ${missing.length > 1 ? 'are' : 'is'} not installed`, parts);
    }
    if (!s.ytdlp) {
      return show(
        'One-time setup',
        `Baganna uses ${names} to fetch and convert video. They are free, come straight from their official GitHub releases, and are checked before use.`,
        { button: 'Set up now', note: `About ${mb} MB` },
      );
    }
    const why = missing.map((m) => (m.key === 'ffmpeg' ? 'High quality video and MP3 need FFmpeg.' : 'YouTube needs Deno to offer every quality.')).join(' ');
    show(`${names} ${missing.length > 1 ? 'are' : 'is'} missing`, why, { button: 'Install now', note: `About ${mb} MB` });
  }

  function applyStatus(s) {
    document.documentElement.classList.toggle('desktop', !!s.desktop);
    els.version.textContent = `${s.app} ${s.version}`;
    els.folder.textContent = s.folderLabel;
    els.folder.title = s.folder;
    els.changefolder.hidden = !s.canPickFolder;
    els.engine.hidden = !s.ytdlp;
    if (s.ytdlp) els.engine.textContent = `yt-dlp ${s.ytdlp}`;
    renderSetup(s);
    const running = s.setup && s.setup.state === 'running';
    ready = !!s.ytdlp && !running;
    els.go.disabled = !ready;
    els.update.disabled = !s.ytdlp || running;
    clearTimeout(statusTimer);
    if (running) statusTimer = setTimeout(loadStatus, 600);
  }

  async function loadStatus() {
    try {
      applyStatus(await api('/api/status'));
    } catch {
      setHint('Lost contact with Baganna. Is it still open?', true);
    }
  }

  els.setupGo.addEventListener('click', async () => {
    els.setupGo.disabled = true;
    try {
      applyStatus(await api('/api/setup', {}));
    } catch (e) {
      els.setupNote.textContent = e.message;
    } finally {
      els.setupGo.disabled = false;
    }
  });

  // ---------- link preview ----------
  let infoTimer = null;
  let infoSeq = 0;
  function resetPreview() {
    els.preview.hidden = true;
    els.thumb.hidden = true;
    els.thumb.removeAttribute('src');
    els.pvTitle.textContent = '';
    els.pvMeta.textContent = '';
    els.plrow.hidden = true;
    els.playlist.checked = false;
  }

  async function checkLink() {
    const url = els.url.value.trim();
    const seq = ++infoSeq;
    resetPreview();
    if (!url) { setHint(''); return; }
    if (!looksLikeUrl(url)) { setHint('Paste a full link that starts with https://', true); return; }
    if (!ready) return;
    setHint('Checking the link…');
    try {
      const info = await api('/api/info', { url });
      if (seq !== infoSeq) return;
      if (info.error) { setHint(info.error, true); return; }
      setHint('');
      els.pvTitle.textContent = info.title || 'Untitled';
      const meta = [];
      if (info.isPlaylist && info.count) meta.push(`Playlist · ${info.count} videos`);
      if (info.uploader) meta.push(info.uploader);
      const d = fmtDuration(info.duration);
      if (d) meta.push(d);
      if (info.site) meta.push(info.site);
      els.pvMeta.textContent = meta.join(' · ');
      if (info.thumbnail) {
        els.thumb.src = info.thumbnail;
        els.thumb.hidden = false;
      }
      els.preview.hidden = false;
      if (info.isPlaylist) {
        els.plrow.hidden = false;
        els.playlist.checked = true;
        els.pltext.textContent = info.count ? `Download all ${info.count} videos in this playlist` : 'Download the whole playlist';
      } else if (info.hasList) {
        els.plrow.hidden = false;
        els.playlist.checked = false;
        els.pltext.textContent = 'This video is in a playlist. Download the whole playlist';
      }
    } catch (e) {
      if (seq === infoSeq) setHint(e.message, true);
    }
  }
  function scheduleCheck(delay) {
    clearTimeout(infoTimer);
    infoTimer = setTimeout(checkLink, delay);
  }
  els.thumb.addEventListener('error', () => { els.thumb.hidden = true; });
  els.url.addEventListener('input', () => scheduleCheck(700));
  els.url.addEventListener('paste', () => scheduleCheck(50));

  els.paste.addEventListener('click', async () => {
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (!text) { setHint('The clipboard is empty.', true); return; }
      els.url.value = text;
      scheduleCheck(0);
    } catch {
      setHint('Couldn\'t read the clipboard. Click the box and press Ctrl+V.', true);
      els.url.focus();
    }
  });

  // ---------- start a download ----------
  function selectedQuality() {
    const r = els.form.querySelector('input[name="quality"]:checked');
    return r ? r.value : 'best';
  }

  async function startDownload(params) {
    await api('/api/download', params);
    refreshJobs(true);
  }

  els.form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const url = els.url.value.trim();
    if (!looksLikeUrl(url)) {
      setHint('Paste a full link that starts with https://', true);
      els.url.focus();
      return;
    }
    els.go.disabled = true;
    try {
      await startDownload({ url, quality: selectedQuality(), playlist: !els.plrow.hidden && els.playlist.checked });
      els.url.value = '';
      infoSeq++;
      resetPreview();
      setHint('Added. You can paste another link.');
      els.url.focus();
    } catch (e) {
      setHint(e.message, true);
    } finally {
      els.go.disabled = !ready;
    }
  });

  // ---------- downloads list ----------
  const QUALITY_LABEL = { best: 'Best', 1080: '1080p', 720: '720p', 480: '480p', mp3: 'MP3' };
  const WORKING = ['queued', 'starting', 'downloading', 'processing', 'retrying'];
  const FINISHED = ['done', 'error', 'canceled'];

  function statusText(j) {
    const q = QUALITY_LABEL[j.quality] || j.quality;
    const prefix = j.items && j.items > 1 ? `Video ${j.item || '?'} of ${j.items} · ` : '';
    switch (j.status) {
      case 'queued': return `Waiting… · ${q}`;
      case 'starting': return `Starting… · ${q}`;
      case 'retrying': return 'The site hiccupped. Trying again…';
      case 'processing': return `${prefix}Finishing up (joining / converting)…`;
      case 'downloading': {
        if (j.percent !== null && j.percent >= 100) return `${prefix}Finishing up…`;
        const parts = [];
        if (j.percent !== null) parts.push(`${j.percent.toFixed(1)}%`);
        if (j.speed) parts.push(j.speed);
        if (j.eta) parts.push(`${j.eta} left`);
        return prefix + (parts.join(' · ') || 'Downloading…');
      }
      case 'done': {
        const n = j.files.length;
        const base = n > 1 ? `Saved ${n} files` : `Saved · ${j.fileName || ''}`;
        return j.error ? `${base} · ${j.error}` : base;
      }
      case 'canceled': return 'Canceled';
      case 'error': return j.error || 'Failed';
      default: return j.status;
    }
  }

  function button(label, onClick) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn small';
    b.textContent = label;
    b.addEventListener('click', onClick);
    return b;
  }

  // Each download keeps its own row, updated in place so thumbnails and animations don't restart.
  const rows = new Map();

  function createRow(j) {
    const li = document.createElement('li');
    const top = document.createElement('div');
    top.className = 'job-top';
    const thumb = document.createElement('div');
    thumb.className = 'job-thumb';
    const main = document.createElement('div');
    main.className = 'job-main';
    const title = document.createElement('p');
    title.className = 'job-title';
    const meta = document.createElement('p');
    meta.className = 'job-meta';
    main.append(title, meta);
    const actions = document.createElement('div');
    actions.className = 'job-actions';
    top.append(thumb, main, actions);
    const bar = document.createElement('div');
    bar.className = 'bar';
    const fill = document.createElement('i');
    bar.append(fill);
    li.append(top, bar);
    return { li, thumb, title, meta, actions, bar, fill, kind: null, thumbUrl: null, id: j.id, job: j };
  }

  function updateRow(row, j) {
    row.job = j;
    row.li.className = `glass job ${j.status}${row.kind === null ? ' fresh' : ''}`;
    row.title.textContent = j.title || j.url;
    row.title.title = j.title ? `${j.title}\n${j.url}` : j.url;
    row.meta.textContent = statusText(j);

    if (j.thumb && j.thumb !== row.thumbUrl) {
      row.thumbUrl = j.thumb;
      const img = document.createElement('img');
      img.alt = '';
      img.referrerPolicy = 'no-referrer';
      img.addEventListener('error', () => img.remove());
      img.src = j.thumb;
      row.thumb.replaceChildren(img);
    }

    const kind = WORKING.includes(j.status) ? 'working' : j.status === 'done' ? 'done' : 'failed';
    if (kind !== row.kind) {
      row.kind = kind;
      if (kind === 'working') {
        row.actions.replaceChildren(button('Cancel', () => api('/api/cancel', { id: row.id }).then(() => refreshJobs(true)).catch(() => {})));
      } else if (kind === 'done') {
        row.actions.replaceChildren(button('Show file', () => api('/api/open', { id: row.id }).catch(() => {})));
      } else {
        row.actions.replaceChildren(button('Try again', () => {
          const { url, quality, playlist } = row.job;
          startDownload({ url, quality, playlist }).catch((e) => setHint(e.message, true));
        }));
      }
    }

    row.bar.hidden = kind !== 'working';
    if (kind === 'working') {
      const known = j.status === 'downloading' && j.percent !== null && j.percent < 100;
      row.bar.classList.toggle('busy', !known);
      row.fill.style.width = known ? `${j.percent}%` : '';
    }
  }

  function renderJobs(list) {
    els.empty.hidden = list.length > 0;
    els.clear.hidden = !list.some((j) => FINISHED.includes(j.status));
    const seen = new Set();
    let before = els.jobs.firstChild;
    for (const j of list) {
      seen.add(j.id);
      let row = rows.get(j.id);
      if (!row) {
        row = createRow(j);
        rows.set(j.id, row);
      }
      updateRow(row, j);
      if (row.li !== before) els.jobs.insertBefore(row.li, before);
      else before = before.nextSibling;
    }
    for (const [id, row] of rows) {
      if (!seen.has(id)) {
        row.li.remove();
        rows.delete(id);
      }
    }
  }

  let pollTimer = null;
  async function refreshJobs(soon) {
    clearTimeout(pollTimer);
    let active = false;
    try {
      const list = await api('/api/jobs');
      renderJobs(list);
      active = list.some((j) => !FINISHED.includes(j.status));
    } catch { /* app closed; keep trying slowly */ }
    pollTimer = setTimeout(refreshJobs, soon === true || active ? 800 : 4000);
  }

  els.clear.addEventListener('click', () => api('/api/clear', {}).then(() => refreshJobs(true)).catch(() => {}));
  els.openfolder.addEventListener('click', () => api('/api/open', {}).catch(() => {}));
  els.changefolder.addEventListener('click', async () => {
    els.changefolder.disabled = true;
    try {
      applyStatus(await api('/api/folder', {}));
    } catch (e) {
      setHint(e.message, true);
    } finally {
      els.changefolder.disabled = false;
    }
  });

  els.update.addEventListener('click', async () => {
    els.update.disabled = true;
    els.updateMsg.textContent = 'Updating… this can take a minute.';
    try {
      const r = await api('/api/update', {});
      els.updateMsg.textContent = r.message;
    } catch (e) {
      els.updateMsg.textContent = e.message;
    }
    loadStatus();
  });

  moveThumb();
  loadStatus();
  refreshJobs();
  els.url.focus({ preventScroll: true });
})();
