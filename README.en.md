# Harness Editor

**A free video editor for the last 10% — the part a person fixes after AI has done the first 90%.**

[日本語 README](README.md) / Website: [video-harness.app/en](https://video-harness.app/en/)

This repository is the source of the free Harness Editor **0.9.0**. Cut, captions, track editing, color, audio and export happen in one screen.

- Free. MIT license. Editing and video export have no watermark and no limits on count or length.
- Mac (Apple silicon). Windows is still unverified in 0.9.0.
- Runs locally. Your footage and audio are not sent anywhere. Only when you use the AI tab is your request sent to the AI service you use (Claude Code or Codex, under your own account).

## Download (Mac app)

Get the `.zip` from the **[download page](https://takicoach.github.io/harness-editor-download/)**. The app is signed and notarized by Apple.

1. Double-click the `.zip` to unzip it.
2. Move the app to your Applications folder.
3. Open it. The first time, macOS asks whether to open an app downloaded from the internet. Click "Open". No changes in System Settings are needed.

Up to 0.8.5 the Mac app was a `.pkg` installer.

## Run from source

For Intel Macs, or if you prefer the source:

1. Download this repository as a ZIP and unzip it (or `git clone`).
2. Double-click `setup.command` (first time only, takes a few minutes).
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
- Edit notes (`N`): mark "fix this here" while playing, then hand them all to Claude Code / Codex in the AI tab (free from 0.9.0)
- Version history, a search box (⌘K on Home, ⌘P in a project), and customizable keys
- Claude Code / Codex can be installed and signed in from the app. Tools the app installed are checked once a day and updated automatically; tools you installed yourself are left alone.
- MP4 export with the built-in renderer

## Free vs Pro

The editor itself is free. **Harness Editor Pro** is sold on Brain, a Japanese marketplace (the page is in Japanese): [Harness Editor Pro](https://brain-market.com/u/takicoach/a/bzIDM0YjMgoTZsNWa0JXY). It contains:

- Assets: captions, templates, BGM
- Automation: editing skills, instruction patterns, decision criteria
- Pro handoff: export to and import from Premiere Pro

Pro content is not included in this repository.

The Premiere Pro integration is unofficial. Not an official Adobe (Premiere Pro) app. Adobe and Premiere Pro are trademarks of Adobe. This software is not an Adobe product.

## In development / planned

- `.prproj` support and 3D are in development.
- Plugins we build next are also planned to be released for free. More paid plugins are planned as well.
- A smartphone version is planned.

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

## License

MIT License (see [LICENSE](LICENSE)). Third-party notices: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
