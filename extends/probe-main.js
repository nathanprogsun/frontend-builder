/**
 * CopyDom Overlay — MAIN world probe.
 *
 * Runs in the page's own JavaScript world (injected with world: "MAIN") so it
 * can read React Fiber / Vue instance internals that isolated content scripts
 * cannot access. It never modifies the page: content-ui.js marks the target
 * element with a temporary attribute, dispatches a probe request CustomEvent,
 * and this script replies with a response CustomEvent.
 *
 * Events:
 *   request  "copydom-extension:probe-request"  detail: JSON { token, attr }
 *   response "copydom-extension:probe-response" detail: JSON { token, ... }
 *   get      "copydom:get-errors"               -> "copydom:errors-result" detail: JSON { errors }
 *   clear    "copydom:clear-errors"
 *
 * Runtime error capture: while active, uncaught errors, unhandled rejections
 * and console.error calls are stored in a small in-memory ring buffer (last 5
 * unique messages, each truncated to 300 chars). Nothing is sent off-device.
 */

(() => {
  if (window.__copyDomExtensionProbeInstalled) return;
  window.__copyDomExtensionProbeInstalled = true;

  const REQUEST_EVENT = "copydom-extension:probe-request";
  const RESPONSE_EVENT = "copydom-extension:probe-response";
  const GET_ERRORS_EVENT = "copydom:get-errors";
  const ERRORS_RESULT_EVENT = "copydom:errors-result";
  const CLEAR_ERRORS_EVENT = "copydom:clear-errors";
  const DEFAULT_ATTR = "data-copydom-probe";
  const ERROR_LIMIT = 5;
  const ERROR_MAX_LENGTH = 300;
  const runtimeErrors = [];

  function formatErrorArg(arg) {
    if (arg instanceof Error) {
      return arg.stack ? String(arg.stack) : String(arg.message || arg.name || "Error");
    }
    if (typeof arg === "string") return arg;
    if (arg === null || arg === undefined) return String(arg);
    if (typeof arg === "object") {
      try {
        return JSON.stringify(arg);
      } catch {
        try {
          return String(arg);
        } catch {
          return "[object]";
        }
      }
    }
    return String(arg);
  }

  function pushRuntimeError(type, message) {
    let text = String(message == null ? "" : message).replace(/\s+/g, " ").trim();
    if (!text) return;
    if (text.length > ERROR_MAX_LENGTH) text = text.slice(0, ERROR_MAX_LENGTH);
    const kind = String(type || "error");
    // Unique messages only: skip an exact duplicate already in the buffer.
    for (const existing of runtimeErrors) {
      if (existing && existing.type === kind && existing.message === text) return;
    }
    runtimeErrors.push({
      type: kind,
      message: text,
      timestamp: new Date().toISOString()
    });
    while (runtimeErrors.length > ERROR_LIMIT) runtimeErrors.shift();
  }

  window.addEventListener("error", (event) => {
    try {
      const error = event && event.error;
      let message = error && error.message ? error.message : event && event.message ? event.message : "Script error";
      if (event && event.filename) {
        message += ` (${event.filename}${event.lineno ? `:${event.lineno}` : ""})`;
      }
      pushRuntimeError("error", message);
    } catch {
      // never interfere with the page
    }
  });

  window.addEventListener("unhandledrejection", (event) => {
    try {
      const reason = event && event.reason;
      const message =
        reason && typeof reason === "object" && "message" in reason
          ? reason.message
          : formatErrorArg(reason);
      pushRuntimeError("unhandledrejection", message || "Unhandled rejection");
    } catch {
      // never interfere with the page
    }
  });

  try {
    const originalConsoleError = console.error.bind(console);
    console.error = function (...args) {
      try {
        pushRuntimeError("console.error", args.map(formatErrorArg).join(" "));
      } catch {
        // never interfere with the page
      }
      return originalConsoleError(...args);
    };
  } catch {
    // ignore if console cannot be wrapped
  }

  document.addEventListener(GET_ERRORS_EVENT, () => {
    document.dispatchEvent(
      new CustomEvent(ERRORS_RESULT_EVENT, {
        detail: JSON.stringify({ errors: runtimeErrors.slice() })
      })
    );
  });

  document.addEventListener(CLEAR_ERRORS_EVENT, () => {
    runtimeErrors.length = 0;
  });

  const SKIP_NAMES = new Set([
    "Fragment",
    "Suspense",
    "SuspenseList",
    "StrictMode",
    "Profiler",
    "Anonymous",
    "root",
    "HeadManagerContext",
    "Root",
    "ServerRoot",
    "AppRouter",
    "RootErrorBoundary",
    "ErrorBoundary",
    "ErrorBoundaryHandler",
    "Router",
    "NavigationPromisesContext",
    "PathParamsContext",
    "PathnameContext",
    "SearchParamsContext",
    "GlobalLayoutRouterContext",
    "AppRouterContext",
    "LayoutRouterContext",
    "HotReload",
    "AppDevOverlayErrorBoundary",
    "DevRootHTTPAccessFallbackBoundary",
    "HTTPAccessFallbackBoundary",
    "HTTPAccessFallbackErrorBoundary",
    "RedirectBoundary",
    "RedirectErrorBoundary",
    "__next_root_layout_boundary__",
    "SegmentViewNode",
    "OuterLayoutRouter",
    "InnerLayoutRouter",
    "SegmentStateProvider",
    "TemplateContext",
    "RenderFromTemplateContext",
    "ScrollHandler",
    "InnerScrollHandler",
    "LoadingBoundary",
    "NotFoundBoundary",
    "NotFoundErrorBoundary",
    "ClientPageRoot",
    "BailoutToCSR",
    "ClientSegmentRoot",
    "MetadataBoundary",
    "ViewportBoundary",
    "OutletBoundary",
    "StaticGenerationSearchParamsBailoutProvider",
    "AsyncMetadataOutlet",
    "ServerInsertedHTMLContext",
    "FocusAndScrollRef"
  ]);

  function isInternalFrameworkName(name) {
    if (!name) return true;
    if (SKIP_NAMES.has(name)) return true;
    if (name.startsWith("__next_")) return true;
    if (/\.Provider$|\.Consumer$/.test(name)) return true;
    return false;
  }

  function isElement(value) {
    return value && value.nodeType === 1;
  }

  function ownKeys(node) {
    try {
      return Object.keys(node);
    } catch {
      return [];
    }
  }

  function findKey(node, prefixes) {
    for (const key of ownKeys(node)) {
      for (const prefix of prefixes) {
        if (key.startsWith(prefix)) return key;
      }
    }
    return null;
  }

  function componentNameFromType(type) {
    if (!type) return null;
    if (typeof type === "string") return null; // host element (div, span, ...)

    if (typeof type === "function") {
      return type.displayName || type.name || null;
    }

    if (typeof type === "object") {
      if (typeof type.displayName === "string" && type.displayName) return type.displayName;

      // React.memo(Component) -> { $$typeof: Symbol(react.memo), type: Component }
      if (type.type && typeof type.type !== "string") {
        const inner = componentNameFromType(type.type);
        if (inner) return inner;
      }

      // React.forwardRef((props, ref) => ...) -> { $$typeof: Symbol(react.forward_ref), render }
      if (typeof type.render === "function") {
        return type.render.displayName || type.render.name || null;
      }

      // React.lazy -> { _payload: { _result: Component } }
      if (type._payload && type._payload._result) {
        return componentNameFromType(type._payload._result);
      }
    }

    return null;
  }

  function getFiberName(fiber) {
    if (!fiber) return null;

    // Class/function components expose type; some wrappers expose elementType.
    let name = componentNameFromType(fiber.type) || componentNameFromType(fiber.elementType);

    if (!name && typeof fiber.type === "object" && fiber.type !== null) {
      name = componentNameFromType(fiber.type);
    }

    if (!name || isInternalFrameworkName(name)) return null;
    return name;
  }

  function formatSource(source) {
    if (!source || typeof source !== "object") return null;
    const fileName = source.fileName || source.sourceFileName || source.file || null;
    if (!fileName) return null;
    const line = source.lineNumber || source.line || null;
    const column = source.columnNumber || source.column || null;
    if (line != null) {
      return column != null ? `${fileName}:${line}:${column}` : `${fileName}:${line}`;
    }
    return String(fileName);
  }

  function cleanSourcePath(raw) {
    if (!raw || typeof raw !== "string") return null;
    let file = raw.trim();
    file = file.replace(/^webpack-internal:\/\/\/(?:\([^)]+\)\/)?(?:\.\/)?/, "");
    file = file.replace(/^turbopack:\/\/\/\[project\]\/(?:\.\/)?/, "");
    file = file.replace(/^rsc:\/\/\/[^/]+\//, "");
    file = file.replace(/^https?:\/\/[^/]+\//, "");
    file = file.replace(/^\.\//, "");
    return file || null;
  }

  function isLibraryFrame(file) {
    if (!file) return true;
    return /(?:^|\/)node_modules\/|next\/dist\/|react-dom|react\/cjs|scheduler\//.test(file);
  }

  // React 19 dev mode stores an Error stack on fiber._debugStack when
  // _debugSource is absent. Prefer the first user-code frame over library/chunk frames.
  function sourceFromDebugStack(fiber) {
    if (!fiber) return null;
    let stack = null;
    try {
      stack = fiber._debugStack && fiber._debugStack.stack;
    } catch {
      stack = null;
    }
    if (typeof stack !== "string" || !stack) return null;
    const frames = stack.split("\n");
    let fallback = null;
    for (const frame of frames) {
      const match = frame.match(/(?:\(|at\s+)([^\s()]+?):(\d+)(?::(\d+))?\)?\s*$/);
      if (!match) continue;
      const rawFile = match[1];
      if (!rawFile || /^(?:Error|at)$/i.test(rawFile)) continue;
      const line = match[2];
      const col = match[3];
      const shortFile = cleanSourcePath(rawFile);
      if (!shortFile) continue;
      const formatted = col ? `${shortFile}:${line}:${col}` : `${shortFile}:${line}`;
      if (!isLibraryFrame(shortFile)) return formatted;
      if (!fallback) fallback = formatted;
    }
    return fallback;
  }

  function sourceFromFiber(fiber) {
    if (!fiber) return null;
    let cursor = fiber;
    let guard = 0;
    while (cursor && guard++ < 12) {
      const source =
        formatSource(cursor._debugSource) ||
        formatSource(cursor.__source) ||
        (cursor._debugOwner && formatSource(cursor._debugOwner._debugSource)) ||
        sourceFromDebugStack(cursor);
      if (source) return source;
      if (!cursor._debugOwner || cursor._debugOwner === cursor) break;
      cursor = cursor._debugOwner;
    }
    return null;
  }

  function fiberForNode(node) {
    // React 17+: __reactFiber$<random>; React 16: __reactInternalInstance$<random>.
    const key = findKey(node, ["__reactFiber$", "__reactInternalInstance$"]);
    if (key) return node[key];
    if (node.__reactFiber) return node.__reactFiber;
    return null;
  }

  function searchFiberTree(rootFiber, target) {
    if (!rootFiber) return null;
    const stack = [rootFiber];
    let visited = 0;
    while (stack.length && visited < 4000) {
      const fiber = stack.pop();
      visited += 1;
      if (!fiber || typeof fiber !== "object") continue;
      if (fiber.stateNode === target) return fiber;
      if (fiber.child) stack.push(fiber.child);
      if (fiber.sibling) stack.push(fiber.sibling);
    }
    return null;
  }

  function walkParents(start) {
    const chain = [];
    let node = start;
    let guard = 0;
    while (node && guard++ < 60) {
      chain.push(node);
      node = node.parentElement || node.host || null;
    }
    return chain;
  }

  function findFiberForElement(element) {
    const chain = walkParents(element);

    for (const node of chain) {
      if (!isElement(node)) continue;
      const fiber = fiberForNode(node);
      if (fiber) return { fiber, hostNode: node };
    }

    // Fallback: React 18+ attaches __reactContainer$<random> on the root DOM node.
    for (const node of chain) {
      if (!isElement(node)) continue;
      const containerKey = findKey(node, ["__reactContainer$"]);
      if (!containerKey) continue;
      const container = node[containerKey];
      const found = searchFiberTree(container, element);
      if (found) return { fiber: found, hostNode: element };
      // __reactContainer$ may itself be the HostRoot fiber.
      const foundAgain = searchFiberTree(container && container.current, element);
      if (foundAgain) return { fiber: foundAgain, hostNode: element };
    }

    return null;
  }

  function extractReactInfo(element) {
    const found = findFiberForElement(element);
    if (!found || !found.fiber) return null;

    const names = [];
    let sourceFile = null;
    let componentKey = null;
    let cursor = found.fiber;
    let guard = 0;

    while (cursor && guard++ < 500) {
      const name = getFiberName(cursor);
      if (name) {
        // Walk leaf -> root then reverse so the root component comes first.
        if (names[names.length - 1] !== name) names.push(name);
      }
      if (!componentKey && cursor.key != null && (typeof cursor.key === "string" || typeof cursor.key === "number")) {
        const keyStr = String(cursor.key).trim();
        if (keyStr && !keyStr.startsWith(".")) componentKey = keyStr;
      }
      if (!sourceFile) sourceFile = sourceFromFiber(cursor);
      cursor = cursor.return;
    }

    names.reverse();

    if (!sourceFile) {
      // Sometimes the host fiber points at its owner via _debugOwner only.
      sourceFile = sourceFromFiber(found.fiber);
    }

    if (!names.length && !sourceFile) return null;
    return {
      reactComponents: names.length ? names.map((name) => `<${name}>`).join(" ") : null,
      reactComponentNames: names,
      sourceFile,
      componentKey
    };
  }

  function extractVueInfo(element) {
    const chain = walkParents(element);

    for (const node of chain) {
      if (!isElement(node)) continue;

      // Vue 3: component instance exposed as __vueParentComponent.
      if (node.__vueParentComponent) {
        const names = [];
        let sourceFile = null;
        let cursor = node.__vueParentComponent;
        let guard = 0;
        while (cursor && guard++ < 200) {
          const type = cursor.type || {};
          const options = cursor.$ && cursor.$options ? cursor.$options : {};
          const name =
            (typeof type.name === "string" && type.name) ||
            (typeof type.__name === "string" && type.__name) ||
            (typeof options.name === "string" && options.name) ||
            (typeof options.__name === "string" && options.__name) ||
            (typeof options._componentTag === "string" && options._componentTag) ||
            null;
          if (name && names[names.length - 1] !== name) names.push(name);
          const file = (typeof type.__file === "string" && type.__file) || (typeof options.__file === "string" && options.__file) || null;
          if (!sourceFile && file) sourceFile = file;
          cursor = cursor.parent || null;
        }
        names.reverse();
        if (names.length || sourceFile) {
          return {
            vueComponent: names.length ? names.join(" > ") : null,
            vueComponents: names.length ? names.map((name) => `<${name}>`).join(" ") : null,
            sourceFile
          };
        }
      }

      // Vue 2: root instance exposed as __vue__.
      if (node.__vue__) {
        const names = [];
        let sourceFile = null;
        let cursor = node.__vue__;
        let guard = 0;
        while (cursor && guard++ < 200) {
          const options = cursor.$options || {};
          const name = options.name || options._componentTag || null;
          if (name && names[names.length - 1] !== name) names.push(name);
          const file = options.__file || null;
          if (!sourceFile && file) sourceFile = file;
          cursor = cursor.$parent || null;
        }
        names.reverse();
        if (names.length || sourceFile) {
          return {
            vueComponent: names.length ? names.join(" > ") : null,
            vueComponents: names.length ? names.map((name) => `<${name}>`).join(" ") : null,
            sourceFile
          };
        }
      }
    }

    return null;
  }

  const VLQ_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const sourceMapCache = new Map();

  function decodeVlqSegment(str, indexRef) {
    let result = 0;
    let shift = 0;
    while (indexRef.i < str.length) {
      const digit = VLQ_CHARS.indexOf(str[indexRef.i++]);
      if (digit === -1) break;
      result += (digit & 31) << shift;
      shift += 5;
      if ((digit & 32) === 0) break;
    }
    const negative = (result & 1) === 1;
    const value = result >> 1;
    return negative ? -value : value;
  }

  function lookupSourceMapPosition(map, targetLine, targetCol) {
    if (!map || typeof map.mappings !== "string" || !Array.isArray(map.sources)) return null;
    const lines = map.mappings.split(";");
    if (targetLine < 1 || targetLine > lines.length) return null;
    let srcIdx = 0;
    let srcLine = 0;
    let srcCol = 0;
    let best = null;

    for (let lineIdx = 0; lineIdx < targetLine; lineIdx++) {
      let genCol = 0;
      const lineStr = lines[lineIdx];
      if (!lineStr) continue;
      const segments = lineStr.split(",");
      for (const seg of segments) {
        if (!seg) continue;
        const ref = { i: 0 };
        genCol += decodeVlqSegment(seg, ref);
        if (ref.i >= seg.length) continue;
        srcIdx += decodeVlqSegment(seg, ref);
        srcLine += decodeVlqSegment(seg, ref);
        srcCol += decodeVlqSegment(seg, ref);
        if (ref.i < seg.length) decodeVlqSegment(seg, ref); // name delta
        if (lineIdx === targetLine - 1) {
          if (genCol <= targetCol || !best) {
            best = { source: map.sources[srcIdx], line: srcLine + 1, column: srcCol + 1 };
          }
          if (genCol >= targetCol) break;
        }
      }
    }
    if (!best || !best.source) return null;
    const cleaned = cleanSourcePath(best.source);
    return cleaned ? `${cleaned}:${best.line}:${best.column}` : null;
  }

  async function fetchSourceMap(chunkUrl) {
    if (sourceMapCache.has(chunkUrl)) return sourceMapCache.get(chunkUrl);
    const promise = (async () => {
      try {
        if (typeof fetch !== "function" || typeof AbortController !== "function") return null;
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 500);
        try {
          const res = await fetch(`${chunkUrl}.map`, { signal: ctrl.signal, credentials: "same-origin" });
          if (!res || !res.ok) return null;
          return await res.json();
        } finally {
          clearTimeout(timer);
        }
      } catch {
        return null;
      }
    })();
    sourceMapCache.set(chunkUrl, promise);
    return promise;
  }

  async function resolveSourceMapLocation(sourceFile) {
    if (!sourceFile || typeof sourceFile !== "string") return sourceFile;
    const match = sourceFile.match(/^(.+\.(?:js|mjs|cjs)):(\d+)(?::(\d+))?$/);
    if (!match) return sourceFile;
    const pathPart = match[1];
    const lineNum = Number.parseInt(match[2], 10);
    const colNum = match[3] ? Number.parseInt(match[3], 10) : 0;
    if (!Number.isFinite(lineNum) || lineNum <= 0) return sourceFile;
    if (!/(?:^|\/)(?:_next\/static|assets|chunks|build)\//.test(pathPart)) return sourceFile;
    try {
      const origin = typeof location !== "undefined" && location.origin && location.origin !== "null"
        ? location.origin
        : "";
      if (!origin) return sourceFile;
      const chunkUrl = new URL(pathPart.startsWith("/") ? pathPart : `/${pathPart}`, origin).href;
      const map = await fetchSourceMap(chunkUrl);
      const resolved = lookupSourceMapPosition(map, lineNum, colNum);
      if (resolved && !isLibraryFrame(resolved)) return resolved;
      return resolved || sourceFile;
    } catch {
      return sourceFile;
    }
  }

  function inspectElement(element) {
    const result = {
      tag: element.tagName ? element.tagName.toLowerCase() : null,
      reactComponents: null,
      sourceFile: null,
      componentKey: null,
      vueComponent: null,
      vueComponents: null,
      framework: "unknown"
    };

    let react = null;
    let vue = null;
    try {
      react = extractReactInfo(element);
    } catch {
      react = null;
    }
    try {
      vue = extractVueInfo(element);
    } catch {
      vue = null;
    }

    if (react) {
      result.reactComponents = react.reactComponents;
      result.sourceFile = react.sourceFile || result.sourceFile;
      result.componentKey = react.componentKey || null;
      result.framework = "react";
    }

    if (vue) {
      result.vueComponent = vue.vueComponent;
      result.vueComponents = vue.vueComponents;
      result.sourceFile = result.sourceFile || vue.sourceFile;
      result.framework = result.framework === "react" ? "react+vue" : "vue";
    }

    return result;
  }

  document.addEventListener(REQUEST_EVENT, async (event) => {
    let request;
    try {
      request = typeof event.detail === "string" ? JSON.parse(event.detail) : event.detail;
    } catch {
      return;
    }
    if (!request || !request.token) return;

    const attr = typeof request.attr === "string" && /^[A-Za-z0-9_-]+$/.test(request.attr)
      ? request.attr
      : DEFAULT_ATTR;

    const token = String(request.token).replace(/["\\]/g, "\\$&");
    let target = null;
    try {
      target = document.querySelector(`[${attr}="${token}"]`);
    } catch {
      target = null;
    }

    const response = {
      token: request.token,
      tag: null,
      reactComponents: null,
      sourceFile: null,
      componentKey: null,
      vueComponent: null,
      vueComponents: null,
      framework: "unknown"
    };

    if (target) {
      Object.assign(response, inspectElement(target));
      if (response.sourceFile) {
        response.sourceFile = await resolveSourceMapLocation(response.sourceFile);
      }
    }

    document.dispatchEvent(
      new CustomEvent(RESPONSE_EVENT, {
        detail: JSON.stringify(response)
      })
    );
  });
})();
