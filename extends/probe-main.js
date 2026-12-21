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
    "root"
  ]);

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

    if (!name || SKIP_NAMES.has(name)) return null;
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

  // React 19 dev mode stores an Error stack on fiber._debugStack when
  // _debugSource is absent. Extract the first "file:line" hint from it.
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
    for (const frame of frames) {
      const match = frame.match(/(?:\(|at\s+)([^\s()]+?):(\d+)(?::\d+)?\)?\s*$/);
      if (!match) continue;
      const file = match[1];
      if (!file || /^(?:Error|at)$/i.test(file)) continue;
      const line = match[2];
      const shortFile = file.replace(/^https?:\/\/[^/]+\//, "");
      return `${shortFile}:${line}`;
    }
    return null;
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
    let cursor = found.fiber;
    let guard = 0;

    while (cursor && guard++ < 500) {
      const name = getFiberName(cursor);
      if (name) {
        // Walk leaf -> root then reverse so the root component comes first.
        if (names[names.length - 1] !== name) names.push(name);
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
      sourceFile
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

  function inspectElement(element) {
    const result = {
      tag: element.tagName ? element.tagName.toLowerCase() : null,
      reactComponents: null,
      sourceFile: null,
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

  document.addEventListener(REQUEST_EVENT, (event) => {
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
      vueComponent: null,
      vueComponents: null,
      framework: "unknown"
    };

    if (target) {
      Object.assign(response, inspectElement(target));
    }

    document.dispatchEvent(
      new CustomEvent(RESPONSE_EVENT, {
        detail: JSON.stringify(response)
      })
    );
  });
})();
