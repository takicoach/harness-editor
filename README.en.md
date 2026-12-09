# Harness Editor

**A free video editor for the last 10% — the part a person fixes after AI has done the first 90%.**

[日本語 README](README.md) / Website: [video-harness.app/en](https://video-harness.app/en/)

This repository is the source of the free Harness Editor **0.9.0**. Cut, captions, track editing, color, audio and export happen in one screen.

- Free. MIT license. Editing and video export have no watermark and no limits on count or length.
- Mac app for Apple silicon; Intel Macs can run it from source. Windows is still unverified in 0.9.0.
- The app's screens are in Japanese.
- Runs locally. The editor itself (cutting, captions, export and so on) does not send your footage or audio anywhere. The AI tab runs the AI you installed (Claude Code or Codex; Antigravity also works if you install it yourself) under your own account; when you use it, the following go to that AI's provider: your requests and the automatic greeting (with the project name), caption/script/slide text the AI reads, and frames cut from your video when you ask for a thumbnail. What the AI itself can read and write directly follows that AI's own permission settings (the editor starts the AI with your projects folder as its working folder).

## Download (Mac app)

Get the `.zip` from the **[download page](https://takicoach.github.io/harness-editor-download/)**. The app is signed and notarized by Apple, so macOS treats it as an app Apple has checked.

1. Double-click the `.zip` to unzip it.
2. Move the app to your Applications folder.
3. Open it. The first time, macOS asks whether to open an app downloaded from the internet. Click "Open". No changes in System Settings are needed.

Up to 0.8.5 the Mac app was a `.pkg` installer.

## Run from source

For Intel Macs, or if you prefer the source:

1. Download this repository as a ZIP and unzip it (or `git clone`).
2. Double-click `setup.command` (first time, and again after updating to a new version; takes a few minutes).
3. Double-click `start.command`. Your browser opens.

On Windows the equivalents are `setup.bat` and `start.bat`, but Windows is unverified in 0.9.0.

## Main features

- Non-destructive cutting on a waveform timeline
- Edit tab (track editing), shown by default from 0.9.0: multiple video and audio tracks, Premiere Pro–style keys (J/K/L, C, ...), groups and nested clips, markers, track mattes, blend modes
- Color and finishing: color wheels, curves and HSL, `.cube` LUTs, masks and adjustment layers, effects, chroma key ("色を抜く" in the edit tab)
- Keyframes for motion and opacity; speed changes and reverse; volume keyframes and a mixer
- Captions, sound effects, BGM, images and B-roll
- Noise reduction and loudness normalization, run locally
- Local transcription with Whisper (no API key)
- Reframe to vertical or square ("縦・正方形に作り替え"): creates a separate project with a different aspect ratio
- Edit notes (`N` in the finish tab): mark "fix this here" while playing, then hand them all to Claude Code / Codex in the AI tab (free from 0.9.0)
- Version history, a search box (⌘K on Home, ⌘P in a project), and customizable keys
- Claude Code / Codex can be installed and signed in from the app. Tools the app installed are checked once a day and updated automatically (skipped while that AI's terminal is running, and applied at a later check after you close it); tools you installed yourself are left alone.
- MP4 export with the built-in renderer

## Free vs Pro

The editor itself is free. **Harness Editor Pro** is on the way: [join the waitlist](https://video-harness.app/en/#waitlist) on the website to hear first. It adds:

- Assets: captions, templates, BGM
- Automation: editing skills, prompt templates, decision criteria
- Pro handoff: export to and import from Premiere Pro (`.prproj` support is in development)

Pro content is not included in this repository.

The Premiere Pro integration is unofficial. Not an official Adobe (Premiere Pro) app. Adobe and Premiere Pro are trademarks of Adobe. This software is not an Adobe product.

## In development / planned

- `.prproj` support and 3D are in development.
- Plugins we build next are also planned to be released for free. More paid plugins are planned as well.
- A smartphone version is planned.

## Security note

The editor reads and runs the data files and components (`.ts` / `.tsx`) of the projects you open. Only put projects you made yourself or got from a source you trust in the projects folder. The local server (`localhost:2109`) has no authentication and is for local use only; it rejects other hosts and origins, but avoid running it on shared machines you do not trust.

## Developers

```bash
npm install
HARNESS_PROJECT_ROOT=/path/to/projects npm start   # http://localhost:2109
```

```bash
npm run typecheck   # type check
npm test            # unit / server tests
npm run test:e2e    # Playwright UI smoke tests
```

`test:e2e` starts a dev server with fixture projects. If another editor (for example the `npm start` above) is already running on port 2109, the tests connect to it instead, so stop it first. If you cannot stop it, use `npm run test:e2e:isolated`, which runs on a separate port (5199).

## License

MIT License (see [LICENSE](LICENSE)). Third-party notices: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
