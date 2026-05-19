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
  try { chrome.runtime.sendMessage({ target: "background", type: "broadcast", evt: { type, payload } }); } catch {}
}
window.addEventListener("error", (e) => _relay("[offscreen window error]", e.message));
window.addEventListener("unhandledrejection", (e) => _relay("[offscreen rejection]", String(e.reason)));

// ============================================================
// Model loading
// ============================================================
let ttsPromise = null;
let ttsInstance = null;
let audioCtx = null;
let currentSource = null;

function getCtx() {
  if (!audioCtx || audioCtx.state === "closed") {
    audioCtx = new AudioContext({ sampleRate: 24000 });
  } else if (audioCtx.state === "suspended") {
    audioCtx.resume().catch(() => {});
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
        dtype, device,
        progress_callback: (p) => {
          if (p?.status) _relay(`[kokoro] ${p.status} ${p.file ?? ""} ${p.progress?.toFixed?.(1) ?? ""}`);
        },
      }
    ).then((m) => { ttsInstance = m; _relay("[kokoro] model ready"); return m; })
     .catch((e) => { _relay("ERROR:", "[kokoro] load failed:", String(e)); ttsPromise = null; throw e; });
  }
  return ttsPromise;
}

// ============================================================
// Text cleaning + chunking + dialogue detection
// ============================================================
function cleanText(raw) {
  return raw
    .replace(/\bhttps?:\/\/\S+/gi, " ")
    .replace(/\bwww\.\S+/gi, " ")
    .replace(/\b[\w.+-]+@[\w.-]+\.\w+/g, " ")
    .replace(/[*_`]{1,3}([^*_`\n]+)[*_`]{1,3}/g, "$1")
    .replace(/\[\d{1,3}\]/g, " ")
    .replace(/\[(?:citation needed|sic|edit|note|ref)\]/gi, " ")
    // Normalize smart quotes → straight; we'll strip doubles below.
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    // STRIP double quotes entirely — Kokoro (and most neural TTS) inserts
    // unnaturally long pauses around them. Keep apostrophes (contractions,
    // possessives). The displayText sent to the content script still has them.
    .replace(/"/g, "")
    // Em/en dashes → comma pause
    .replace(/\s*[—–]\s*/g, ", ")
    .replace(/…/g, ". ")
    .replace(/[•·●◦▪►▸→⇒]/g, " ")
    // Collapse repeated punctuation that triggers breath artifacts.
    .replace(/!{2,}/g, "!")
    .replace(/\?{2,}/g, "?")
    .replace(/\.{3,}/g, ".")
    .replace(/,{2,}/g, ",")
    // Semicolons act as commas to Kokoro but produce odd inhale — flatten.
    .replace(/;\s*/g, ", ")
    // Parentheses → comma-bounded prosody (drop the brackets)
    .replace(/\s*\(\s*/g, ", ").replace(/\s*\)\s*/g, ", ")
    .replace(/[ \t]+/g, " ")
    .replace(/([^.!?:;])\n{2,}/g, "$1. ")
    .replace(/\n+/g, " ")
    .replace(/\s+([.,!?])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

// Split prose into narrator/dialogue segments. Based on BookNLP's deterministic
// quote-detection rules:
//  - Only double quotes (curly or straight) are boundaries.
//  - Single quotes are IGNORED (possessives + contractions outweigh inner speech).
//  - Multi-paragraph dialogue: if a paragraph ends inside a quote, the next
//    paragraph continues in dialogue voice.
//  - Em-dash dialogue (— Hello, she said.) is handled per Spanish/French convention.
function splitByRole(text) {
  // Normalize curly double quotes → straight; leave single quotes alone.
  const norm = text.replace(/[“”]/g, '"');
  const out = [];
  const push = (t, role) => {
    if (!t) return;
    const last = out[out.length - 1];
    if (last && last.role === role) last.text += t;
    else out.push({ text: t, role });
  };

  const paragraphs = norm.split(/(\n\s*\n)/);
  let carryDialogue = false;

  for (const para of paragraphs) {
    if (/^\n\s*\n$/.test(para)) { push(para, "narrator"); continue; }

    // Em-dash dialogue line (no double quotes present)
    if (!para.includes('"')) {
      const m = para.match(/^([—–])\s*(.+?)(\s+[—–]\s+.*)?$/);
      if (m) {
        push(m[2], "dialogue");
        if (m[3]) push(m[3].replace(/^\s*[—–]\s*/, " "), "narrator");
        continue;
      }
      push(para, "narrator");
      continue;
    }

    let inDlg = carryDialogue;
    let buf = "";
    for (let i = 0; i < para.length; i++) {
      const ch = para[i];
      if (ch === '"') {
        push(buf, inDlg ? "dialogue" : "narrator");
        buf = "";
        inDlg = !inDlg;
      } else {
        buf += ch;
      }
    }
    push(buf, inDlg ? "dialogue" : "narrator");
    carryDialogue = inDlg;
  }

  return out
    .map((s) => ({ text: s.text.replace(/^\s+|\s+$/g, ""), role: s.role }))
    .filter((s) => s.text.length > 0);
}

function chunkText(text, opts = {}) {
  const { narratorVoice, dialogueVoice } = opts;
  const MAX = 380;
  const sentences = text.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);

  // Decide a voice per sentence. Industry practice (Audible, ElevenLabs Reader,
  // Speechify) is single-voice with modulation; mid-sentence voice swapping
  // sounds amateur. So we only switch voices when the WHOLE sentence is a
  // quoted dialogue line, never inside a sentence.
  const isFullyQuoted = (s) => /^["“][^"“”]+["”]$/.test(s.trim());

  const sentenceWithVoice = sentences.map((s) => {
    if (dialogueVoice && dialogueVoice !== narratorVoice && isFullyQuoted(s)) {
      return { text: s, voice: dialogueVoice };
    }
    return { text: s, voice: narratorVoice };
  });

  // Merge consecutive same-voice sentences into chunks up to MAX chars.
  // Splitting one prosodic phrase into multiple chunks resets the model's
  // intonation contour (each chunk starts with utterance-initial pitch),
  // which is the main cause of audible pauses between sentences.
  const out = [];
  for (const item of sentenceWithVoice) {
    const last = out[out.length - 1];
    if (last && last.voice === item.voice && (last.text.length + 1 + item.text.length) <= MAX) {
      last.text += " " + item.text;
    } else if (item.text.length <= MAX) {
      out.push({ text: item.text, voice: item.voice });
    } else {
      // Sentence too long alone — split on commas/semicolons/colons.
      const parts = item.text.split(/(?<=[,;:])\s+/);
      let buf = "";
      for (const p of parts) {
        if ((buf + " " + p).trim().length > MAX && buf) { out.push({ text: buf.trim(), voice: item.voice }); buf = p; }
        else { buf = buf ? buf + " " + p : p; }
      }
      if (buf.trim()) out.push({ text: buf.trim(), voice: item.voice });
    }
  }
  return out;
}

// ============================================================
// Audio playback
// ============================================================
// Schedule audio gapless: each chunk starts at an exact AudioContext clock
// time, so back-to-back chunks join without any browser-scheduling jitter.
// Returns { source, gain, startAt, endAt } and a `done` promise resolved on
// natural end. Tracks the source in `scheduledSources` for stop/skip.
const scheduledSources = new Set();
let nextScheduledStart = 0;

function resetSchedule() {
  for (const s of scheduledSources) {
    try { s.stop(); } catch {}
  }
  scheduledSources.clear();
  nextScheduledStart = 0;
}

function scheduleAudio(samples, sampleRate) {
  const ctx = getCtx();
  const buf = ctx.createBuffer(1, samples.length, sampleRate);
  buf.copyToChannel(samples, 0);

  const src = ctx.createBufferSource();
  src.buffer = buf;
  const g = ctx.createGain();
  src.connect(g);
  g.connect(ctx.destination);

  const FADE = 0.003;        // 3 ms equal-power-ish crossfade
  const STARTUP = 0.04;      // 40 ms safety latency on first schedule
  const startAt = Math.max(
    ctx.currentTime + 0.01,
    nextScheduledStart || ctx.currentTime + STARTUP,
  );
  const endAt = startAt + buf.duration;

  // Fade-in / fade-out — kills boundary clicks AND lets adjacent chunks overlap
  // by FADE seconds for a smoother prosodic join.
  g.gain.setValueAtTime(0, startAt);
  g.gain.linearRampToValueAtTime(1, startAt + FADE);
  g.gain.setValueAtTime(1, endAt - FADE);
  g.gain.linearRampToValueAtTime(0, endAt);

  src.start(startAt);
  scheduledSources.add(src);
  currentSource = src; // expose for "what's currently playing"

  // Next chunk should overlap by FADE seconds for the crossfade.
  nextScheduledStart = endAt - FADE;

  const done = new Promise((resolve) => {
    src.onended = () => {
      scheduledSources.delete(src);
      if (currentSource === src) currentSource = null;
      resolve();
    };
  });

  return { startAt, endAt, done };
}

function audioStartFor(samples, sampleRate) {
  // What clock time will this chunk start at, given the current schedule?
  const ctx = getCtx();
  const dur = samples.length / sampleRate;
  return {
    startAt: Math.max(ctx.currentTime + 0.01, nextScheduledStart || ctx.currentTime + 0.04),
    durationSec: dur,
  };
}

function pickFallbackVoice() {
  const all = speechSynthesis.getVoices();
  const en = all.filter((v) => v.lang?.toLowerCase().startsWith("en"));
  return (
    en.find((v) => /premium/i.test(v.name)) ||
    en.find((v) => /enhanced|neural|natural/i.test(v.name)) ||
    en.find((v) => v.default) ||
    en[0] || all[0]
  );
}

async function ensureVoicesLoaded() {
  if (speechSynthesis.getVoices().length > 0) return;
  await new Promise((r) => {
    const t = setTimeout(r, 500);
    speechSynthesis.addEventListener("voiceschanged", () => { clearTimeout(t); r(); }, { once: true });
  });
}

async function fallbackSpeak(text) {
  await ensureVoicesLoaded();
  return new Promise((resolve) => {
    const u = new SpeechSynthesisUtterance(text);
    const v = pickFallbackVoice();
    if (v) { u.voice = v; u.lang = v.lang; }
    u.onend = resolve;
    u.onerror = resolve;
    speechSynthesis.speak(u);
  });
}

// ============================================================
// Session state — supports skip/jump
// ============================================================
let session = null; // { chunks, speed, idx, generation }
let sessionGen = 0;

function setSession(s) { session = s; }

async function startSession({ text, voice, speed = 1.0, dialogueVoice = null }) {
  await stopSession();
  // Chunk on the RAW text so each chunk's displayText still matches the DOM
  // (used by the content script for sentence highlighting). We only clean
  // the text right before TTS generation.
  const raw = text.trim();
  if (!raw) { _status("idle"); _broadcast("done", {}); return; }

  // Wait briefly for model
  if (!ttsInstance) {
    _status("loading");
    loadTTS().catch(() => {});
    const ready = await new Promise((r) => {
      const t0 = Date.now();
      const i = setInterval(() => {
        if (ttsInstance) { clearInterval(i); r(true); }
        else if (Date.now() - t0 > 3000) { clearInterval(i); r(false); }
      }, 100);
    });
    if (!ready) {
      _relay("[kokoro] still loading — fallback");
      _broadcast("chunk", { text: raw, index: 0, total: 1, durationMs: -1 });
      await fallbackSpeak(cleanText(raw));
      _broadcast("done", {});
      _status("idle");
      return;
    }
  }

  const chunks = chunkText(raw, { narratorVoice: voice, dialogueVoice });
  if (!chunks.length) { _status("idle"); _broadcast("done", {}); return; }

  // Annotate each chunk with prefix/suffix from the raw source so the content
  // script can disambiguate duplicate sentences (TextQuoteSelector style).
  let cursor = 0;
  for (const c of chunks) {
    const i = raw.indexOf(c.text, cursor);
    if (i >= 0) {
      c.prefix = raw.slice(Math.max(0, i - 40), i);
      c.suffix = raw.slice(i + c.text.length, i + c.text.length + 40);
      cursor = i + c.text.length;
    } else {
      c.prefix = "";
      c.suffix = "";
    }
  }

  const gen = ++sessionGen;
  setSession({ chunks, speed, idx: 0, gen });
  _status("playing");
  _broadcast("start", { totalChunks: chunks.length });
  await playLoop(gen);
}

async function playLoop(myGen) {
  const tts = ttsInstance;
  resetSchedule();

  while (session && session.gen === myGen && session.idx < session.chunks.length) {
    const i = session.idx;
    const { text: displayText, voice, prefix = "", suffix = "" } = session.chunks[i];
    const ttsText = cleanText(displayText);

    let audio;
    try {
      audio = await tts.generate(ttsText || displayText, { voice, speed: session.speed });
    } catch (e) {
      _relay("ERROR:", "generate failed:", String(e));
      if (session?.gen === myGen) session.idx++;
      continue;
    }
    if (!session || session.gen !== myGen || session.idx !== i) continue;
    try { await getCtx().resume(); } catch {}

    // Sample-accurate scheduling: this chunk's start time = previous chunk's
    // end time minus a 3 ms crossfade, so consecutive chunks join gapless.
    const { startAt, durationSec } = audioStartFor(audio.audio, audio.sampling_rate);
    const durationMs = Math.round(durationSec * 1000);

    // Broadcast NOW so the widget/highlight update as soon as audio is queued,
    // not after we await onended at the very end of playback.
    _broadcast("chunk", { text: displayText, prefix, suffix, index: i, total: session.chunks.length, durationMs, voice });

    // Schedule the audio and wait approximately the chunk duration (not the
    // browser's onended which has ~16 ms jitter). We use a sleep slightly
    // shorter than the duration so the next chunk's gen can overlap with the
    // crossfade window of this one.
    const sched = scheduleAudio(audio.audio, audio.sampling_rate);
    const waitMs = Math.max(0, durationMs - 30);
    await new Promise((r) => setTimeout(r, waitMs));

    if (!session || session.gen !== myGen) return;
    if (session.idx === i) session.idx++;
    // Don't await sched.done — we want next chunk's gen to start immediately.
  }
  // After last chunk is queued, wait for its actual end before signalling done.
  // Without this, "done" fires while audio is still playing.
  while (scheduledSources.size > 0) {
    await new Promise((r) => setTimeout(r, 50));
    if (!session || session.gen !== myGen) return;
  }
  if (session && session.gen === myGen) {
    setSession(null);
    _broadcast("done", {});
    _status("idle");
  }
}

async function stopSession() {
  if (session) {
    sessionGen++;
    setSession(null);
    _broadcast("stopped", {});
  }
  resetSchedule();
  try { speechSynthesis.cancel(); } catch {}
  _status("idle");
}

function skip(delta) {
  if (!session) return;
  const next = Math.max(0, Math.min(session.chunks.length - 1, session.idx + delta));
  if (next === session.idx) return;
  session.idx = next;
  // Tear down currently-scheduled audio so the new chunk plays immediately.
  resetSchedule();
}

function jump(idx) {
  if (!session) return;
  const target = Math.max(0, Math.min(session.chunks.length - 1, idx));
  session.idx = target;
  resetSchedule();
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

// ============================================================
// Message handling
// ============================================================
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.target !== "offscreen") return;
  switch (msg.type) {
    case "speak":
      startSession(msg.payload).catch((e) => { _status("error"); _relay("ERROR:", "speak failed:", String(e)); });
      sendResponse({ ok: true, started: true });
      return false;
    case "stop": stopSession(); sendResponse({ ok: true }); return false;
    case "pause": pause(); sendResponse({ ok: true }); return false;
    case "resume": resume(); sendResponse({ ok: true }); return false;
    case "skip": skip(msg.payload?.delta ?? 1); sendResponse({ ok: true }); return false;
    case "jump": jump(msg.payload?.index ?? 0); sendResponse({ ok: true }); return false;
    case "prewarm":
      _status("loading");
      loadTTS().then(() => _status("idle")).catch(() => _status("error"));
      sendResponse({ ok: true });
      return false;
  }
});

try { chrome.runtime.sendMessage({ target: "background", type: "ready" }); } catch {}
