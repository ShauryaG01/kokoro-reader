import { VOICES } from "./voices.js";

const voiceSel = document.getElementById("voice");
for (const v of VOICES) {
  const opt = document.createElement("option");
  opt.value = v.id;
  opt.textContent = v.label;
  voiceSel.appendChild(opt);
}

const speedInput = document.getElementById("speed");
const speedVal = document.getElementById("speed-val");
function renderSpeed(v) { speedVal.textContent = `${Number(v).toFixed(2)}×`; }

const { voice = "af_heart", speed = 1.0 } = await chrome.storage.local.get(["voice", "speed"]);
voiceSel.value = voice;
speedInput.value = speed;
renderSpeed(speed);

voiceSel.addEventListener("change", () => chrome.storage.local.set({ voice: voiceSel.value }));
speedInput.addEventListener("input", () => {
  renderSpeed(speedInput.value);
  chrome.storage.local.set({ speed: Number(speedInput.value) });
});

let paused = false;
const pauseBtn = document.getElementById("pause");

document.getElementById("read").addEventListener("click", async () => {
  paused = false; pauseBtn.textContent = "Pause";
  await chrome.runtime.sendMessage({ target: "background", type: "read-selection" });
  window.close();
});

pauseBtn.addEventListener("click", async () => {
  if (!paused) {
    await chrome.runtime.sendMessage({ target: "offscreen", type: "pause" });
    paused = true; pauseBtn.textContent = "Resume";
  } else {
    await chrome.runtime.sendMessage({ target: "offscreen", type: "resume" });
    paused = false; pauseBtn.textContent = "Pause";
  }
});

document.getElementById("stop").addEventListener("click", async () => {
  paused = false; pauseBtn.textContent = "Pause";
  await chrome.runtime.sendMessage({ target: "offscreen", type: "stop" });
});

document.getElementById("pip").addEventListener("click", async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id) {
    chrome.tabs.sendMessage(tab.id, { target: "content", type: "open-pip-from-popup" }).catch(() => {});
  }
  window.close();
});


