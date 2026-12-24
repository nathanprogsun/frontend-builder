/**
 * CopyDom Overlay — ISOLATED world content UI (pure local mode).
 *
 * Zero-server, zero-intrusion guarantees:
 *  - Every pixel of UI lives inside a Shadow DOM root, so page CSS cannot
 *    restyle it and its CSS cannot leak onto the page.
 *  - Nothing is attached to the page until the user clicks the extension icon.
 *  - The page is only touched through temporary probe attributes (removed
 *    immediately) and an optional pause-animations <style> (removed on close).
 *  - No network requests, no localhost server, no health polling. Annotations
 *    stay in chrome.storage.local and are exported as structured Markdown via
 *    the clipboard (Copy Markdown button or automatic copy on add).
 */

(() => {
  if (window.__copyDomExtensionUiLoaded) return;
  window.__copyDomExtensionUiLoaded = true;

  const HOST_ID = "copydom-extension-root";
  const STORAGE_PREFIX = "copydom-ext:v1:";
  const PAUSE_STYLE_ID = "copydom-extension-pause-style";
  const PROBE_ATTR = "data-copydom-probe";
  const PROBE_REQUEST_EVENT = "copydom-extension:probe-request";
  const PROBE_RESPONSE_EVENT = "copydom-extension:probe-response";
  const CAPTURE_MESSAGE = "COPYDOM_CAPTURE_TAB";
  const GET_ERRORS_EVENT = "copydom:get-errors";
  const ERRORS_RESULT_EVENT = "copydom:errors-result";
  const CLEAR_ERRORS_EVENT = "copydom:clear-errors";
  const DEFAULT_STATUS = "pending";

  const state = {
    active: false,
    minimized: false,
    editMode: true,
    areaMode: false,
    paused: false,
    markersHidden: false,
    restored: false,
    annotations: [],
    hovered: null,
    selected: null,
    popoverOpen: false,
    popoverData: null,
    dragging: false,
    dragStart: null,
    dragCurrent: null,
    capturing: false,
    toastTimer: null,
    rafPending: false
  };

  const refs = new Map(); // annotation.id -> live Element (for marker positioning)

  let host = null;
  let rootEl = null;
  let highlightEl = null;
  let highlightLabel = null;
  let areaEl = null;
  let markersEl = null;
  let toolbarEl = null;
  let statusTextEl = null;
  let pillEl = null;
  let popoverEl = null;
  let popoverSelectorEl = null;
  let popoverMetaEl = null;
  let textareaEl = null;
  let addBtnEl = null;
  let toastEl = null;
  let copyCountEl = null;
  let built = false;
  let savedPageCursor = null;

  // ---------------------------------------------------------------------------
  // Small utilities
  // ---------------------------------------------------------------------------

  function isElement(node) {
    return !!(node && node.nodeType === 1);
  }

  function round(value) {
    return Math.round(Number(value) || 0);
  }

  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function cssEscape(value) {
    if (window.CSS && typeof window.CSS.escape === "function") return window.CSS.escape(String(value));
    return String(value).replace(/[^a-zA-Z0-9_-]/g, "\\$&");
  }

  function makeId() {
    try {
      if (window.crypto && typeof window.crypto.randomUUID === "function") {
        return window.crypto.randomUUID();
      }
    } catch {
      // ignore
    }
    return `ag-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }

  function storageKey() {
    return `${STORAGE_PREFIX}${location.origin}${location.pathname}${location.search}`;
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      // fall through to legacy copy
    }
    try {
      const area = document.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      area.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0;";
      (document.body || document.documentElement).appendChild(area);
      area.focus();
      area.select();
      const ok = document.execCommand("copy");
      area.remove();
      return ok;
    } catch {
      return false;
    }
  }

  // ---------------------------------------------------------------------------
  // Persistence (local to the browser — no server)
  // ---------------------------------------------------------------------------

  function persist() {
    if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.local) return;
    try {
      chrome.storage.local.set(
        { [storageKey()]: { annotations: state.annotations } },
        () => {
          void chrome.runtime.lastError;
        }
      );
    } catch {
      // ignore quota/unavailable errors
    }
  }

  function restoreState() {
    if (state.restored) return Promise.resolve();
    state.restored = true;
    return new Promise((resolve) => {
      if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.local) {
        resolve();
        return;
      }
      try {
        chrome.storage.local.get(storageKey(), (result) => {
          if (chrome.runtime.lastError) {
            resolve();
            return;
          }
          const saved = result && result[storageKey()];
          if (saved && Array.isArray(saved.annotations)) {
            state.annotations = saved.annotations.filter((a) => a && typeof a === "object" && a.id != null);
          }
          resolve();
        });
      } catch {
        resolve();
      }
    });
  }

  // ---------------------------------------------------------------------------
  // Element description / selectors / probing
  // ---------------------------------------------------------------------------

  function textPreview(el) {
    let raw = "";
    try {
      raw =
        (el.getAttribute &&
          (el.getAttribute("aria-label") ||
            el.getAttribute("alt") ||
            el.getAttribute("title") ||
            el.getAttribute("placeholder"))) ||
        el.innerText ||
        el.textContent ||
        "";
    } catch {
      raw = "";
    }
    return String(raw).replace(/\s+/g, " ").trim().slice(0, 60);
  }

  function shortPath(el) {
    if (!isElement(el)) return "";
    const parts = [];
    let node = el;
    let guard = 0;
    while (node && node.nodeType === 1 && node !== document.body && guard++ < 4) {
      let part = node.tagName.toLowerCase();
      if (node.id) {
        part += `#${cssEscape(node.id)}`;
        parts.unshift(part);
        break;
      }
      const cls = Array.from(node.classList || []).find((c) => /^[A-Za-z_][\w-]*$/.test(c));
      if (cls) part += `.${cls}`;
      parts.unshift(part);
      node = node.parentElement;
    }
    return parts.join(" > ");
  }

  function cssPath(el) {
    if (!isElement(el)) return "";
    const parts = [];
    let node = el;
    let guard = 0;
    while (node && node.nodeType === 1 && node !== document.documentElement && guard++ < 14) {
      let part = node.tagName.toLowerCase();
      if (node.id) {
        part += `#${cssEscape(node.id)}`;
        parts.unshift(part);
        break;
      }
      const classes = Array.from(node.classList || [])
        .filter((c) => /^[A-Za-z_][\w-]*$/.test(c))
        .slice(0, 3);
      if (classes.length) part += `.${classes.map(cssEscape).join(".")}`;
      const parent = node.parentElement;
      if (parent) {
        const siblings = Array.from(parent.children).filter((child) => child.tagName === node.tagName);
        if (siblings.length > 1) part += `:nth-of-type(${siblings.indexOf(node) + 1})`;
      }
      parts.unshift(part);
      node = node.parentElement;
    }
    return parts.join(" > ");
  }

  function describeElement(el) {
    const rect = el.getBoundingClientRect();
    const tag = el.tagName ? el.tagName.toLowerCase() : "unknown";
    const id = el.id || "";
    const classes = [];
    try {
      for (const cls of el.classList || []) {
        if (cls && cls !== HOST_ID) classes.push(cls);
      }
    } catch {
      // ignore
    }
    const cssClasses = classes.join(" ");
    const text = textPreview(el);
    const label = `${tag}${id ? `#${id}` : ""}${
      classes.length ? `.${classes.slice(0, 2).join(".")}` : ""
    }${text ? ` "${text}"` : ""}`;

    const attributes = {};
    try {
      const interesting = new Set([
        "id",
        "class",
        "href",
        "src",
        "alt",
        "title",
        "type",
        "role",
        "aria-label",
        "placeholder",
        "name",
        "data-testid"
      ]);
      let count = 0;
      for (const attr of el.attributes || []) {
        const name = attr.name;
        if (name === PROBE_ATTR) continue;
        if (
          interesting.has(name) ||
          name.startsWith("aria-") ||
          name.startsWith("data-") ||
          name === "for" ||
          name === "value"
        ) {
          attributes[name] = String(attr.value).slice(0, 120);
          if (++count >= 16) break;
        }
      }
    } catch {
      // ignore
    }

    const computedStyles = {};
    try {
      const cs = window.getComputedStyle(el);
      const props = [
        "display",
        "position",
        "flexDirection",
        "gap",
        "gridTemplateColumns",
        "padding",
        "margin",
        "fontFamily",
        "fontSize",
        "fontWeight",
        "lineHeight",
        "color",
        "backgroundColor",
        "borderRadius",
        "border",
        "width",
        "height"
      ];
      for (const prop of props) {
        const value = cs[prop];
        if (value) computedStyles[prop] = String(value).slice(0, 120);
      }
    } catch {
      // ignore
    }

    return {
      tag,
      element: label,
      elementPath: shortPath(el),
      fullPath: cssPath(el),
      cssClasses,
      attributes,
      computedStyles,
      boundingBox: {
        x: round(rect.left),
        y: round(rect.top),
        width: round(rect.width),
        height: round(rect.height)
      },
      pageBoundingBox: {
        x: round(rect.left + window.scrollX),
        y: round(rect.top + window.scrollY),
        width: round(rect.width),
        height: round(rect.height)
      },
      nearbyText: String(el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 160),
      textContent: text
    };
  }

  function collectMatchingElements(rect) {
    const results = [];
    const seen = new Set();
    const cols = Math.min(8, Math.max(3, Math.ceil(rect.width / 90)));
    const rows = Math.min(8, Math.max(3, Math.ceil(rect.height / 90)));

    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const x = rect.left + (rect.width * (col + 0.5)) / cols;
        const y = rect.top + (rect.height * (row + 0.5)) / rows;
        let stack = [];
        try {
          stack = document.elementsFromPoint(x, y) || [];
        } catch {
          stack = [];
        }
        for (const el of stack) {
          if (!isElement(el)) continue;
          if (el === host || el === document.documentElement || el === document.body) continue;
          if (seen.has(el)) continue;
          if (el.id === HOST_ID) continue;
          seen.add(el);
          const box = el.getBoundingClientRect();
          if (
            !(
              box.right > rect.left &&
              box.left < rect.right &&
              box.bottom > rect.top &&
              box.top < rect.bottom
            )
          ) {
            continue;
          }
          const d = describeElement(el);
          results.push({
            tag: d.tag,
            element: d.element,
            elementPath: d.elementPath,
            fullPath: d.fullPath,
            cssClasses: d.cssClasses,
            text: d.textContent,
            computedStyles: d.computedStyles,
            boundingBox: d.boundingBox
          });
        }
      }
    }

    results.sort(
      (a, b) =>
        a.boundingBox.width * a.boundingBox.height - b.boundingBox.width * b.boundingBox.height
    );
    return results.slice(0, 16);
  }

  /**
   * Marks the element with a temporary attribute, dispatches a CustomEvent to
   * probe-main.js (MAIN world), and resolves with the component stack reply.
   */
  function probeTarget(el) {
    return new Promise((resolve) => {
      let token = "";
      try {
        token = `ag${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
        el.setAttribute(PROBE_ATTR, token);
      } catch {
        resolve(null);
        return;
      }

      let settled = false;
      const timer = window.setTimeout(() => finish(null), 900);

      function onResponse(event) {
        let data;
        try {
          data = typeof event.detail === "string" ? JSON.parse(event.detail) : event.detail;
        } catch {
          return;
        }
        if (!data || data.token !== token) return;
        finish(data);
      }

      function finish(value) {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        document.removeEventListener(PROBE_RESPONSE_EVENT, onResponse);
        try {
          el.removeAttribute(PROBE_ATTR);
        } catch {
          // ignore
        }
        resolve(value);
      }

      document.addEventListener(PROBE_RESPONSE_EVENT, onResponse);
      try {
        document.dispatchEvent(
          new CustomEvent(PROBE_REQUEST_EVENT, {
            detail: JSON.stringify({ token, attr: PROBE_ATTR })
          })
        );
      } catch {
        finish(null);
      }
    });
  }

  // ---------------------------------------------------------------------------
  // Shadow DOM + styles
  // ---------------------------------------------------------------------------

  const SHADOW_CSS = `
    :host { all: initial; }
    .ag-root {
      position: fixed; inset: 0; pointer-events: none; z-index: 2147483647;
      font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
      font-size: 13px; line-height: 1.4; color: #fafafa; text-align: left;
      -webkit-font-smoothing: antialiased;
    }
    .ag-root *, .ag-root *::before, .ag-root *::after { box-sizing: border-box; }
    .ag-root [hidden] { display: none !important; }
    .ag-root button { font-family: inherit; }
    .ag-sr {
      position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px;
      overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0;
    }

    /* Selection highlight + area drag rectangle */
    .ag-highlight {
      position: fixed; pointer-events: none; border: 1.5px solid #3b82f6;
      background: rgba(59, 130, 246, 0.08); border-radius: 4px;
      transition: background 0.08s ease;
    }
    .ag-highlight.is-selected {
      border-color: #3b82f6; background: rgba(59, 130, 246, 0.12);
      box-shadow: 0 0 0 3px rgba(59, 130, 246, 0.18);
    }
    .ag-highlight-label {
      position: absolute; left: -1.5px; top: -23px; max-width: 320px;
      background: #3b82f6; color: #ffffff; font-size: 11px; font-weight: 600;
      line-height: 1; padding: 5px 7px; border-radius: 5px 5px 5px 0;
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      box-shadow: 0 2px 8px rgba(37, 99, 235, 0.45);
    }
    .ag-highlight.label-inside .ag-highlight-label { top: 2px; left: 2px; border-radius: 5px; }
    .ag-area {
      position: fixed; pointer-events: none; border: 1.5px dashed #3b82f6;
      background: rgba(59, 130, 246, 0.10); border-radius: 2px;
    }
    .ag-layer { position: fixed; inset: 0; pointer-events: none; overflow: hidden; }

    /* Numbered markers */
    .ag-marker {
      position: fixed; pointer-events: auto; display: flex; align-items: center;
      justify-content: center; width: 24px; min-width: 24px; height: 24px; padding: 0;
      border-radius: 9999px; border: 2px solid #ffffff; background: #3b82f6;
      color: #ffffff; font-size: 12px; font-weight: 700; line-height: 1;
      cursor: pointer; box-shadow: 0 2px 8px rgba(37, 99, 235, 0.45);
      transform: translate(-40%, -40%); margin: 0;
    }
    .ag-marker:hover { filter: brightness(1.08); }
    .ag-marker.ag-status-acknowledged { background: #38bdf8; }
    .ag-marker.ag-status-resolved { background: #22c55e; }
    .ag-marker.ag-status-dismissed { background: #71717a; }

    /* Compact icon-only pill toolbar */
    .ag-toolbar {
      position: fixed; left: 50%; bottom: 20px; transform: translateX(-50%);
      display: flex; align-items: center; justify-content: center; flex-wrap: nowrap;
      gap: 2px; padding: 5px 8px; max-width: calc(100vw - 24px);
      pointer-events: auto; background: rgba(24, 24, 27, 0.94);
      -webkit-backdrop-filter: blur(12px); backdrop-filter: blur(12px);
      border: 1px solid rgba(255, 255, 255, 0.12); border-radius: 9999px;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.36);
    }
    .ag-btn {
      appearance: none; -webkit-appearance: none; margin: 0; border: none;
      background: transparent; cursor: pointer; font-family: inherit;
      display: inline-flex; align-items: center; justify-content: center;
    }
    .ag-btn:disabled { opacity: 0.45; cursor: not-allowed; }
    .ag-btn:focus-visible { outline: 2px solid #3b82f6; outline-offset: 2px; }
    .ag-toolbar .ag-btn {
      position: relative; width: 32px; height: 32px; padding: 0; flex: 0 0 auto;
      border-radius: 9999px; color: #d4d4d8; background: transparent;
      transition: background 0.15s ease, color 0.15s ease;
    }
    .ag-toolbar .ag-btn svg {
      width: 16px; height: 16px; display: block; pointer-events: none;
    }
    .ag-toolbar .ag-btn:hover {
      background: rgba(255, 255, 255, 0.1); color: #ffffff;
    }
    .ag-toolbar .ag-btn.is-active {
      background: rgba(59, 130, 246, 0.2); color: #60a5fa;
    }
    .ag-toolbar .ag-btn.ag-primary {
      background: transparent; color: #d4d4d8;
    }
    .ag-toolbar .ag-btn.ag-primary:hover {
      background: rgba(255, 255, 255, 0.1); color: #ffffff;
    }
    .ag-toolbar .ag-btn::after {
      content: attr(data-tip);
      position: absolute; left: 50%; bottom: calc(100% + 10px);
      transform: translateX(-50%) translateY(3px);
      padding: 4px 8px; border-radius: 6px; white-space: nowrap;
      background: #27272a; color: #fafafa; border: 1px solid rgba(255, 255, 255, 0.12);
      font-size: 11px; font-weight: 500; line-height: 1.2;
      box-shadow: 0 6px 16px rgba(0, 0, 0, 0.35);
      pointer-events: none; opacity: 0; z-index: 5;
      transition: opacity 0.12s ease, transform 0.12s ease;
    }
    .ag-toolbar .ag-btn:hover::after,
    .ag-toolbar .ag-btn:focus-visible::after {
      opacity: 1; transform: translateX(-50%) translateY(0);
    }
    .ag-toolbar .ag-btn:disabled::after { display: none; }
    .ag-divider {
      width: 1px; height: 18px; margin: 0 4px; flex: 0 0 auto;
      background: rgba(255, 255, 255, 0.14);
    }
    .ag-copy-count {
      position: absolute; top: 0; right: 0; min-width: 14px; height: 14px;
      padding: 0 3px; border-radius: 9999px; background: #3b82f6; color: #ffffff;
      font-size: 9px; font-weight: 700; line-height: 14px; text-align: center;
      pointer-events: none;
    }
    .ag-status {
      position: absolute; width: 1px; height: 1px; margin: -1px;
      overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap;
    }

    /* Collapsed floating toggle pill */
    .ag-pill {
      position: fixed; right: 20px; bottom: 20px; width: 42px; height: 42px;
      pointer-events: auto; border-radius: 9999px;
      border: 1px solid rgba(255, 255, 255, 0.12);
      background: #18181b; color: #d4d4d8;
      display: flex; align-items: center; justify-content: center;
      cursor: pointer; box-shadow: 0 12px 32px rgba(0, 0, 0, 0.36); padding: 0;
      transition: background 0.15s ease, color 0.15s ease;
    }
    .ag-pill svg { width: 18px; height: 18px; display: block; pointer-events: none; }
    .ag-pill:hover { background: #27272a; color: #ffffff; }
    .ag-pill:focus-visible { outline: 2px solid #3b82f6; outline-offset: 2px; }

    /* Minimal dark comment popover */
    .ag-popover {
      position: fixed; width: 280px; max-width: calc(100vw - 24px);
      pointer-events: auto; background: #18181b; color: #fafafa;
      border: 1px solid rgba(255, 255, 255, 0.12); border-radius: 14px;
      box-shadow: 0 16px 40px rgba(0, 0, 0, 0.45); padding: 12px;
      font-size: 13px;
    }
    .ag-popover-head { margin-bottom: 8px; min-width: 0; }
    .ag-popover-selector {
      display: block; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 12px; line-height: 1.3; color: #a1a1aa;
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }
    .ag-popover-meta {
      margin-bottom: 8px; font-size: 11px; line-height: 1.45; color: #a1a1aa;
      max-height: 60px; overflow: auto;
    }
    .ag-popover-meta:empty { display: none; }
    .ag-meta-row { margin-bottom: 3px; word-break: break-word; }
    .ag-meta-key {
      display: inline-block; min-width: 52px; color: #71717a;
      font-weight: 600; text-transform: uppercase; font-size: 10px;
      letter-spacing: 0.03em; margin-right: 6px;
    }
    .ag-popover-meta code {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 10.5px; color: #93c5fd; background: rgba(59, 130, 246, 0.12);
      padding: 1px 4px; border-radius: 4px;
    }
    .ag-meta-dim { color: #71717a; font-style: italic; }
    .ag-textarea {
      display: block; width: 100%; min-height: 74px; resize: vertical;
      margin: 0 0 10px 0; padding: 9px 10px; border-radius: 8px;
      border: 1px solid rgba(255, 255, 255, 0.1); background: #27272a;
      color: #fafafa; font-family: inherit; font-size: 13px; line-height: 1.4;
      outline: none; transition: border-color 0.12s ease, box-shadow 0.12s ease;
    }
    .ag-textarea::placeholder { color: #71717a; }
    .ag-textarea:focus {
      border-color: #3b82f6; box-shadow: 0 0 0 2px rgba(59, 130, 246, 0.2);
    }
    .ag-popover-actions {
      display: flex; justify-content: flex-end; align-items: center; gap: 8px;
    }
    .ag-popover .ag-btn {
      height: 30px; padding: 0 12px; border-radius: 9999px;
      font-size: 12px; font-weight: 500; white-space: nowrap;
      transition: background 0.12s ease, color 0.12s ease;
    }
    .ag-popover .ag-btn[data-action="cancel"] {
      background: transparent; color: #a1a1aa;
    }
    .ag-popover .ag-btn[data-action="cancel"]:hover {
      background: rgba(255, 255, 255, 0.08); color: #fafafa;
    }
    .ag-popover .ag-btn[data-action="capture"] {
      width: 30px; padding: 0; color: #a1a1aa;
    }
    .ag-popover .ag-btn[data-action="capture"]:hover {
      background: rgba(255, 255, 255, 0.08); color: #ffffff;
    }
    .ag-popover .ag-btn[data-action="capture"] svg {
      width: 16px; height: 16px; display: block; pointer-events: none;
    }
    .ag-popover .ag-btn[data-action="add"],
    .ag-popover .ag-btn.ag-primary {
      background: #3b82f6; color: #ffffff; font-weight: 500; padding: 0 14px;
    }
    .ag-popover .ag-btn[data-action="add"]:hover,
    .ag-popover .ag-btn.ag-primary:hover { background: #2563eb; }
    .ag-toast {
      position: fixed; left: 50%; bottom: 76px; transform: translateX(-50%);
      max-width: 80vw; pointer-events: none; background: #18181b; color: #fafafa;
      border: 1px solid rgba(255, 255, 255, 0.12); border-radius: 10px;
      padding: 8px 14px; font-size: 12px; text-align: center;
      box-shadow: 0 10px 28px rgba(0, 0, 0, 0.4); white-space: normal;
    }
    .ag-root.is-minimized .ag-toolbar,
    .ag-root.is-minimized .ag-popover,
    .ag-root.is-minimized .ag-highlight,
    .ag-root.is-minimized .ag-area,
    .ag-root.is-minimized .ag-layer { display: none !important; }
  `;

  function buildUi() {
    if (built) return;

    host = document.createElement("div");
    host.id = HOST_ID;
    host.style.cssText =
      "all:initial;position:fixed;top:0;left:0;width:0;height:0;z-index:2147483647;pointer-events:none;display:none;";
    (document.documentElement || document.body).appendChild(host);

    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = `
      <style>${SHADOW_CSS}</style>
      <div class="ag-root" id="ag-root">
        <div class="ag-highlight" id="ag-highlight" hidden>
          <span class="ag-highlight-label" id="ag-highlight-label"></span>
        </div>
        <div class="ag-area" id="ag-area" hidden></div>
        <div class="ag-layer" id="ag-markers"></div>
        <div class="ag-toolbar" id="ag-toolbar" role="toolbar" aria-label="CopyDom toolbar">
          <button type="button" class="ag-btn is-active" data-action="edit" aria-pressed="true" aria-label="Select elements" title="Select elements" data-tip="Select elements">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 4l7.5 16 2.2-6.3L20 11.5z"/><path d="M13.7 13.7L20 20"/></svg>
            <span class="ag-sr">Edit</span>
          </button>
          <button type="button" class="ag-btn" data-action="pause" aria-pressed="false" aria-label="Pause animations" title="Pause animations" data-tip="Pause animations">
            <svg class="ag-ico-pause" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="9" y1="5" x2="9" y2="19"/><line x1="15" y1="5" x2="15" y2="19"/></svg>
            <svg class="ag-ico-play" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" hidden><polygon points="7 4 20 12 7 20 7 4"/></svg>
            <span class="ag-sr">Pause animations</span>
          </button>
          <button type="button" class="ag-btn" data-action="area" aria-pressed="false" aria-label="Area select" title="Area select" data-tip="Area select">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="2" stroke-dasharray="3 3"/></svg>
            <span class="ag-sr">Area</span>
          </button>
          <button type="button" class="ag-btn" data-action="markers" aria-pressed="false" aria-label="Hide markers" title="Hide markers" data-tip="Hide markers">
            <svg class="ag-ico-eye" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/></svg>
            <svg class="ag-ico-eye-off" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" hidden><path d="M3 3l18 18"/><path d="M10.6 5.2A10.4 10.4 0 0 1 12 5c6.5 0 10 7 10 7a17.6 17.6 0 0 1-3.2 4.2"/><path d="M6.6 6.7C3.7 8.5 2 12 2 12s3.5 7 10 7c1.5 0 2.9-.4 4.1-1"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>
            <span class="ag-sr">Hide markers</span>
          </button>
          <button type="button" class="ag-btn" data-action="capture" aria-label="Capture screenshot" title="Capture screenshot" data-tip="Capture screenshot">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h3l1.5-2h7L17 7h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1z"/><circle cx="12" cy="13" r="3.5"/></svg>
            <span class="ag-sr">Capture screenshot</span>
          </button>
          <button type="button" class="ag-btn ag-primary" data-action="copy" aria-label="Copy Markdown" title="Copy all annotations as structured Markdown" data-tip="Copy Markdown">
            <svg class="ag-ico-copy" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
            <svg class="ag-ico-check" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" hidden><polyline points="20 6 9 17 4 12"/></svg>
            <span class="ag-copy-count" id="ag-copy-count" hidden></span>
            <span class="ag-sr">Copy Markdown</span>
          </button>
          <button type="button" class="ag-btn" data-action="clear" aria-label="Clear all" title="Clear all" data-tip="Clear all">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>
            <span class="ag-sr">Clear all</span>
          </button>
          <span class="ag-divider" aria-hidden="true"></span>
          <button type="button" class="ag-btn" data-action="close" title="Close" data-tip="Close" aria-label="Close CopyDom">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
            <span class="ag-sr">Close</span>
          </button>
          <span class="ag-status" id="ag-status" title="Local mode — no server required">
            <span id="ag-status-text">Local</span>
          </span>
        </div>
        <button type="button" class="ag-pill" id="ag-pill" title="Toggle CopyDom toolbar" aria-label="Toggle CopyDom toolbar" aria-pressed="true">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h9"/><path d="M4 12h6"/><path d="M4 18h9"/><path d="M17.5 3.5l1 2.6 2.6 1-2.6 1-1 2.6-1-2.6-2.6-1 2.6-1z"/><path d="M16.5 15.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z"/></svg>
        </button>
        <div class="ag-popover" id="ag-popover" role="dialog" aria-label="Add annotation" hidden>
          <div class="ag-popover-head">
            <span class="ag-popover-selector" id="ag-popover-selector"></span>
          </div>
          <div class="ag-popover-meta" id="ag-popover-meta"></div>
          <textarea class="ag-textarea" id="ag-textarea" placeholder="What should change?" rows="3"></textarea>
          <div class="ag-popover-actions">
            <button type="button" class="ag-btn" data-action="capture" aria-label="Capture screenshot" title="Capture screenshot">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h3l1.5-2h7L17 7h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1z"/><circle cx="12" cy="13" r="3.5"/></svg>
            </button>
            <button type="button" class="ag-btn" data-action="cancel">Cancel</button>
            <button type="button" class="ag-btn ag-primary" data-action="add" disabled>Add</button>
          </div>
        </div>
        <div class="ag-toast" id="ag-toast" role="status" aria-live="polite" hidden></div>
      </div>
    `;

    rootEl = shadow.getElementById("ag-root");
    highlightEl = shadow.getElementById("ag-highlight");
    highlightLabel = shadow.getElementById("ag-highlight-label");
    areaEl = shadow.getElementById("ag-area");
    markersEl = shadow.getElementById("ag-markers");
    toolbarEl = shadow.getElementById("ag-toolbar");
    statusTextEl = shadow.getElementById("ag-status-text");
    pillEl = shadow.getElementById("ag-pill");
    popoverEl = shadow.getElementById("ag-popover");
    popoverSelectorEl = shadow.getElementById("ag-popover-selector");
    popoverMetaEl = shadow.getElementById("ag-popover-meta");
    textareaEl = shadow.getElementById("ag-textarea");
    addBtnEl = shadow.querySelector('[data-action="add"]');
    toastEl = shadow.getElementById("ag-toast");
    copyCountEl = shadow.getElementById("ag-copy-count");

    // Keep UI events from reaching page listeners.
    for (const type of [
      "mousedown",
      "mouseup",
      "pointerdown",
      "pointerup",
      "click",
      "dblclick",
      "contextmenu",
      "wheel"
    ]) {
      rootEl.addEventListener(type, (event) => event.stopPropagation());
    }
    rootEl.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        closePopover();
        cancelDrag();
        return;
      }
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && event.target === textareaEl) {
        event.preventDefault();
        addComment();
      }
      event.stopPropagation();
    });

    rootEl.addEventListener("click", onShadowClick);
    textareaEl.addEventListener("input", () => {
      addBtnEl.disabled = !textareaEl.value.trim();
    });

    built = true;
    updateToolbar();
  }

  // ---------------------------------------------------------------------------
  // UI updates: toolbar, toast, highlight, markers, popover
  // ---------------------------------------------------------------------------

  function setButtonLabel(btn, label) {
    btn.setAttribute("aria-label", label);
    btn.setAttribute("title", label);
    btn.dataset.tip = label;
    const sr = btn.querySelector(".ag-sr");
    if (sr) sr.textContent = label;
  }

  function syncPageCursor() {
    const docEl = document.documentElement;
    if (!docEl) return;
    const inspecting =
      state.active &&
      !state.minimized &&
      !state.popoverOpen &&
      (state.editMode || state.areaMode);
    if (inspecting) {
      if (savedPageCursor === null) savedPageCursor = docEl.style.cursor || "";
      docEl.style.cursor = "crosshair";
    } else if (savedPageCursor !== null) {
      docEl.style.cursor = savedPageCursor;
      savedPageCursor = null;
    }
  }

  function updateToolbar() {
    if (!built) return;
    const editBtn = toolbarEl.querySelector('[data-action="edit"]');
    const pauseBtn = toolbarEl.querySelector('[data-action="pause"]');
    const areaBtn = toolbarEl.querySelector('[data-action="area"]');
    const markersBtn = toolbarEl.querySelector('[data-action="markers"]');

    editBtn.classList.toggle("is-active", state.editMode);
    editBtn.setAttribute("aria-pressed", String(state.editMode));

    pauseBtn.classList.toggle("is-active", state.paused);
    pauseBtn.setAttribute("aria-pressed", String(state.paused));
    const pauseIcon = pauseBtn.querySelector(".ag-ico-pause");
    const playIcon = pauseBtn.querySelector(".ag-ico-play");
    if (pauseIcon) pauseIcon.hidden = state.paused;
    if (playIcon) playIcon.hidden = !state.paused;
    setButtonLabel(pauseBtn, state.paused ? "Resume animations" : "Pause animations");

    areaBtn.classList.toggle("is-active", state.areaMode);
    areaBtn.setAttribute("aria-pressed", String(state.areaMode));

    markersBtn.classList.toggle("is-active", state.markersHidden);
    markersBtn.setAttribute("aria-pressed", String(state.markersHidden));
    const eyeIcon = markersBtn.querySelector(".ag-ico-eye");
    const eyeOffIcon = markersBtn.querySelector(".ag-ico-eye-off");
    if (eyeIcon) eyeIcon.hidden = state.markersHidden;
    if (eyeOffIcon) eyeOffIcon.hidden = !state.markersHidden;
    setButtonLabel(markersBtn, state.markersHidden ? "Show markers" : "Hide markers");

    const count = state.annotations.length;
    statusTextEl.textContent = count ? `Local · ${count}` : "Local";
    if (copyCountEl) {
      copyCountEl.hidden = count === 0;
      copyCountEl.textContent = count > 99 ? "99+" : String(count);
    }
    pillEl.setAttribute("aria-pressed", String(!state.minimized));

    rootEl.classList.toggle("is-minimized", state.minimized);
    syncPageCursor();
  }

  function flashCopySuccess() {
    if (!built) return;
    const copyBtn = toolbarEl.querySelector('[data-action="copy"]');
    if (!copyBtn) return;
    const copyIcon = copyBtn.querySelector(".ag-ico-copy");
    const checkIcon = copyBtn.querySelector(".ag-ico-check");
    if (copyIcon) copyIcon.hidden = true;
    if (checkIcon) checkIcon.hidden = false;
    if (state.copyFlashTimer != null) window.clearTimeout(state.copyFlashTimer);
    state.copyFlashTimer = window.setTimeout(() => {
      if (copyIcon) copyIcon.hidden = false;
      if (checkIcon) checkIcon.hidden = true;
      state.copyFlashTimer = null;
    }, 1400);
  }

  function toast(message, duration = 2000) {
    if (!built) return;
    if (state.toastTimer != null) window.clearTimeout(state.toastTimer);
    toastEl.textContent = String(message || "");
    toastEl.hidden = !message;
    if (message) {
      state.toastTimer = window.setTimeout(() => {
        toastEl.hidden = true;
        state.toastTimer = null;
      }, duration);
    }
  }

  function highlightLabelText(el) {
    if (!isElement(el)) return "";
    const tag = el.tagName ? el.tagName.toLowerCase() : "element";
    const id = el.id ? `#${el.id}` : "";
    let cls = "";
    try {
      const first = Array.from(el.classList || []).find((c) => c && c !== HOST_ID);
      if (first) cls = `.${first}`;
    } catch {
      cls = "";
    }
    return `${tag}${id}${cls}`;
  }

  function showHighlightRect(rect, options = {}) {
    if (!built) return;
    if (!rect || (rect.width <= 0 && rect.height <= 0)) {
      hideHighlight();
      return;
    }
    highlightEl.hidden = false;
    highlightEl.classList.toggle("is-selected", !!options.selected);
    highlightEl.classList.toggle("label-inside", rect.y < 26);
    highlightEl.style.left = `${round(rect.x)}px`;
    highlightEl.style.top = `${round(rect.y)}px`;
    highlightEl.style.width = `${round(rect.width)}px`;
    highlightEl.style.height = `${round(rect.height)}px`;
    highlightLabel.textContent = options.label || "";
    highlightLabel.style.display = options.label ? "block" : "none";
  }

  function showHighlightForElement(el, selected) {
    if (!isElement(el)) {
      hideHighlight();
      return;
    }
    const rect = el.getBoundingClientRect();
    showHighlightRect(
      { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
      { selected, label: highlightLabelText(el) }
    );
  }

  function hideHighlight() {
    if (!built) return;
    highlightEl.hidden = true;
    highlightEl.classList.remove("is-selected", "label-inside");
  }

  function updateAreaRect() {
    if (!state.dragStart || !state.dragCurrent) return;
    const x = Math.min(state.dragStart.x, state.dragCurrent.x);
    const y = Math.min(state.dragStart.y, state.dragCurrent.y);
    const width = Math.abs(state.dragCurrent.x - state.dragStart.x);
    const height = Math.abs(state.dragCurrent.y - state.dragStart.y);
    areaEl.hidden = false;
    areaEl.style.left = `${round(x)}px`;
    areaEl.style.top = `${round(y)}px`;
    areaEl.style.width = `${round(width)}px`;
    areaEl.style.height = `${round(height)}px`;
  }

  function cancelDrag() {
    state.dragging = false;
    state.dragStart = null;
    state.dragCurrent = null;
    if (built) areaEl.hidden = true;
  }

  function normalizedDragRect() {
    if (!state.dragStart || !state.dragCurrent) return null;
    const left = Math.min(state.dragStart.x, state.dragCurrent.x);
    const top = Math.min(state.dragStart.y, state.dragCurrent.y);
    return {
      left,
      top,
      right: Math.max(state.dragStart.x, state.dragCurrent.x),
      bottom: Math.max(state.dragStart.y, state.dragCurrent.y),
      width: Math.abs(state.dragCurrent.x - state.dragStart.x),
      height: Math.abs(state.dragCurrent.y - state.dragStart.y)
    };
  }

  function resolveAnnotationElement(annotation) {
    if (!annotation) return null;
    const cached = refs.get(annotation.id);
    if (cached && cached.isConnected) return cached;
    if (cached) refs.delete(annotation.id);
    const selector = annotation.fullPath || annotation.elementPath;
    if (!selector) return null;
    try {
      const found = document.querySelector(selector);
      if (found && found !== host) {
        refs.set(annotation.id, found);
        return found;
      }
    } catch {
      // invalid selector — fall back to stored bounding box
    }
    return null;
  }

  function renderMarkers() {
    if (!built) return;
    markersEl.innerHTML = "";
    if (state.markersHidden) return;

    const fragment = document.createDocumentFragment();
    for (const annotation of state.annotations) {
      if (!annotation || annotation.status === "dismissed") continue;
      if (!annotation.number) continue;
      const marker = document.createElement("button");
      marker.type = "button";
      marker.className = `ag-marker ag-status-${String(annotation.status || DEFAULT_STATUS).toLowerCase()}`;
      marker.dataset.id = annotation.id;
      marker.textContent = String(annotation.number);
      marker.title = `${annotation.number}. ${annotation.comment || ""}`;
      marker.setAttribute("aria-label", `Annotation ${annotation.number}: ${annotation.comment || ""}`);
      fragment.appendChild(marker);
    }
    markersEl.appendChild(fragment);
    positionMarkers();
  }

  function positionMarkers() {
    if (!built || state.markersHidden) return;
    for (const marker of markersEl.children) {
      const annotation = state.annotations.find((a) => a.id === marker.dataset.id);
      if (!annotation) continue;
      const el = resolveAnnotationElement(annotation);
      let x = null;
      let y = null;
      let visible = false;

      if (el && el.isConnected) {
        const rect = el.getBoundingClientRect();
        if (rect.width > 0 || rect.height > 0) {
          x = rect.left;
          y = rect.top;
          visible =
            rect.right > 0 &&
            rect.bottom > 0 &&
            rect.left < window.innerWidth &&
            rect.top < window.innerHeight;
        }
      }

      if (x == null && annotation.pageBoundingBox) {
        x = annotation.pageBoundingBox.x - window.scrollX;
        y = annotation.pageBoundingBox.y - window.scrollY;
        visible =
          x + annotation.pageBoundingBox.width > 0 &&
          y + annotation.pageBoundingBox.height > 0 &&
          x < window.innerWidth &&
          y < window.innerHeight;
      }

      if (!visible || x == null || y == null) {
        marker.style.display = "none";
        continue;
      }
      marker.style.display = "flex";
      marker.style.left = `${round(x)}px`;
      marker.style.top = `${round(y)}px`;
    }
  }

  function schedulePositionUpdate() {
    if (state.rafPending) return;
    state.rafPending = true;
    window.requestAnimationFrame(() => {
      state.rafPending = false;
      positionMarkers();
    });
  }

  function updatePopoverMeta(popoverData) {
    if (!built || !popoverData) return;
    const d = popoverData.descriptor || {};
    const rows = [];

    if (popoverData.kind === "area") {
      const count = Array.isArray(d.matchingElements) ? d.matchingElements.length : 0;
      rows.push(
        `<div class="ag-meta-row"><span class="ag-meta-key">Area</span><span>${count} matched element${
          count === 1 ? "" : "s"
        }</span></div>`
      );
      if (count) {
        const paths = d.matchingElements
          .slice(0, 4)
          .map((item) => `<code>${escapeHtml(item.elementPath)}</code>`)
          .join(" ");
        rows.push(`<div class="ag-meta-row"><span class="ag-meta-key">Elements</span>${paths}</div>`);
      }
    } else {
      if (d.elementPath) {
        rows.push(
          `<div class="ag-meta-row"><span class="ag-meta-key">Path</span><code>${escapeHtml(
            d.elementPath
          )}</code></div>`
        );
      }
      const probe = popoverData.probe;
      if (probe) {
        if (probe.reactComponents) {
          rows.push(
            `<div class="ag-meta-row"><span class="ag-meta-key">React</span><code>${escapeHtml(
              probe.reactComponents
            )}</code></div>`
          );
        }
        if (probe.vueComponents || probe.vueComponent) {
          rows.push(
            `<div class="ag-meta-row"><span class="ag-meta-key">Vue</span><code>${escapeHtml(
              probe.vueComponents || probe.vueComponent
            )}</code></div>`
          );
        }
        if (probe.sourceFile) {
          rows.push(
            `<div class="ag-meta-row"><span class="ag-meta-key">Source</span><code>${escapeHtml(
              probe.sourceFile
            )}</code></div>`
          );
        }
        if (!probe.reactComponents && !probe.vueComponent && !probe.sourceFile) {
          rows.push(`<div class="ag-meta-row ag-meta-dim">No framework component info found</div>`);
        }
      } else if (popoverData.probePromise) {
        rows.push(`<div class="ag-meta-row ag-meta-dim">Inspecting components…</div>`);
      }
    }

    popoverMetaEl.innerHTML = rows.join("");
  }

  function popoverSelectorLabel(popoverData) {
    const d = (popoverData && popoverData.descriptor) || {};
    if (popoverData && popoverData.kind === "area") {
      const count = Array.isArray(d.matchingElements) ? d.matchingElements.length : 0;
      return `Area · ${count} element${count === 1 ? "" : "s"}`;
    }
    if (d.tag) {
      let selector = d.tag;
      const id = d.attributes && d.attributes.id;
      if (id) selector += `#${id}`;
      else if (d.cssClasses) {
        const first = String(d.cssClasses).trim().split(/\s+/)[0];
        if (first) selector += `.${first}`;
      }
      return selector;
    }
    return d.elementPath || d.element || "Element";
  }

  function positionPopover(bbox) {
    if (!built || !bbox) return;
    const margin = 12;
    const popWidth = Math.min(280, window.innerWidth - margin * 2);
    const popHeight = popoverEl.offsetHeight || 190;
    let left = bbox.x;
    let top = bbox.y + bbox.height + 10;

    if (left + popWidth > window.innerWidth - margin) left = window.innerWidth - popWidth - margin;
    if (left < margin) left = margin;

    if (top + popHeight > window.innerHeight - margin) {
      top = bbox.y - popHeight - 10;
    }
    if (top < margin) {
      top = Math.min(window.innerHeight - popHeight - margin, bbox.y + bbox.height + 10);
    }
    if (top < margin) top = margin;

    popoverEl.style.left = `${round(left)}px`;
    popoverEl.style.top = `${round(top)}px`;
  }

  function openPopover(popoverData) {
    state.popoverOpen = true;
    state.popoverData = popoverData;
    const selectorLabel = popoverSelectorLabel(popoverData);
    popoverSelectorEl.textContent = selectorLabel;
    popoverSelectorEl.title = selectorLabel;
    popoverEl.hidden = false;
    textareaEl.value = "";
    addBtnEl.disabled = true;
    updatePopoverMeta(popoverData);
    positionPopover(popoverData.descriptor.boundingBox);
    syncPageCursor();
    window.requestAnimationFrame(() => {
      if (state.popoverData === popoverData) {
        updatePopoverMeta(popoverData);
        positionPopover(popoverData.descriptor.boundingBox);
        textareaEl.focus();
      }
    });
  }

  function closePopover() {
    if (!built) return;
    state.popoverOpen = false;
    state.popoverData = null;
    state.selected = null;
    popoverEl.hidden = true;
    textareaEl.value = "";
    addBtnEl.disabled = true;
    hideHighlight();
    syncPageCursor();
  }

  // ---------------------------------------------------------------------------
  // Selection + annotation creation
  // ---------------------------------------------------------------------------

  function isOwnEvent(event) {
    if (!host) return false;
    if (event.target === host) return true;
    try {
      const path = typeof event.composedPath === "function" ? event.composedPath() : null;
      if (path && path.includes(host)) return true;
    } catch {
      // ignore
    }
    return false;
  }

  function pickElement(event) {
    let raw = null;
    try {
      const path = typeof event.composedPath === "function" ? event.composedPath() : null;
      if (path && path.length) raw = path[0];
    } catch {
      raw = null;
    }
    if (!raw) raw = event.target;
    while (raw && raw.nodeType !== 1) raw = raw.parentElement || null;
    if (!raw || raw === host || raw === document.body || raw === document.documentElement) return null;
    if (raw.id === HOST_ID) return null;
    return raw;
  }

  function selectElement(el) {
    const descriptor = describeElement(el);
    const popoverData = {
      kind: "element",
      descriptor,
      element: el,
      probe: null,
      probePromise: null
    };
    state.selected = el;
    state.hovered = null;
    showHighlightForElement(el, true);
    openPopover(popoverData);

    popoverData.probePromise = probeTarget(el).then((probe) => {
      if (probe) popoverData.probe = probe;
      if (state.popoverData === popoverData) {
        updatePopoverMeta(popoverData);
        positionPopover(popoverData.descriptor.boundingBox);
      }
      return probe;
    });
  }

  function selectArea(rect) {
    const matching = collectMatchingElements(rect);
    const descriptor = {
      tag: null,
      element: `Area selection (${matching.length} element${matching.length === 1 ? "" : "s"})`,
      elementPath: null,
      fullPath: null,
      cssClasses: "",
      attributes: {},
      computedStyles: {},
      boundingBox: {
        x: round(rect.left),
        y: round(rect.top),
        width: round(rect.width),
        height: round(rect.height)
      },
      pageBoundingBox: {
        x: round(rect.left + window.scrollX),
        y: round(rect.top + window.scrollY),
        width: round(rect.width),
        height: round(rect.height)
      },
      nearbyText: "",
      matchingElements: matching
    };
    const popoverData = {
      kind: "area",
      descriptor,
      element: null,
      probe: null,
      probePromise: null
    };
    state.selected = null;
    state.popoverData = popoverData;
    showHighlightRect(
      { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
      { selected: true, label: `Area · ${matching.length} element${matching.length === 1 ? "" : "s"}` }
    );
    openPopover(popoverData);
  }

  function buildAnnotation(popoverData, comment, probe) {
    const d = popoverData.descriptor || {};
    const number =
      state.annotations.reduce((max, a) => Math.max(max, Number(a && a.number) || 0), 0) + 1;
    return {
      id: makeId(),
      number,
      comment,
      kind: popoverData.kind,
      url: location.href,
      pageTitle: document.title,
      viewport: { width: window.innerWidth, height: window.innerHeight },
      createdAt: new Date().toISOString(),
      status: DEFAULT_STATUS,
      element: d.element || null,
      elementPath: d.elementPath || null,
      fullPath: d.fullPath || null,
      cssClasses: d.cssClasses || "",
      attributes: d.attributes || {},
      computedStyles: d.computedStyles || {},
      boundingBox: d.boundingBox || null,
      pageBoundingBox: d.pageBoundingBox || null,
      nearbyText: d.nearbyText || "",
      reactComponents: (probe && probe.reactComponents) || null,
      vueComponent: (probe && probe.vueComponent) || null,
      vueComponents: (probe && probe.vueComponents) || null,
      sourceFile: (probe && probe.sourceFile) || null,
      componentKey: (probe && probe.componentKey) || null,
      matchingElements: Array.isArray(d.matchingElements) ? d.matchingElements : undefined
    };
  }

  async function addComment() {
    const popoverData = state.popoverData;
    if (!popoverData) return;
    const comment = textareaEl.value.trim();
    if (!comment) {
      textareaEl.focus();
      return;
    }
    addBtnEl.disabled = true;

    let probe = popoverData.probe;
    if (!probe && popoverData.probePromise) {
      try {
        probe = (await popoverData.probePromise) || null;
      } catch {
        probe = null;
      }
    }
    if (state.popoverData !== popoverData) return; // cancelled while probing

    const annotation = buildAnnotation(popoverData, comment, probe);
    if (popoverData.element) refs.set(annotation.id, popoverData.element);

    state.annotations.push(annotation);
    closePopover();
    persist();
    renderMarkers();
    updateToolbar();

    // Local-first workflow: copy this annotation's Markdown immediately so it
    // can be pasted straight into Claude Code / Codex / Cursor / Antigravity.
    const copied = await copyText(buildMarkdown([annotation]));
    toast(
      copied
        ? `Annotation ${annotation.number} added — copied Markdown to clipboard`
        : `Annotation ${annotation.number} added — use Copy Markdown`,
      2600
    );
  }

  // ---------------------------------------------------------------------------
  // Screenshot capture (activeTab + clipboard; never embedded in Markdown)
  // ---------------------------------------------------------------------------

  function nextFrame() {
    return new Promise((resolve) => {
      window.requestAnimationFrame(() => resolve());
    });
  }

  function requestTabCapture() {
    return new Promise((resolve) => {
      if (typeof chrome === "undefined" || !chrome.runtime || typeof chrome.runtime.sendMessage !== "function") {
        resolve({ dataUrl: null, error: "Chrome extension runtime unavailable" });
        return;
      }
      let settled = false;
      const timer = window.setTimeout(() => {
        if (!settled) {
          settled = true;
          resolve({ dataUrl: null, error: "Capture timed out — reload extension or click icon again" });
        }
      }, 4000);
      try {
        chrome.runtime.sendMessage({ type: CAPTURE_MESSAGE }, (response) => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timer);
          if (chrome.runtime.lastError) {
            resolve({ dataUrl: null, error: chrome.runtime.lastError.message || "Runtime error" });
            return;
          }
          if (response && response.ok && typeof response.dataUrl === "string") {
            resolve({ dataUrl: response.dataUrl, error: null });
          } else {
            resolve({ dataUrl: null, error: (response && response.error) || "captureVisibleTab failed" });
          }
        });
      } catch (err) {
        if (!settled) {
          settled = true;
          window.clearTimeout(timer);
          resolve({ dataUrl: null, error: err && err.message ? err.message : "sendMessage failed" });
        }
      }
    });
  }

  function captureTargetRect() {
    if (isElement(state.selected) && state.selected.isConnected) {
      const rect = state.selected.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) return rect;
    }
    for (let i = state.annotations.length - 1; i >= 0; i--) {
      const annotation = state.annotations[i];
      if (!annotation) continue;
      const el = resolveAnnotationElement(annotation);
      if (el && el.isConnected) {
        const rect = el.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) return rect;
      }
      if (annotation.boundingBox && annotation.boundingBox.width > 0 && annotation.boundingBox.height > 0) {
        return annotation.boundingBox;
      }
    }
    return null;
  }

  function loadImage(dataUrl) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("Could not decode capture"));
      img.src = dataUrl;
    });
  }

  function dataUrlToBlob(dataUrl) {
    const parts = String(dataUrl).split(",");
    const header = parts[0] || "";
    const body = parts[1] || "";
    const mimeMatch = header.match(/data:([^;]+)/);
    const mime = mimeMatch ? mimeMatch[1] : "image/png";
    const binary = header.indexOf(";base64") !== -1 ? atob(body) : decodeURIComponent(body);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new Blob([bytes], { type: mime });
  }

  async function cropCaptureBlob(dataUrl) {
    const img = await loadImage(dataUrl);
    const dpr = window.devicePixelRatio || 1;
    const viewportWidth = Math.max(1, window.innerWidth);
    const viewportHeight = Math.max(1, window.innerHeight);
    const captureWidth = img.naturalWidth || round(viewportWidth * dpr);
    const captureHeight = img.naturalHeight || round(viewportHeight * dpr);
    const scaleX = captureWidth / viewportWidth;
    const scaleY = captureHeight / viewportHeight;

    let sx = 0;
    let sy = 0;
    let sw = captureWidth;
    let sh = captureHeight;

    const rect = captureTargetRect();
    if (rect) {
      const rawX = rect.x != null ? rect.x : rect.left;
      const rawY = rect.y != null ? rect.y : rect.top;
      const x = Math.max(0, Math.min(viewportWidth, Number(rawX) || 0));
      const y = Math.max(0, Math.min(viewportHeight, Number(rawY) || 0));
      const width = Math.min(viewportWidth - x, Math.max(0, Number(rect.width) || 0));
      const height = Math.min(viewportHeight - y, Math.max(0, Number(rect.height) || 0));
      if (width > 0 && height > 0) {
        sx = Math.round(x * scaleX);
        sy = Math.round(y * scaleY);
        sw = Math.max(1, Math.min(Math.round(width * scaleX), captureWidth - sx));
        sh = Math.max(1, Math.min(Math.round(height * scaleY), captureHeight - sy));
      }
    }

    const canvas = document.createElement("canvas");
    canvas.width = sw;
    canvas.height = sh;
    const ctx = canvas.getContext("2d");
    if (!ctx) return dataUrlToBlob(dataUrl);
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
    const cropped = await new Promise((resolve) => {
      try {
        canvas.toBlob((blob) => resolve(blob), "image/png");
      } catch {
        resolve(null);
      }
    });
    return cropped || dataUrlToBlob(dataUrl);
  }

  function downloadBlob(blob, filename) {
    try {
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      link.setAttribute("data-copydom-internal", "1");
      link.style.display = "none";
      (document.body || document.documentElement).appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      // ignore download failures
    }
  }

  async function captureScreenshot() {
    if (!built || !host) return;
    if (state.capturing) return;
    state.capturing = true;
    const previousOpacity = host.style.opacity;
    // Hide the overlay for the capture frame so the UI is not in the PNG.
    host.style.opacity = "0";
    try {
      await nextFrame();
      await nextFrame();
      const { dataUrl, error } = await requestTabCapture();
      // Restore overlay visibility immediately after capture completes.
      host.style.opacity = previousOpacity || "";
      if (!dataUrl) {
        toast(`Screenshot failed: ${error || "click the CopyDom icon to re-enable"}`, 3200);
        return;
      }
      const blob = await cropCaptureBlob(dataUrl);
      let copied = false;
      try {
        if (
          navigator.clipboard &&
          typeof navigator.clipboard.write === "function" &&
          typeof ClipboardItem !== "undefined"
        ) {
          await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
          copied = true;
        }
      } catch {
        copied = false;
      }
      if (!copied) downloadBlob(blob, "copydom-capture.png");
      toast(
        copied ? "Screenshot copied to clipboard" : "Screenshot downloaded (copydom-capture.png)",
        2600
      );
    } catch (err) {
      host.style.opacity = previousOpacity || "";
      toast(`Screenshot failed: ${(err && err.message) || "unknown error"}`, 3200);
    } finally {
      host.style.opacity = previousOpacity || "";
      state.capturing = false;
    }
  }

  // ---------------------------------------------------------------------------
  // Runtime errors (captured by probe-main.js in the page MAIN world)
  // ---------------------------------------------------------------------------

  function fetchRuntimeErrors() {
    return new Promise((resolve) => {
      let settled = false;
      const timer = window.setTimeout(() => finish([]), 220);

      function onResult(event) {
        let data;
        try {
          data = typeof event.detail === "string" ? JSON.parse(event.detail) : event.detail;
        } catch {
          return;
        }
        const errors = data && Array.isArray(data.errors) ? data.errors : [];
        finish(errors);
      }

      function finish(errors) {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        document.removeEventListener(ERRORS_RESULT_EVENT, onResult);
        resolve(errors);
      }

      document.addEventListener(ERRORS_RESULT_EVENT, onResult);
      try {
        document.dispatchEvent(new CustomEvent(GET_ERRORS_EVENT));
      } catch {
        finish([]);
      }
    });
  }

  function clearRuntimeErrors() {
    try {
      document.dispatchEvent(new CustomEvent(CLEAR_ERRORS_EVENT));
    } catch {
      // ignore
    }
  }

  // ---------------------------------------------------------------------------
  // Markdown export / clear
  // ---------------------------------------------------------------------------

  function pxToTailwindScale(pxValue) {
    const match = String(pxValue || "").trim().match(/^(-?\d+(?:\.\d+)?)px$/);
    if (!match) return null;
    const px = Number.parseFloat(match[1]);
    if (!Number.isFinite(px)) return null;
    if (px === 0) return "0";
    const steps = px / 4;
    if (Math.abs(steps - Math.round(steps)) < 0.01 && steps >= 0 && steps <= 96) {
      return String(Math.round(steps));
    }
    if (px === 2) return "0.5";
    if (px === 6) return "1.5";
    if (px === 10) return "2.5";
    if (px === 14) return "3.5";
    return `[${Math.round(px * 100) / 100}px]`;
  }

  function mapBoxSpacing(prefix, raw) {
    if (!raw || typeof raw !== "string") return [];
    const parts = raw.trim().split(/\s+/);
    if (!parts.length || parts.every((p) => p === "0px")) return [];
    if (parts.length === 1) {
      const s = pxToTailwindScale(parts[0]);
      return s && s !== "0" ? [`${prefix}-${s}`] : [];
    }
    if (parts.length === 2) {
      const out = [];
      const sy = pxToTailwindScale(parts[0]);
      const sx = pxToTailwindScale(parts[1]);
      if (sy && sy !== "0") out.push(`${prefix}y-${sy}`);
      if (sx && sx !== "0") out.push(`${prefix}x-${sx}`);
      return out;
    }
    if (parts.length === 4) {
      const [t, r, b, l] = parts;
      if (t === b && r === l) return mapBoxSpacing(prefix, `${t} ${r}`);
      const out = [];
      const dirs = [["t", t], ["r", r], ["b", b], ["l", l]];
      for (const [d, v] of dirs) {
        const s = pxToTailwindScale(v);
        if (s && s !== "0") out.push(`${prefix}${d}-${s}`);
      }
      return out;
    }
    return [];
  }

  function suggestTailwindClasses(styles) {
    if (!styles || typeof styles !== "object") return [];
    const hints = [];
    if (styles.display === "flex") hints.push("flex");
    else if (styles.display === "inline-flex") hints.push("inline-flex");
    else if (styles.display === "grid") hints.push("grid");
    else if (styles.display === "inline-grid") hints.push("inline-grid");
    else if (styles.display === "none") hints.push("hidden");

    if ((styles.display === "flex" || styles.display === "inline-flex") && styles.flexDirection === "column") {
      hints.push("flex-col");
    }
    if (styles.gap && styles.gap !== "normal" && styles.gap !== "0px") {
      const firstGap = String(styles.gap).trim().split(/\s+/)[0];
      const g = pxToTailwindScale(firstGap);
      if (g && g !== "0") hints.push(`gap-${g}`);
    }
    hints.push(...mapBoxSpacing("p", styles.padding));
    hints.push(...mapBoxSpacing("m", styles.margin));

    const radiusMap = {
      "2px": "rounded-xs",
      "4px": "rounded-sm",
      "6px": "rounded-md",
      "8px": "rounded-lg",
      "12px": "rounded-xl",
      "16px": "rounded-2xl",
      "24px": "rounded-3xl",
      "9999px": "rounded-full"
    };
    if (styles.borderRadius && styles.borderRadius !== "0px") {
      const r = String(styles.borderRadius).trim();
      hints.push(radiusMap[r] || `rounded-[${r}]`);
    }

    const fontMap = {
      "12px": "text-xs",
      "14px": "text-sm",
      "16px": "text-base",
      "18px": "text-lg",
      "20px": "text-xl",
      "24px": "text-2xl",
      "30px": "text-3xl",
      "36px": "text-4xl",
      "48px": "text-5xl",
      "60px": "text-6xl",
      "72px": "text-7xl"
    };
    if (styles.fontSize) {
      const fs = String(styles.fontSize).trim();
      hints.push(fontMap[fs] || `text-[${fs}]`);
    }

    const weightMap = {
      "300": "font-light",
      "400": "font-normal",
      "500": "font-medium",
      "600": "font-semibold",
      "700": "font-bold",
      "800": "font-extrabold"
    };
    if (styles.fontWeight && weightMap[String(styles.fontWeight).trim()]) {
      hints.push(weightMap[String(styles.fontWeight).trim()]);
    }

    if (styles.lineHeight && styles.fontSize && styles.lineHeight === styles.fontSize) {
      hints.push("leading-none");
    }
    return hints;
  }

  function buildMarkdown(annotations, runtimeErrors) {
    const lines = [];
    lines.push(`## Page Feedback: ${document.title || location.pathname}`);
    lines.push("");
    lines.push(`**URL:** ${location.href}`);
    lines.push(`**Viewport:** ${window.innerWidth}×${window.innerHeight}`);
    lines.push("");
    for (const annotation of annotations) {
      const a = annotation || {};
      lines.push(`### ${a.number || "?"}. ${a.comment || ""}`);
      lines.push("");
      if (a.kind === "area") lines.push(`- **Type:** Area selection`);
      if (a.element) lines.push(`- **Element:** \`${a.element}\``);
      const selector = a.fullPath || a.elementPath;
      if (selector) lines.push(`- **CSS Selector:** \`${selector}\``);
      if (a.elementPath && a.fullPath && a.elementPath !== a.fullPath) {
        lines.push(`- **Element Path:** \`${a.elementPath}\``);
      }
      if (a.reactComponents) lines.push(`- **React Components:** \`${a.reactComponents}\``);
      const vue = a.vueComponents || a.vueComponent;
      if (vue) lines.push(`- **Vue Components:** \`${vue}\``);
      if (a.sourceFile) lines.push(`- **Source:** \`${a.sourceFile}\``);
      if (a.componentKey) lines.push(`- **Key:** \`${a.componentKey}\``);
      const styleEntries =
        a.computedStyles && typeof a.computedStyles === "object"
          ? Object.entries(a.computedStyles)
          : [];
      if (styleEntries.length) {
        lines.push(`- **Computed Styles:**`);
        for (const [prop, value] of styleEntries) {
          lines.push(`  - \`${prop}\`: \`${value}\``);
        }
        const twHints = suggestTailwindClasses(a.computedStyles);
        if (twHints.length) {
          lines.push(`- **Tailwind Hints:** \`${twHints.join(" ")}\``);
        }
      }
      if (a.nearbyText) lines.push(`- **Nearby Text:** ${a.nearbyText}`);
      if (a.boundingBox) lines.push(`- **Bounding Box:** \`${JSON.stringify(a.boundingBox)}\``);
      if (Array.isArray(a.matchingElements) && a.matchingElements.length) {
        lines.push(
          `- **Matching Elements:** ${a.matchingElements
            .map((item) => `\`${(item && (item.elementPath || item.element)) || ""}\``)
            .join(", ")}`
        );
      }
      lines.push("");
    }
    if (Array.isArray(runtimeErrors) && runtimeErrors.length) {
      lines.push("## Recent Console / Runtime Errors");
      lines.push("");
      for (const error of runtimeErrors) {
        if (!error) continue;
        const type = String(error.type || "error").replace(/`/g, "'");
        const message = String(error.message || "").replace(/`/g, "'").replace(/\s+/g, " ").trim().slice(0, 300);
        if (!message) continue;
        const timestamp = error.timestamp ? ` (${error.timestamp})` : "";
        lines.push(`- **${type}**${timestamp}: \`${message}\``);
      }
      lines.push("");
    }
    lines.push("---");
    lines.push("");
    return lines.join("\n");
  }

  async function copyAllFeedback() {
    if (!state.annotations.length) {
      toast("No annotations to copy", 1600);
      return;
    }
    const runtimeErrors = await fetchRuntimeErrors();
    const copied = await copyText(buildMarkdown(state.annotations, runtimeErrors));
    const count = state.annotations.length;
    if (copied) flashCopySuccess();
    toast(
      copied
        ? `Copied ${count} annotation${count === 1 ? "" : "s"} as Markdown`
        : "Copy failed — clipboard unavailable",
      2200
    );
  }

  function clearAll() {
    state.annotations = [];
    refs.clear();
    closePopover();
    cancelDrag();
    hideHighlight();
    clearRuntimeErrors();
    persist();
    renderMarkers();
    updateToolbar();
    toast("Cleared all annotations", 1600);
  }

  // ---------------------------------------------------------------------------
  // Pause animations (only page-level DOM mutation, always reverted)
  // ---------------------------------------------------------------------------

  function setPaused(paused) {
    state.paused = !!paused;
    let style = document.getElementById(PAUSE_STYLE_ID);
    if (state.paused) {
      if (!style) {
        style = document.createElement("style");
        style.id = PAUSE_STYLE_ID;
        style.textContent =
          "*, *::before, *::after { animation-play-state: paused !important; transition: none !important; }";
        (document.head || document.documentElement).appendChild(style);
      }
    } else if (style) {
      style.remove();
    }
    if (built) updateToolbar();
  }

  // ---------------------------------------------------------------------------
  // Event handlers
  // ---------------------------------------------------------------------------

  function onMouseDown(event) {
    if (!state.active || state.minimized) return;
    if (isOwnEvent(event)) return;
    if (!state.editMode && !state.areaMode) return;
    if (state.popoverOpen) return;

    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();

    if (state.areaMode) {
      state.dragging = true;
      state.dragStart = { x: event.clientX, y: event.clientY };
      state.dragCurrent = { x: event.clientX, y: event.clientY };
      updateAreaRect();
    }
  }

  function onMouseMove(event) {
    if (!state.active || state.minimized) return;
    if (isOwnEvent(event)) {
      if (!state.popoverOpen && !state.dragging) hideHighlight();
      return;
    }

    if (state.dragging && state.areaMode) {
      state.dragCurrent = { x: event.clientX, y: event.clientY };
      updateAreaRect();
      return;
    }

    if (state.popoverOpen) return;
    if (!state.editMode || state.areaMode) return;

    const el = pickElement(event);
    if (!el) {
      state.hovered = null;
      hideHighlight();
      return;
    }
    state.hovered = el;
    showHighlightForElement(el, false);
  }

  function onMouseUp(event) {
    if (!state.active || state.minimized) return;
    if (!state.dragging) return;
    if (isOwnEvent(event)) return;

    event.preventDefault();
    event.stopPropagation();
    const rect = normalizedDragRect();
    cancelDrag();
    if (!rect || rect.width < 6 || rect.height < 6) return;
    if (state.popoverOpen) closePopover();
    selectArea(rect);
  }

  function onClick(event) {
    if (!state.active || state.minimized) return;
    if (!event.isTrusted) return;
    if (event.target && event.target.getAttribute && event.target.getAttribute("data-copydom-internal")) return;
    if (isOwnEvent(event)) return;
    if (state.popoverOpen) return;
    if (state.areaMode || !state.editMode) return;

    const el = pickElement(event);
    if (!el) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    selectElement(el);
  }

  function onKeyDown(event) {
    if (!state.active) return;
    if (event.key !== "Escape") return;
    if (state.popoverOpen) {
      closePopover();
      return;
    }
    if (state.dragging) cancelDrag();
  }

  function onShadowClick(event) {
    const target = event.target && event.target.closest ? event.target.closest("[data-action]") : null;
    if (target) {
      event.preventDefault();
      event.stopPropagation();
      const action = target.dataset.action;
      if (action === "edit") {
        state.editMode = !state.editMode;
        if (!state.editMode) hideHighlight();
        updateToolbar();
      } else if (action === "pause") {
        setPaused(!state.paused);
      } else if (action === "area") {
        state.areaMode = !state.areaMode;
        cancelDrag();
        hideHighlight();
        updateToolbar();
      } else if (action === "markers") {
        state.markersHidden = !state.markersHidden;
        renderMarkers();
        updateToolbar();
      } else if (action === "capture") {
        captureScreenshot();
      } else if (action === "copy") {
        copyAllFeedback();
      } else if (action === "clear") {
        clearAll();
      } else if (action === "close") {
        deactivate();
      } else if (action === "add") {
        addComment();
      } else if (action === "cancel") {
        closePopover();
      }
      return;
    }

    const pill = event.target && event.target.closest ? event.target.closest("#ag-pill") : null;
    if (pill) {
      event.preventDefault();
      event.stopPropagation();
      state.minimized = !state.minimized;
      if (state.minimized) {
        closePopover();
        cancelDrag();
        hideHighlight();
      }
      updateToolbar();
      return;
    }

    const marker = event.target && event.target.closest ? event.target.closest(".ag-marker") : null;
    if (marker) {
      event.preventDefault();
      event.stopPropagation();
      focusAnnotation(marker.dataset.id);
    }
  }

  function focusAnnotation(annotationId) {
    const annotation = state.annotations.find((a) => a.id === annotationId);
    if (!annotation) return;
    const el = resolveAnnotationElement(annotation);
    if (el && typeof el.scrollIntoView === "function") {
      try {
        el.scrollIntoView({ behavior: "smooth", block: "center", inline: "center" });
      } catch {
        el.scrollIntoView();
      }
    } else if (annotation.pageBoundingBox) {
      window.scrollTo({
        top: Math.max(0, annotation.pageBoundingBox.y - 120),
        behavior: "smooth"
      });
    }
    toast(`${annotation.number}. ${annotation.comment}`, 2600);
  }

  // ---------------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------------

  let listenersAttached = false;

  function attachDocumentListeners() {
    if (listenersAttached) return;
    listenersAttached = true;
    document.addEventListener("mousedown", onMouseDown, true);
    document.addEventListener("mousemove", onMouseMove, true);
    document.addEventListener("mouseup", onMouseUp, true);
    document.addEventListener("click", onClick, true);
    document.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("scroll", schedulePositionUpdate, true);
    window.addEventListener("resize", schedulePositionUpdate, true);
  }

  async function activate() {
    buildUi();
    if (!listenersAttached) attachDocumentListeners();
    await restoreState();

    state.active = true;
    state.minimized = false;
    host.style.display = "block";
    updateToolbar();
    renderMarkers();
  }

  function deactivate() {
    state.active = false;
    setPaused(false);
    cancelDrag();
    closePopover();
    state.hovered = null;
    hideHighlight();
    syncPageCursor();
    if (built && host) host.style.display = "none";
  }

  function toggleActive() {
    if (state.active) deactivate();
    else activate();
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message !== "object") return undefined;
    if (message.type === "COPYDOM_TOGGLE") {
      toggleActive();
      sendResponse({ ok: true, active: state.active });
      return undefined;
    }
    if (message.type === "COPYDOM_ACTIVATE") {
      activate();
      sendResponse({ ok: true, active: true });
      return undefined;
    }
    if (message.type === "COPYDOM_DEACTIVATE") {
      deactivate();
      sendResponse({ ok: true, active: false });
      return undefined;
    }
    if (message.type === "COPYDOM_STATE") {
      sendResponse({ ok: true, active: state.active, annotations: state.annotations.length });
      return undefined;
    }
    return undefined;
  });

  // Expose a tiny debug handle for manual inspection in the page console.
  window.__copyDomExtension = {
    toggle: toggleActive,
    activate,
    deactivate,
    getState: () => ({
      active: state.active,
      minimized: state.minimized,
      editMode: state.editMode,
      areaMode: state.areaMode,
      paused: state.paused,
      markersHidden: state.markersHidden,
      annotations: state.annotations
    })
  };
})();
