import { KokoroTTS, env } from "kokoro-js";

env.wasmPaths = chrome.runtime.getURL("ort/");

function _relay(...args) {
  const msg = args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ");
  console.log(msg);
  try { chrome.runtime.sendMessage({ target: "background", type: "log", msg }); } catch {}
}
function _status(status) {
  try { chrome.runtime.sendMessage({ target: "background", type: "status", status }); } catch {}
}
const bc = new BroadcastChannel("kokoro");
function _broadcast(type, payload) {
  try { bc.postMessage({ type, payload }); } catch {}
  // Also notify background via runtime — BroadcastChannel doesn't wake a dormant SW.
  try { chrome.runtime.sendMessage({ target: "background", type: "broadcast", evt: { type, payload } }); } catch {}
}
window.addEventListener("error", (e) => _relay("[offscreen window error]", e.message));
window.addEventListener("unhandledrejection", (e) => _relay("[offscreen rejection]", String(e.reason)));

let ttsPromise = null;
let ttsInstance = null;
let currentSource = null;
let audioCtx = null;
let queue = [];
let speaking = false;
let speakToken = 0;
let fallbackUtter = null;

function getCtx() {
  if (!audioCtx || audioCtx.state === "closed") {
    audioCtx = new AudioContext({ sampleRate: 24000 });
  }
  return audioCtx;
}

async function pickDevice() {
  try {
    if (navigator.gpu && (await navigator.gpu.requestAdapter())) return { device: "webgpu", dtype: "fp32" };
  } catch {}
  return { device: "wasm", dtype: "q8" };
}

async function loadTTS() {
  if (!ttsPromise) {
    const { device, dtype } = await pickDevice();
    _relay(`[kokoro] loading model device=${device} dtype=${dtype}`);
    ttsPromise = KokoroTTS.from_pretrained(
      "onnx-community/Kokoro-82M-v1.0-ONNX",
      {
        dtype,
        device,
        progress_callback: (p) => {
          if (p?.status) _relay(`[kokoro] ${p.status} ${p.file ?? ""} ${p.progress?.toFixed?.(1) ?? ""}`);
        },
      }
    ).then((m) => { ttsInstance = m; _relay("[kokoro] model ready"); return m; })
     .catch((e) => { _relay("ERROR:", "[kokoro] load failed:", String(e)); ttsPromise = null; throw e; });
  }
  return ttsPromise;
}

function cleanText(raw) {
  return raw
    // strip URLs
    .replace(/\bhttps?:\/\/\S+/gi, " ")
    .replace(/\bwww\.\S+/gi, " ")
    // strip email addresses
    .replace(/\b[\w.+-]+@[\w.-]+\.\w+/g, " ")
    // strip markdown emphasis chars
    .replace(/[*_`]{1,3}([^*_`\n]+)[*_`]{1,3}/g, "$1")
    // strip bracketed footnote markers like [1], [12], [citation needed]
    .replace(/\[[^\]]{1,40}\]/g, " ")
    // normalize smart quotes
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    // em/en dash → comma pause (sounds better than "dash")
    .replace(/\s*[—–]\s*/g, ", ")
    // ellipsis → period
    .replace(/…/g, ". ")
    // bullets / arrows / misc symbols → space
    .replace(/[•·●◦▪►▸→⇒]/g, " ")
    // collapse whitespace
    .replace(/[ \t]+/g, " ")
    .replace(/\n{2,}/g, ". ")
    .replace(/\s+\./g, ".")
    .trim();
}

function chunkText(text) {
  // One sentence per chunk so the PiP shows one line at a time.
  // Very long sentences (>320 chars) are split on commas/semicolons so Kokoro doesn't choke.
  const MAX = 320;
  const sentences = text.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
  const out = [];
  for (const s of sentences) {
    if (s.length <= MAX) { out.push(s); continue; }
    const parts = s.split(/(?<=[,;:])\s+/);
    let buf = "";
    for (const p of parts) {
      if ((buf + " " + p).trim().length > MAX && buf) { out.push(buf.trim()); buf = p; }
      else { buf = buf ? buf + " " + p : p; }
    }
    if (buf.trim()) out.push(buf.trim());
  }
  return out;
}

function playFloat32(samples, sampleRate) {
  return new Promise((resolve) => {
    const ctx = getCtx();
    const buf = ctx.createBuffer(1, samples.length, sampleRate);
    buf.copyToChannel(samples, 0);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(ctx.destination);
    src.onended = () => { if (currentSource === src) currentSource = null; resolve(); };
    currentSource = src;
    src.start();
  });
}

function pickFallbackVoice() {
  const all = speechSynthesis.getVoices();
  const en = all.filter((v) => v.lang?.toLowerCase().startsWith("en"));
  return (
    en.find((v) => /premium/i.test(v.name)) ||
    en.find((v) => /enhanced|neural|natural/i.test(v.name)) ||
    en.find((v) => v.default) ||
    en[0] ||
    all[0]
  );
}

function fallbackSpeak(text) {
  return new Promise((resolve) => {
    const u = new SpeechSynthesisUtterance(text);
    const v = pickFallbackVoice();
    if (v) { u.voice = v; u.lang = v.lang; _relay(`[fallback] voice=${v.name} (${v.lang})`); }
    u.onend = resolve;
    u.onerror = resolve;
    fallbackUtter = u;
    speechSynthesis.speak(u);
  });
}

async function speak(rawText, voice, speed = 1.0) {
  const myToken = ++speakToken;
  stop();
  speakToken = myToken; // stop() bumped it; restore so this run is the active one
  speaking = true;

  const text = cleanText(rawText);
  if (!text) { speaking = false; _status("idle"); return; }

  // Wait briefly if model is still loading
  if (!ttsInstance) {
    _status("loading");
    loadTTS().catch(() => {});
    const ready = await new Promise((r) => {
      const i = setInterval(() => { if (ttsInstance || speakToken !== myToken) { clearInterval(i); r(!!ttsInstance); } }, 100);
      setTimeout(() => { clearInterval(i); r(!!ttsInstance); }, 3000);
    });
    if (speakToken !== myToken) return;
    if (!ready) {
      _relay("[kokoro] still loading — fallback");
      _broadcast("chunk", { text, index: 0, total: 1 });
      await fallbackSpeak(text);
      if (speakToken === myToken) { speaking = false; _status("idle"); _broadcast("done", {}); }
      return;
    }
  }

  _status("playing");
  const tts = ttsInstance;
  queue = chunkText(text);
  _relay(`[kokoro] chunks=${queue.length} voice=${voice} speed=${speed}`);
  if (!queue.length) { speaking = false; _status("idle"); return; }

  _broadcast("start", { totalChunks: queue.length });

  let nextGen = tts.generate(queue[0], { voice, speed });
  for (let i = 0; i < queue.length; i++) {
    if (speakToken !== myToken) return;
    const audio = await nextGen;
    if (speakToken !== myToken) return;
    if (i + 1 < queue.length) nextGen = tts.generate(queue[i + 1], { voice, speed });
    try { await getCtx().resume(); } catch {}
    _broadcast("chunk", { text: queue[i], index: i, total: queue.length });
    await playFloat32(audio.audio, audio.sampling_rate);
  }
  if (speakToken === myToken) {
    speaking = false;
    _status("idle");
    _broadcast("done", {});
  }
}

function stop() {
  speakToken++;
  speaking = false;
  queue = [];
  if (currentSource) {
    try { currentSource.stop(); } catch {}
    currentSource = null;
  }
  try { speechSynthesis.cancel(); } catch {}
  fallbackUtter = null;
  _status("idle");
  _broadcast("stopped", {});
}

async function pause() {
  try { await getCtx().suspend(); } catch {}
  try { speechSynthesis.pause(); } catch {}
  _broadcast("paused", {});
}
async function resume() {
  try { await getCtx().resume(); } catch {}
  try { speechSynthesis.resume(); } catch {}
  _broadcast("resumed", {});
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.target !== "offscreen") return;
  if (msg.type === "speak") {
    speak(msg.payload.text, msg.payload.voice, msg.payload.speed).catch((e) => {
      _status("error"); _relay("ERROR:", "[kokoro] speak failed:", String(e));
    });
    sendResponse({ ok: true, started: true });
    return false;
  }
  if (msg.type === "stop") { stop(); sendResponse({ ok: true }); return false; }
  if (msg.type === "pause") { pause(); sendResponse({ ok: true }); return false; }
  if (msg.type === "resume") { resume(); sendResponse({ ok: true }); return false; }
  if (msg.type === "prewarm") {
    _status("loading");
    loadTTS().then(() => _status("idle")).catch(() => _status("error"));
    sendResponse({ ok: true });
    return false;
  }
});

try { chrome.runtime.sendMessage({ target: "background", type: "ready" }); } catch {}
