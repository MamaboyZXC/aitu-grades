/**
 * AITU Grades Auto-Sync — App Page Bridge (runs on localhost:8000 and *.azurestaticapps.net)
 * Connects dashboard.js with background.js and chrome.storage.local (including live storage.onChanged).
 */

(function () {
  const EXT_VERSION = "1.2.2";

  document.documentElement.dataset.aituExtVersion = EXT_VERSION;
  window.postMessage({ type: "AITU_EXT_READY", version: EXT_VERSION }, "*");

  // Forward live progress & auto-cached Moodle results from background.js into dashboard.js
  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg || !msg.type) return;
    if (msg.type === "AITU_SYNC_PROGRESS" || msg.type === "AITU_SYNC_RESULT") {
      window.postMessage(msg, "*");
    }
  });

  // Live update: whenever Moodle finishes syncing in another tab and writes to storage, update immediately
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local" || !changes.aitu_synced_grades) return;
    const next = changes.aitu_synced_grades.newValue;
    if (next && next.ok) {
      window.postMessage({ type: "AITU_SYNC_RESULT", ...next }, "*");
    }
  });

  // Listen for requests from dashboard.js
  window.addEventListener("message", (event) => {
    if (event.source !== window || !event.data) return;

    if (event.data.type === "AITU_EXT_PING") {
      window.postMessage({ type: "AITU_EXT_READY", version: EXT_VERSION }, "*");
      return;
    }

    if (event.data.type === "AITU_SYNC_REQUEST") {
      // Push cached grades immediately if we have them, then trigger fresh same-origin sync
      chrome.storage.local.get("aitu_synced_grades", (stored) => {
        if (stored && stored.aitu_synced_grades && stored.aitu_synced_grades.ok) {
          window.postMessage({ type: "AITU_SYNC_RESULT", ...stored.aitu_synced_grades }, "*");
        }
      });

      chrome.runtime.sendMessage({ type: "START_MOODLE_SYNC" }, (response) => {
        if (chrome.runtime.lastError) {
          window.postMessage(
            {
              type: "AITU_SYNC_RESULT",
              ok: false,
              error: chrome.runtime.lastError.message
            },
            "*"
          );
          return;
        }
        if (response) {
          window.postMessage({ type: "AITU_SYNC_RESULT", ...response }, "*");
        }
      });
    }
  });
})();
