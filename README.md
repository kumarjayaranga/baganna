<div align="center">

<img src="public/icon.png" width="96" height="96" alt="">

# Baganna <sub>බාගන්න</sub>

**Paste a link. Pick a quality. Download.**

A small, free video downloader for Windows with a Liquid Glass interface.<br>
Made by [Kumar Jayaranga](https://kumarjayaranga.com). *Baganna* (බාගන්න) is Sinhala for "download".

[**Download for Windows**](https://github.com/kumarjayaranga/baganna/releases/latest)

<img src="docs/baganna-dark.png" width="720" alt="Baganna showing a link preview, the quality picker, one download in progress and one finished">

</div>

## What it does

- **One screen.** Paste a link, see the title and thumbnail, choose Best, 1080p, 720p, 480p or MP3, press Download.
- **Works with most video sites.** Baganna is a friendly window on top of [yt-dlp](https://github.com/yt-dlp/yt-dlp), which supports well over a thousand sites.
- **Whole playlists.** Paste a playlist link and tick one box.
- **Two downloads at a time**, with progress, speed and time left. The rest wait in a queue.
- **Sets itself up.** On first run it downloads the three free tools it needs and checks each one against its published SHA-256.
- **Stays on your computer.** No account, no ads, no tracking. It follows your Windows light or dark theme.

## Install

1. Open the [latest release](https://github.com/kumarjayaranga/baganna/releases/latest) and download `Baganna-Setup-1.0.0.exe` (about 110 MB).
2. Run it. Windows may show "Windows protected your PC" because the installer is not code-signed. Choose **More info**, then **Run anyway**. You can compare the file's SHA-256 with the one in the release notes first.
3. Start Baganna and press **Set up now**. This downloads yt-dlp, FFmpeg and Deno (about 160 MB, one time).

Needs Windows 10 or 11, 64-bit. Uninstall from **Settings → Apps** like any other app.

## Use

1. Copy a video link in your browser.
2. In Baganna, press **Paste** and pick a quality.
3. Press **Download**. Files land in `Downloads\Baganna`. Press **Change** to pick another folder.

<div align="center">
<img src="docs/baganna-light.png" width="360" alt="Baganna in light mode"> <img src="docs/baganna-setup.png" width="360" alt="The one-time setup card on first run">
</div>

## Good to know

- **A link stopped working?** Video sites change often. Press **Update engine** to get the newest yt-dlp.
- **Already have the file?** If a video with the same name is already in the folder, Baganna keeps it and does not download it again.
- **Streaming services with DRM** (Netflix and similar) are not supported.
- **Uninstalling** removes the app, the downloaded tools and the settings. Your videos are never touched.
- **Download only what you have the right to save.** You are responsible for how you use this tool.

## How it works

```
Baganna window (Electron, sandboxed)
        │  http://127.0.0.1:<random port>
        ▼
server.js (plain Node, no packages)
        │  starts
        ▼
yt-dlp  +  FFmpeg  +  Deno
```

- `server.js` is the whole backend. It has no npm dependencies, listens on `127.0.0.1` only, and turns button presses into yt-dlp commands.
- `main.js` wraps it in a desktop window. The page runs sandboxed with no Node access.
- The three tools are **not bundled**. They are downloaded on first run from their official GitHub releases ([yt-dlp](https://github.com/yt-dlp/yt-dlp), [FFmpeg builds](https://github.com/yt-dlp/FFmpeg-Builds), [Deno](https://github.com/denoland/deno)), verified by SHA-256, and stored in `%LOCALAPPDATA%\Baganna\engines`. If they are already on your `PATH`, Baganna uses those and skips the setup.

## Privacy and security

- No account, analytics or telemetry. Baganna talks to the video site you give it, and to GitHub when it downloads or updates its tools.
- The local server rejects requests that do not come from its own page (Host, Origin and content-type checks), so other websites cannot drive it.
- The page can only read the clipboard (for the Paste button). It cannot pick a save path by itself: folders are chosen in a Windows dialog.

Found a security problem? Please [open an issue](https://github.com/kumarjayaranga/baganna/issues) or write to info@kumarjayaranga.com.

## Run from source

You need [Node.js](https://nodejs.org) 22 or newer.

```bash
git clone https://github.com/kumarjayaranga/baganna.git
cd baganna
npm install        # Electron and electron-builder
npm start          # run the desktop app
```

| Command | What it does |
| --- | --- |
| `npm start` | Runs the desktop app |
| `npm run web` | Runs Baganna in your browser instead (no `npm install` needed) |
| `npm test` | Runs the tests |
| `npm run check` | Syntax-checks the three JavaScript files |
| `npm run dist` | Builds `dist/Baganna-Setup-<version>.exe` |
| `npm run icons` | Rebuilds the icons from `public/icon.svg` |

Browser mode (`npm run web`, or double-click `Start Baganna.bat`) should also work on macOS and Linux if `yt-dlp` and `ffmpeg` are installed, but it has only been tested on Windows.

### Settings

| Variable | Meaning | Default |
| --- | --- | --- |
| `BAGANNA_DIR` | Folder downloads are saved to | `Downloads\Baganna` |
| `BAGANNA_DATA` | Where tools and settings are kept | `%LOCALAPPDATA%\Baganna` |
| `PORT` | Port for browser mode | `5178` |

### Project layout

```
main.js              desktop window (Electron)
server.js            backend: downloads, queue, first-run setup
public/              the page: index.html, style.css, app.js, icons
build/               installer icon and uninstall script
scripts/             icon generator
test/                tests (node:test, no packages)
```

## Contributing

Issues and pull requests are welcome. Keep `server.js` free of npm dependencies, and run `npm run check` and `npm test` before you open a pull request.

## Credits

- [yt-dlp](https://github.com/yt-dlp/yt-dlp), [FFmpeg](https://ffmpeg.org) and [Deno](https://deno.com) do the real work. Each keeps its own license.
- Built with [Electron](https://www.electronjs.org).
- The screenshots show *Big Buck Bunny*, *Sintel* and *Tears of Steel*, © Blender Foundation, [CC BY](https://creativecommons.org/licenses/by/3.0/).
- The interface is original CSS inspired by Apple's Liquid Glass look. Baganna is not affiliated with Apple, YouTube or any video site.

## License

[MIT](LICENSE) © 2026 Kumar Jayaranga
