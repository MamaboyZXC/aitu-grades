/**
 * AITU Grades Auto-Sync — Background Service Worker (MV3, v1.1.0)
 * Orchestrates same-origin Moodle grade reading via moodle-reader.js inside a real
 * lms.astanait.edu.kz tab (eliminates HTTP 403 caused by chrome-extension:// Origin headers).
 */

const MOODLE_OVERVIEW_URL = "https://lms.astanait.edu.kz/grade/report/overview/index.php";
const APP_TAB_PATTERNS = [
  "http://localhost:8000/*",
  "http://127.0.0.1:8000/*",
  "https://*.azurestaticapps.net/*"
];

async function broadcastToAppTabs(payload) {
  try {
    const tabs = await chrome.tabs.query({ url: APP_TAB_PATTERNS });
    for (const tab of tabs) {
      if (tab.id) {
        chrome.tabs.sendMessage(tab.id, payload).catch(() => {});
      }
    }
  } catch (_) {}
}

function waitForTabComplete(tabId, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(onUpdated);
      reject(new Error("Тайм-аут загрузки lms.astanait.edu.kz"));
    }, timeoutMs);

    function onUpdated(id, info, tab) {
      if (id === tabId && info.status === "complete") {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(onUpdated);
        resolve(tab);
      }
    }

    chrome.tabs.onUpdated.addListener(onUpdated);
  });
}

function sendScrapeToTab(tabId) {
  return new Promise((resolve) => {
    chrome.tabs.sendMessage(tabId, { type: "SCRAPE_MOODLE_NOW" }, (response) => {
      if (chrome.runtime.lastError) {
        resolve(null);
      } else {
        resolve(response || null);
      }
    });
  });
}

async function performSameOriginSync() {
  await broadcastToAppTabs({
    type: "AITU_SYNC_PROGRESS",
    message: "Открываем lms.astanait.edu.kz в фоновой вкладке..."
  });

  // 1. Reuse an already-open lms.astanait.edu.kz tab if available
  const existingTabs = await chrome.tabs.query({ url: "https://lms.astanait.edu.kz/*" });
  for (const tab of existingTabs) {
    if (tab.id && tab.url && !tab.url.includes("/login/")) {
      const res = await sendScrapeToTab(tab.id);
      if (res && res.ok) {
        return res;
      }
    }
  }

  // 2. Otherwise open a real background Moodle tab so requests use same-origin cookies & headers
  let tempTab = null;
  try {
    tempTab = await chrome.tabs.create({ url: MOODLE_OVERVIEW_URL, active: false });
    const loadedTab = await waitForTabComplete(tempTab.id, 22000);
    const finalUrl = (loadedTab && loadedTab.url) || "";

    // If Moodle requires login or user verification, focus the tab so the user can log in themselves
    if (finalUrl.includes("/login/") || finalUrl.includes("login.microsoftonline.com")) {
      await chrome.tabs.update(tempTab.id, { active: true });
      tempTab = null; // keep tab open for user login
      return {
        ok: false,
        code: "MOODLE_LOGIN_REQUIRED",
        error: "Войдите в открывшуюся вкладку lms.astanait.edu.kz — после входа оценки загрузятся автоматически."
      };
    }

    // Small settle delay so moodle-reader.js is ready
    await new Promise((r) => setTimeout(r, 350));

    const res = await sendScrapeToTab(tempTab.id);

    // If the page showed a challenge/403 screen where moodle-reader didn't find the table, focus it for user
    if (!res || (!res.ok && res.code === "NO_COURSES")) {
      await chrome.tabs.update(tempTab.id, { active: true });
      tempTab = null;
      return {
        ok: false,
        code: "MOODLE_LOGIN_REQUIRED",
        error: "Откройте вкладку lms.astanait.edu.kz (возможно, требуется вход или проверка браузера) — после загрузки таблицы оценки синхронизируются автоматически."
      };
    }

    return res;
  } catch (err) {
    return {
      ok: false,
      code: "SYNC_ERROR",
      error: err && err.message ? err.message : "Не удалось синхронизировать Moodle"
    };
  } finally {
    if (tempTab && tempTab.id) {
      chrome.tabs.remove(tempTab.id).catch(() => {});
    }
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || !message.type) return false;

  if (message.type === "START_MOODLE_SYNC") {
    performSameOriginSync().then((res) => sendResponse(res));
    return true;
  }

  if (message.type === "MOODLE_SYNC_PROGRESS") {
    broadcastToAppTabs({ type: "AITU_SYNC_PROGRESS", message: message.message });
    return false;
  }

  if (message.type === "MOODLE_AUTO_CACHED" && message.payload) {
    broadcastToAppTabs({ type: "AITU_SYNC_RESULT", ...message.payload });
    return false;
  }

  return false;
});
