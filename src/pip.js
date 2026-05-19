const textEl = document.getElementById("text");
const metaEl = document.getElementById("meta");
const ppBtn = document.getElementById("pp");
const stopBtn = document.getElementById("stop");

let paused = false;

// pip.html runs at chrome-extension://EXT_ID origin, same as offscreen,
// so BroadcastChannel("kokoro") connects directly.
const bc = new BroadcastChannel("kokoro");

bc.onmessage = (ev) => {
  const { type, payload } = ev.data || {};
  if (type === "chunk") {
    textEl.textContent = payload.text;
    metaEl.textContent = `Kokoro Reader · ${payload.index + 1} / ${payload.total}`;
  } else if (type === "start") {
    textEl.textContent = "Starting…";
    metaEl.textContent = `Kokoro Reader · 0 / ${payload.totalChunks}`;
  } else if (type === "paused") {
    paused = true; ppBtn.textContent = "Resume";
  } else if (type === "resumed") {
    paused = false; ppBtn.textContent = "Pause";
  } else if (type === "stopped") {
    textEl.textContent = "Stopped."; paused = false; ppBtn.textContent = "Pause";
    metaEl.textContent = "Kokoro Reader";
  } else if (type === "done") {
    textEl.textContent = "Done."; paused = false; ppBtn.textContent = "Pause";
    metaEl.textContent = "Kokoro Reader";
  }
};

function command(action) {
  bc.postMessage({ type: "command", payload: { action } });
}

ppBtn.addEventListener("click", () => {
  command(paused ? "resume" : "pause");
  paused = !paused;
  ppBtn.textContent = paused ? "Resume" : "Pause";
});
stopBtn.addEventListener("click", () => command("stop"));
