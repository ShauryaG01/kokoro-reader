console.log("[kokoro] content script loaded at", location.href);
window.addEventListener("keydown", (e) => {
  if (e.altKey && e.shiftKey) console.log("[kokoro] keydown:", e.code, "key=", e.key);
}, true);

// ---------- In-page widget ----------
let widgetEl = null;
let widgetTextEl = null;
let widgetMetaEl = null;
let widgetPauseBtn = null;
let widgetIsPaused = false;

function ensureWidget() {
  if (widgetEl) return widgetEl;
  widgetEl = document.createElement("div");
  widgetEl.id = "__kokoro_widget__";
  widgetEl.style.cssText = `
    all: initial;
    position: fixed; left: 50%; bottom: 28px; transform: translate(-50%, 20px);
    max-width: min(680px, 90vw); min-width: 320px;
    display: none; align-items: center; gap: 10px;
    padding: 8px 10px 8px 14px; border-radius: 999px;
    background: rgba(15, 23, 42, 0.92); color: #f1f5f9;
    font: 13.5px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
    box-shadow: 0 12px 32px rgba(0,0,0,0.32), 0 0 0 1px rgba(255,255,255,0.06);
    z-index: 2147483646; backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px);
    opacity: 0; transition: opacity .18s ease, transform .18s ease;
  `;
  widgetEl.innerHTML = `
    <span id="__kkr_meta__" style="all:initial;font:600 10px/1 -apple-system,system-ui,sans-serif;color:#94a3b8;text-transform:uppercase;letter-spacing:0.06em;white-space:nowrap;flex-shrink:0;"></span>
    <span id="__kkr_text__" style="all:initial;font:13.5px/1.4 -apple-system,system-ui,sans-serif;color:#f1f5f9;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;"></span>
    <button id="__kkr_pause__" type="button" title="Pause/Resume" style="all:initial;cursor:pointer;width:28px;height:28px;border-radius:50%;background:rgba(255,255,255,0.08);display:inline-flex;align-items:center;justify-content:center;color:#f1f5f9;font:13px/1 -apple-system,system-ui,sans-serif;flex-shrink:0;">⏸</button>
    <button id="__kkr_stop__" type="button" title="Stop" style="all:initial;cursor:pointer;width:28px;height:28px;border-radius:50%;background:rgba(239,68,68,0.85);display:inline-flex;align-items:center;justify-content:center;color:#fff;font:11px/1 -apple-system,system-ui,sans-serif;flex-shrink:0;">✕</button>
  `;
  document.documentElement.appendChild(widgetEl);

  widgetTextEl = widgetEl.querySelector("#__kkr_text__");
  widgetMetaEl = widgetEl.querySelector("#__kkr_meta__");
  widgetPauseBtn = widgetEl.querySelector("#__kkr_pause__");

  widgetPauseBtn.addEventListener("click", () => {
    chrome.runtime.sendMessage({ target: "offscreen", type: widgetIsPaused ? "resume" : "pause" }).catch(() => {});
    widgetIsPaused = !widgetIsPaused;
    widgetPauseBtn.textContent = widgetIsPaused ? "▶" : "⏸";
  });
  widgetEl.querySelector("#__kkr_stop__").addEventListener("click", () => {
    chrome.runtime.sendMessage({ target: "offscreen", type: "stop" }).catch(() => {});
  });

  return widgetEl;
}

function showWidget() {
  const w = ensureWidget();
  w.style.display = "inline-flex";
  requestAnimationFrame(() => {
    w.style.opacity = "1";
    w.style.transform = "translate(-50%, 0)";
  });
}

function hideWidget() {
  if (!widgetEl) return;
  widgetEl.style.opacity = "0";
  widgetEl.style.transform = "translate(-50%, 20px)";
  setTimeout(() => { if (widgetEl) widgetEl.style.display = "none"; }, 180);
}

function setWidgetText(text) {
  ensureWidget();
  widgetTextEl.textContent = text || "";
}
function setWidgetMeta(text) {
  ensureWidget();
  widgetMetaEl.textContent = text || "";
}
function setWidgetPaused(paused) {
  ensureWidget();
  widgetIsPaused = paused;
  widgetPauseBtn.textContent = paused ? "▶" : "⏸";
}

// Back-compat aliases
const showHighlight = (t) => { setWidgetMeta("Kokoro Reader"); setWidgetText(t); showWidget(); };
const hideHighlight = () => hideWidget();

// ---------- Video-element Picture-in-Picture (true OS-level floating window) ----------
// Render text → canvas → MediaStream → <video> → requestPictureInPicture().
// Produces a real always-on-top window like YouTube's miniplayer.

let canvas = null;
let ctx = null;
let video = null;
let stream = null;
let currentText = "Loading…";
let currentMeta = "Kokoro Reader";
let drawTimer = null;

function ensureVideoStack() {
  if (canvas) return;
  canvas = document.createElement("canvas");
  canvas.width = 640;
  canvas.height = 360;
  ctx = canvas.getContext("2d");

  video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.style.cssText = "position:fixed;left:-9999px;top:-9999px;width:1px;height:1px;opacity:0;pointer-events:none;";
  document.documentElement.appendChild(video);

  stream = canvas.captureStream(15);
  video.srcObject = stream;
}

function drawFrame() {
  if (!ctx) return;
  const W = canvas.width, H = canvas.height;

  const grad = ctx.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0, "#0f172a");
  grad.addColorStop(1, "#1e293b");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  ctx.fillStyle = "#94a3b8";
  ctx.font = "bold 16px -apple-system, system-ui, sans-serif";
  ctx.textBaseline = "top";
  ctx.fillText(currentMeta.toUpperCase(), 32, 28);

  ctx.fillStyle = "#f1f5f9";
  ctx.font = "26px -apple-system, system-ui, sans-serif";
  const words = (currentText || "").split(/\s+/);
  let line = "";
  let y = 70;
  const maxWidth = W - 64;
  const lineHeight = 36;
  for (const w of words) {
    const test = line ? line + " " + w : w;
    if (ctx.measureText(test).width > maxWidth && line) {
      ctx.fillText(line, 32, y);
      y += lineHeight;
      line = w;
      if (y > H - 60) { ctx.fillText(line + "…", 32, y); line = ""; break; }
    } else {
      line = test;
    }
  }
  if (line) ctx.fillText(line, 32, y);
}

function startDrawLoop() {
  if (drawTimer) return;
  // Keep stream alive with a low-rate redraw (setInterval is throttled in
  // background tabs but still ticks at ~1Hz, which is enough to keep frames flowing).
  drawTimer = setInterval(drawFrame, 500);
}
function stopDrawLoop() {
  if (drawTimer) { clearInterval(drawTimer); drawTimer = null; }
}

async function openMiniPlayer() {
  ensureVideoStack();
  drawFrame();
  startDrawLoop();
  try {
    await video.play();
  } catch (e) {
    console.warn("[kokoro] video.play failed:", e);
  }
  if (document.pictureInPictureElement === video) return;
  try {
    await video.requestPictureInPicture();
    if ("mediaSession" in navigator) {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: "Kokoro Reader",
        artist: "Reading aloud",
      });
      navigator.mediaSession.setActionHandler("pause", () => {
        chrome.runtime.sendMessage({ target: "offscreen", type: "pause" }).catch(() => {});
      });
      navigator.mediaSession.setActionHandler("play", () => {
        chrome.runtime.sendMessage({ target: "offscreen", type: "resume" }).catch(() => {});
      });
      navigator.mediaSession.setActionHandler("stop", () => {
        chrome.runtime.sendMessage({ target: "offscreen", type: "stop" }).catch(() => {});
      });
    }
    video.addEventListener("leavepictureinpicture", () => {
      stopDrawLoop();
    }, { once: true });
  } catch (e) {
    console.error("[kokoro] PiP request failed:", e);
    alert("Couldn't open mini player: " + e.message);
  }
}

// ---------- Keyboard shortcuts (provide page-context user activation for PiP) ----------
document.addEventListener("keydown", (e) => {
  if (!e.altKey || !e.shiftKey) return;
  if (e.code === "KeyS") {
    e.preventDefault();
    const text = (window.getSelection()?.toString() || document.body?.innerText?.slice(0, 5000) || "").trim();
    if (!text) return;
    setWidgetMeta("Generating…");
    setWidgetText("");
    setWidgetPaused(false);
    showWidget();
    chrome.runtime.sendMessage({ target: "background", type: "read", text }).catch(() => {});
  } else if (e.code === "KeyM") {
    e.preventDefault();
    openMiniPlayer();
  } else if (e.code === "KeyX") {
    e.preventDefault();
    chrome.runtime.sendMessage({ target: "offscreen", type: "stop" }).catch(() => {});
  } else if (e.code === "KeyP") {
    e.preventDefault();
    chrome.runtime.sendMessage({ target: "background", type: "toggle-pause" }).catch(() => {});
  }
});

// ---------- Message handling ----------
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.target === "content" && msg.type === "open-pip-from-popup") {
    alert("To open the floating mini player, focus this page and press ⌥⇧M.\n\nChrome requires page-level user interaction to start Picture-in-Picture.");
    return;
  }
  if (msg?.target !== "any") return;
  console.log("[kokoro] msg", msg.type, msg.payload?.index);
  if (msg.type === "chunk") {
    currentText = msg.payload.text;
    currentMeta = `${msg.payload.index + 1} / ${msg.payload.total}`;
    drawFrame();
    setWidgetMeta(currentMeta);
    setWidgetText(msg.payload.text);
    setWidgetPaused(false);
    showWidget();
  } else if (msg.type === "start") {
    currentMeta = `0 / ${msg.payload.totalChunks}`;
    drawFrame();
    setWidgetMeta("Reading…");
    showWidget();
  } else if (msg.type === "paused") {
    setWidgetPaused(true);
    drawFrame();
  } else if (msg.type === "resumed") {
    setWidgetPaused(false);
    drawFrame();
  } else if (msg.type === "done" || msg.type === "stopped") {
    currentText = msg.type === "stopped" ? "Stopped." : "Done.";
    currentMeta = "Kokoro Reader";
    drawFrame();
    hideWidget();
  }
});
