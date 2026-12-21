/**
 * CopyDom Overlay — MV3 background service worker.
 *
 * Pure zero-server, zero-project-intrusion mode:
 *  - Nothing runs on any page until the user clicks the extension icon.
 *  - On icon click, injects probe-main.js (MAIN world) + content-ui.js
 *    (ISOLATED world) into the active tab on first use, then sends
 *    COPYDOM_TOGGLE for subsequent clicks.
 *  - No network requests, no localhost server, no health polling, and no
 *    project changes. Everything stays local in the browser; feedback is
 *    copied to the clipboard as structured Markdown.
 */

const INJECTABLE_URL = /^https?:\/\//i;

async function sendToggle(tabId) {
  try {
    return await chrome.tabs.sendMessage(tabId, { type: "COPYDOM_TOGGLE" });
  } catch {
    return null;
  }
}

async function injectAndToggle(tabId) {
  // probe-main.js must be in the page's MAIN world to read React/Vue internals.
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ["probe-main.js"],
    world: "MAIN"
  });
  // All UI lives in content-ui.js's isolated world + Shadow DOM.
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ["content-ui.js"],
    world: "ISOLATED"
  });

  // The content script registers its message listener synchronously on load;
  // executeScript resolves after evaluation, so this toggle activates the UI.
  const response = await sendToggle(tabId);
  if (!response) {
    // One short retry in case the listener was still settling.
    await new Promise((resolve) => setTimeout(resolve, 50));
    await sendToggle(tabId);
  }
}

chrome.action.onClicked.addListener(async (tab) => {
  if (!tab || typeof tab.id !== "number") return;
  if (tab.url && !INJECTABLE_URL.test(tab.url)) {
    console.warn("[CopyDom] Cannot inject into this page:", tab.url);
    return;
  }

  const existing = await sendToggle(tab.id);
  if (existing && existing.ok) return;

  try {
    await injectAndToggle(tab.id);
  } catch (error) {
    console.warn("[CopyDom] Injection failed:", error);
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== "object") return undefined;

  if (message.type === "COPYDOM_PING") {
    sendResponse({ ok: true, mode: "local" });
    return undefined;
  }

  if (message.type === "COPYDOM_CAPTURE_TAB") {
    // Uses the activeTab grant from the toolbar/shortcut action — no new
    // permissions, no host permissions, and nothing leaves the browser.
    const windowId =
      sender && sender.tab && typeof sender.tab.windowId === "number"
        ? sender.tab.windowId
        : undefined;
    try {
      chrome.tabs.captureVisibleTab(windowId, { format: "png" }, (dataUrl) => {
        if (chrome.runtime.lastError || !dataUrl) {
          sendResponse({
            ok: false,
            error:
              (chrome.runtime.lastError && chrome.runtime.lastError.message) ||
              "captureVisibleTab failed",
          });
          return;
        }
        sendResponse({ ok: true, dataUrl });
      });
    } catch (error) {
      sendResponse({ ok: false, error: error?.message || String(error) });
    }
    return true; // async sendResponse
  }

  return undefined;
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.get("copydom-ext-installed", (result) => {
    if (!result || !result["copydom-ext-installed"]) {
      chrome.storage.local.set({ "copydom-ext-installed": Date.now() });
    }
  });
});
