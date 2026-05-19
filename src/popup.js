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
  const pct = ((Number(v) - 0.7) / (1.3 - 0.7)) * 100;
  speedInput.style.setProperty("--p", `${pct}%`);
}

const { voice = "af_heart", speed = 1.0, dialogueVoice = "" } = await chrome.storage.local.get(["voice", "speed", "dialogueVoice"]);
voiceSel.value = voice;
dialogueSel.value = dialogueVoice;
speedInput.value = speed;
renderSpeed(speed);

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

document.getElementById("read").addEventListener("click", async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id) chrome.tabs.sendMessage(tab.id, { target: "content", type: "read-from-popup" }).catch(() => {});
  window.close();
});

let paused = false;
const pauseBtn = document.getElementById("pause");
pauseBtn.addEventListener("click", async () => {
  paused = !paused;
  pauseBtn.textContent = paused ? "▶ Resume" : "⏸ Pause";
  await chrome.runtime.sendMessage({ target: "offscreen", type: paused ? "pause" : "resume" });
});

document.getElementById("stop").addEventListener("click", async () => {
  paused = false; pauseBtn.textContent = "⏸ Pause";
  await chrome.runtime.sendMessage({ target: "offscreen", type: "stop" });
});

document.getElementById("pip").addEventListener("click", async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id) chrome.tabs.sendMessage(tab.id, { target: "content", type: "open-pip-from-popup" }).catch(() => {});
  window.close();
});

// Voice preview button — uses Web Speech API for instant audible preview
const previewBtn = document.getElementById("preview");
previewBtn.addEventListener("click", () => {
  try { speechSynthesis.cancel(); } catch {}
  const u = new SpeechSynthesisUtterance("Hello, this is a voice preview.");
  // Try to pick a matching language for the chosen Kokoro voice prefix
  const id = voiceSel.value;
  const wantUK = id.startsWith("b");
  const all = speechSynthesis.getVoices();
  const en = all.filter((v) => v.lang?.toLowerCase().startsWith(wantUK ? "en-gb" : "en"));
  const pick = en.find((v) => /premium|enhanced|neural|natural/i.test(v.name)) || en[0] || all[0];
  if (pick) { u.voice = pick; u.lang = pick.lang; }
  speechSynthesis.speak(u);
});
