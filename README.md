# Kokoro Reader

Chrome extension that reads selected page text aloud using the Kokoro-82M neural TTS model running fully in-browser. No API keys, no paid services, no data leaves your machine after the model downloads.

## Build

```bash
npm install
npm run build
```

Then in Chrome:

1. Go to `chrome://extensions`
2. Enable **Developer mode** (top right)
3. Click **Load unpacked** and select the `dist/` folder

## Use

- Select text on any page, press **Alt+Shift+S** (or right-click → "Read aloud with Kokoro")
- Stop with **Alt+Shift+X**
- Pick a voice from the toolbar popup. `af_heart` and `af_bella` are the best-rated.

First run downloads ~90MB of model weights from Hugging Face and caches them in the browser. After that it works offline.

## Icons

Drop 16/48/128 px PNGs into `icons/` named `icon16.png`, `icon48.png`, `icon128.png`. The build will pick them up. (Optional — the extension loads without them, with a warning.)

## Architecture

- `background.js` — service worker; handles context menu, hotkeys, manages offscreen doc
- `offscreen.html/js` — runs Kokoro via Transformers.js + ONNX Runtime Web (WASM). Service workers can't host `AudioContext` or WebGPU, so the model lives here.
- `content.js` — tiny key listener (the real shortcut is registered via `chrome.commands`; this is a fallback)
- `popup.html/js` — voice picker

## Notes

- Using WASM backend for compatibility. To try WebGPU (faster), change `device: "wasm"` to `device: "webgpu"` in `src/offscreen.js`.
- Long text is split on sentence boundaries and streamed: chunk N+1 generates while chunk N plays.
