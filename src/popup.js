import { VOICES } from "./voices.js";

const voiceSel = document.getElementById("voice");
const dialogueSel = document.getElementById("dialogue-voice");
for (const v of VOICES) {
  const o1 = document.createElement("option"); o1.value = v.id; o1.textContent = v.label; voiceSel.appendChild(o1);
  const o2 = document.createElement("option"); o2.value = v.id; o2.textContent = v.label; dialogueSel.appendChild(o2);
}
// Add an "off" option to dialogue
const offOpt = document.createElement("option");
offOpt.value = ""; offOpt.textContent = "Off (single voice)";
dialogueSel.insertBefore(offOpt, dialogueSel.firstChild);

const speedInput = document.getElementById("speed");
const speedVal = document.getElementById("speed-val");
function renderSpeed(v) {
  speedVal.textContent = `${Number(v).toFixed(2)}×`;
  // Update slider progress fill
  const pct = ((Number(v) - 0.5) / (2 - 0.5)) * 100;
  speedInput.style.setProperty("--p", `${pct}%`);
}

const { voice = "af_heart", speed = 1.0, dialogueVoice = "" } = await chrome.storage.local.get(["voice", "speed", "dialogueVoice"]);
voiceSel.value = voice;
dialogueSel.value = dialogueVoice;
speedInput.value = speed;
renderSpeed(speed);
console.log("[kokoro popup] stored voice:", voice, "dialogueVoice:", dialogueVoice || "(off)", "speed:", speed);

voiceSel.addEventListener("change", () => chrome.storage.local.set({ voice: voiceSel.value }));
dialogueSel.addEventListener("change", () => chrome.storage.local.set({ dialogueVoice: dialogueSel.value }));
speedInput.addEventListener("input", () => {
  renderSpeed(speedInput.value);
  chrome.storage.local.set({ speed: Number(speedInput.value) });
});

// Status indicator updates
const statusEl = document.getElementById("status");
const statusText = document.getElementById("status-text");
function setStatus(state, label) {
  statusEl.className = `status ${state}`;
  statusText.textContent = label;
}

// Listen for live status broadcasts via BroadcastChannel (same extension origin)
const bc = new BroadcastChannel("kokoro");
let lastIdx = 0, lastTotal = 0;
bc.onmessage = (ev) => {
  const { type, payload } = ev.data || {};
  if (type === "start") { lastTotal = payload.totalChunks; lastIdx = 0; setStatus("playing", "Reading…"); }
  else if (type === "chunk") { lastIdx = payload.index + 1; lastTotal = payload.total; setStatus("playing", `Reading ${lastIdx}/${lastTotal}`); }
  else if (type === "paused") setStatus("loading", "Paused");
  else if (type === "resumed") setStatus("playing", `Reading ${lastIdx}/${lastTotal}`);
  else if (type === "stopped") setStatus("idle", "Stopped");
  else if (type === "done") setStatus("idle", "Done");
};
// Also check current loading state from badge
chrome.action.getBadgeText({}).then((t) => {
  if (t === "DL") setStatus("loading", "Loading model…");
  else if (t === "▶") setStatus("playing", "Reading");
  else if (t === "ERR") setStatus("error", "Error");
});

// Listen for live error status from background
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.target === "background" && msg.type === "status" && msg.status === "error") {
    setStatus("error", "Error");
  }
});

document.getElementById("read").addEventListener("click", async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id) chrome.tabs.sendMessage(tab.id, { target: "content", type: "read-from-popup" }).catch(() => {});
  window.close();
});

let paused = false;
const pauseBtn = document.getElementById("pause");
pauseBtn.addEventListener("click", async () => {
  try {
    await chrome.runtime.sendMessage({ target: "background", type: "toggle-pause" });
    paused = !paused;
    pauseBtn.textContent = paused ? "▶ Resume" : "⏸ Pause";
  } catch (e) { console.warn("pause failed:", e); }
});

document.getElementById("stop").addEventListener("click", async () => {
  try {
    await chrome.runtime.sendMessage({ target: "background", type: "stop" });
    paused = false; pauseBtn.textContent = "⏸ Pause";
  } catch (e) { console.warn("stop failed:", e); }
});

// Platform-aware modifier label (Mac: ⌥⇧, Win/Linux: Alt+Shift+)
const mod = /Mac/i.test(navigator.userAgent) ? "⌥⇧" : "Alt+Shift+";
document.querySelector("#hint .kbd-row").innerHTML = `
  <kbd>${mod}S</kbd> read &nbsp;
  <kbd>${mod}X</kbd> stop &nbsp;
  <kbd>${mod}P</kbd> pause &nbsp;
  <kbd>${mod}M</kbd> PiP<br/>
  <kbd>${mod}←</kbd> prev &nbsp;
  <kbd>${mod}→</kbd> next &nbsp;
  <kbd>${mod}C</kbd> continuous
`;

document.getElementById("pip").addEventListener("click", async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id) chrome.tabs.sendMessage(tab.id, { target: "content", type: "open-pip-from-popup" }).catch(() => {});
  window.close();
});

// Voice preview button — uses Web Speech API for instant audible preview
async function ensurePopupVoices() {
  if (speechSynthesis.getVoices().length > 0) return;
  await new Promise((r) => {
    const t = setTimeout(r, 500);
    speechSynthesis.addEventListener("voiceschanged", () => { clearTimeout(t); r(); }, { once: true });
  });
}
const previewBtn = document.getElementById("preview");
previewBtn.addEventListener("click", async () => {
  await ensurePopupVoices();
  try { speechSynthesis.cancel(); } catch {}
  const u = new SpeechSynthesisUtterance("Hello, this is a voice preview.");
  const id = voiceSel.value;
  const wantUK = id.startsWith("b");
  const all = speechSynthesis.getVoices();
  const en = all.filter((v) => v.lang?.toLowerCase().startsWith(wantUK ? "en-gb" : "en"));
  const pick = en.find((v) => /premium|enhanced|neural|natural/i.test(v.name)) || en[0] || all[0];
  if (pick) { u.voice = pick; u.lang = pick.lang; }
  speechSynthesis.speak(u);
});
