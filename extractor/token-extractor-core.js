/**
 * Frontend Builder - Token Extractor Core
 *
 * Zero-dependency, browser-side design token extraction.
 *
 * Usage inside a page (host browser, DevTools console, or Playwright):
 *   1. Inject this file (e.g. page.addScriptTag({ content }) or paste into console)
 *   2. Call extractDesignTokens()
 *
 * The function returns a JSON-serializable object:
 *   { meta, colors, typography, shapeAndSpacing, motion, cssVariables, landmarks, svgSummary, interactions }
 *
 * Constraints honored:
 *   - Colors are normalized to lowercase hex; transparent colors are ignored.
 *   - Backgrounds are clustered by rendered area (width * height).
 *   - Text colors are clustered by frequency.
 *   - Accent is derived from high-saturation buttons / links.
 *   - Cross-origin stylesheets are skipped safely (try/catch).
 *   - At most 2000 visible nodes are inspected; target runtime < 500ms.
 */
(function (global) {
  "use strict";

  var DEFAULT_MAX_ELEMENTS = 2000;
  var MAX_INSPECTED = 12000;
  var MAX_TEXT_PREVIEW = 80;

  var SKIP_TAGS = {
    SCRIPT: 1,
    STYLE: 1,
    NOSCRIPT: 1,
    TEMPLATE: 1,
    LINK: 1,
    META: 1,
    TITLE: 1,
    HEAD: 1,
    BR: 1,
    WBR: 1,
    SOURCE: 1,
    TRACK: 1,
    PARAM: 1,
    BASE: 1,
    SVG: 1,
  };

  /* ------------------------------------------------------------------ *
   * Color utilities
   * ------------------------------------------------------------------ */

  function clamp(value, min, max) {
    return value < min ? min : value > max ? max : value;
  }

  function round(value) {
    return Math.round(value);
  }

  function isColorParsingContext(ctxRef) {
    return ctxRef && typeof ctxRef === "object";
  }

  function parseRgbString(value) {
    // rgb(r, g, b) | rgba(r, g, b, a) | rgb(r g b / a)
    var match = value.match(
      /^rgba?\(\s*([0-9.]+%?)[,\s]+([0-9.]+%?)[,\s]+([0-9.]+%?)(?:[\s,/]+([0-9.]+%?))?\s*\)$/
    );
    if (!match) return null;
    function channel(part) {
      if (part.indexOf("%") !== -1) return clamp((parseFloat(part) / 100) * 255, 0, 255);
      return clamp(parseFloat(part), 0, 255);
    }
    function alphaPart(part) {
      if (part === undefined || part === null || part === "") return 1;
      if (part.indexOf("%") !== -1) return clamp(parseFloat(part) / 100, 0, 1);
      return clamp(parseFloat(part), 0, 1);
    }
    var r = channel(match[1]);
    var g = channel(match[2]);
    var b = channel(match[3]);
    var a = alphaPart(match[4]);
    if (isNaN(r) || isNaN(g) || isNaN(b) || isNaN(a)) return null;
    return { r: round(r), g: round(g), b: round(b), a: a };
  }

  function parseHexString(value) {
    var match = value.match(/^#([0-9a-f]{3,8})$/i);
    if (!match) return null;
    var hex = match[1];
    if (hex.length === 3 || hex.length === 4) {
      return {
        r: parseInt(hex[0] + hex[0], 16),
        g: parseInt(hex[1] + hex[1], 16),
        b: parseInt(hex[2] + hex[2], 16),
        a: hex.length === 4 ? parseInt(hex[3] + hex[3], 16) / 255 : 1,
      };
    }
    if (hex.length === 6 || hex.length === 8) {
      return {
        r: parseInt(hex.slice(0, 2), 16),
        g: parseInt(hex.slice(2, 4), 16),
        b: parseInt(hex.slice(4, 6), 16),
        a: hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1,
      };
    }
    return null;
  }

  function parseWithCanvas(value, ctxRef) {
    if (!isColorParsingContext(ctxRef)) return null;
    var ctx = ctxRef.ctx;
    if (ctx === undefined) {
      try {
        var canvas = ctxRef.doc.createElement("canvas");
        canvas.width = 1;
        canvas.height = 1;
        ctx = canvas.getContext("2d", { willReadFrequently: true });
      } catch (error) {
        ctx = null;
      }
      ctxRef.ctx = ctx;
    }
    if (!ctx) return null;
    try {
      var sentinel = "#010203";
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = sentinel;
      ctx.fillStyle = value;
      var normalizedFill = String(ctx.fillStyle).toLowerCase();
      if (
        normalizedFill === sentinel &&
        value.toLowerCase() !== sentinel &&
        value.replace(/\s+/g, "").toLowerCase() !== "rgb(1,2,3)"
      ) {
        // Invalid color: canvas kept the sentinel value.
        return null;
      }
      ctx.fillRect(0, 0, 1, 1);
      var data = ctx.getImageData(0, 0, 1, 1).data;
      return { r: data[0], g: data[1], b: data[2], a: round((data[3] / 255) * 1000) / 1000 };
    } catch (error) {
      return null;
    }
  }

  function parseColor(input, cache, ctxRef) {
    if (input === null || input === undefined) return null;
    var key = String(input).trim().toLowerCase();
    if (!key) return null;
    if (
      key === "transparent" ||
      key === "none" ||
      key === "inherit" ||
      key === "initial" ||
      key === "unset" ||
      key === "revert" ||
      key === "currentcolor"
    ) {
      return null;
    }
    if (cache && cache.has(key)) return cache.get(key);

    var parsed = parseRgbString(key) || parseHexString(key);
    if (!parsed) parsed = parseWithCanvas(key, ctxRef);
    if (parsed) {
      parsed.r = round(clamp(parsed.r, 0, 255));
      parsed.g = round(clamp(parsed.g, 0, 255));
      parsed.b = round(clamp(parsed.b, 0, 255));
      parsed.a = clamp(parsed.a, 0, 1);
    }
    if (cache) cache.set(key, parsed);
    return parsed;
  }

  function toHexChannel(value) {
    var hex = clamp(round(value), 0, 255).toString(16);
    return hex.length === 1 ? "0" + hex : hex;
  }

  function rgbToHex(color) {
    return "#" + toHexChannel(color.r) + toHexChannel(color.g) + toHexChannel(color.b);
  }

  function blendColors(top, bottom, alpha) {
    var a = clamp(alpha === undefined ? top.a : alpha, 0, 1);
    return {
      r: round(top.r * a + bottom.r * (1 - a)),
      g: round(top.g * a + bottom.g * (1 - a)),
      b: round(top.b * a + bottom.b * (1 - a)),
      a: 1,
    };
  }

  function mixColors(first, second, amount) {
    var t = clamp(amount, 0, 1);
    return {
      r: round(first.r * (1 - t) + second.r * t),
      g: round(first.g * (1 - t) + second.g * t),
      b: round(first.b * (1 - t) + second.b * t),
      a: 1,
    };
  }

  function rgbToHsl(color) {
    var r = color.r / 255;
    var g = color.g / 255;
    var b = color.b / 255;
    var max = Math.max(r, g, b);
    var min = Math.min(r, g, b);
    var h = 0;
    var s = 0;
    var l = (max + min) / 2;
    if (max !== min) {
      var d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h = h / 6;
    }
    return { h: h * 360, s: s, l: l };
  }

  function relativeLuminance(color) {
    function linear(channel) {
      var c = channel / 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    }
    return 0.2126 * linear(color.r) + 0.7152 * linear(color.g) + 0.0722 * linear(color.b);
  }

  function contrastRatio(first, second) {
    var l1 = relativeLuminance(first);
    var l2 = relativeLuminance(second);
    var lighter = Math.max(l1, l2);
    var darker = Math.min(l1, l2);
    return (lighter + 0.05) / (darker + 0.05);
  }

  function hexToColor(hex) {
    var parsed = parseHexString(hex);
    return parsed || { r: 0, g: 0, b: 0, a: 1 };
  }

  /* ------------------------------------------------------------------ *
   * Visible viewport background sampling
   * ------------------------------------------------------------------ */

  /**
   * Sampled rendered backgrounds from the first-screen viewport.
   *
   * `elementsFromPoint()` accounts for paint order, so occluded wrapper
   * backgrounds (e.g. a white html/body behind a full-page dark frame) are
   * not mistaken for the visible canvas. Samples skip the top ~15% and bottom
   * ~15% of the viewport so full-width notice bars do not dominate the result.
   */
  function sampleVisibleBackgrounds(doc, win, width, height, parse) {
    var colorCounts = new Map();
    var visibleElements = new WeakSet();
    var hitElements = new WeakSet();
    var total = 0;
    if (!doc.elementsFromPoint || width < 1 || height < 1) {
      return { colorCounts: colorCounts, visibleElements: visibleElements, hitElements: hitElements, total: total };
    }
    var cols = 7;
    var rows = 5;
    for (var r = 0; r < rows; r++) {
      var y = Math.round((height * (r + 1)) / (rows + 1));
      for (var c = 0; c < cols; c++) {
        var x = Math.round((width * (c + 1)) / (cols + 1));
        var stack = null;
        try {
          stack = doc.elementsFromPoint(x, y);
        } catch (error) {
          stack = null;
        }
        if (!stack || !stack.length) continue;

        // Record every element under the point (including those hidden below opaque layers)
        for (var hIndex = 0; hIndex < stack.length; hIndex++) {
          hitElements.add(stack[hIndex]);
        }

        var layers = [];
        var baseIndex = -1;
        for (var i = 0; i < stack.length; i++) {
          var el = stack[i];
          var style = null;
          try {
            style = win.getComputedStyle(el);
          } catch (error) {
            style = null;
          }
          if (!style) continue;
          if (style.display === "none" || style.visibility === "hidden" || parseFloat(style.opacity) === 0) {
            continue;
          }
          var color = parse(style.backgroundColor);
          if (!color || color.a <= 0.01) continue;
          layers.push({ el: el, color: color });
          if (color.a >= 0.99) {
            baseIndex = layers.length - 1;
            break;
          }
        }
        if (!layers.length) continue;
        for (var k = 0; k < layers.length; k++) {
          visibleElements.add(layers[k].el);
        }

        var composite;
        if (baseIndex >= 0) {
          composite = layers[baseIndex].color;
          // Layers above the opaque base: paint from just-above-base up to the topmost.
          for (var j = baseIndex - 1; j >= 0; j--) {
            composite = blendColors(layers[j].color, composite, layers[j].color.a);
          }
        } else {
          // No opaque layer at this point: composite all layers over white.
          composite = { r: 255, g: 255, b: 255, a: 1 };
          for (var li = layers.length - 1; li >= 0; li--) {
            composite = blendColors(layers[li].color, composite, layers[li].color.a);
          }
        }
        var hex = rgbToHex(composite);
        colorCounts.set(hex, (colorCounts.get(hex) || 0) + 1);
        total++;
      }
    }
    return { colorCounts: colorCounts, visibleElements: visibleElements, hitElements: hitElements, total: total };
  }

  /* ------------------------------------------------------------------ *
   * DOM helpers
   * ------------------------------------------------------------------ */

  function normalizeValue(value) {
    return String(value || "").replace(/\s+/g, " ").trim();
  }

  function getDirectText(element) {
    var text = "";
    var children = element.childNodes;
    for (var i = 0; i < children.length; i++) {
      var node = children[i];
      if (node.nodeType === 3) {
        var trimmed = node.nodeValue.replace(/\s+/g, " ").trim();
        if (trimmed) text += (text ? " " : "") + trimmed;
      }
    }
    return text;
  }

  function elementTextPreview(element, limit) {
    if (!element) return "";
    var text = normalizeValue(element.innerText || element.textContent || "");
    return text.slice(0, limit || MAX_TEXT_PREVIEW);
  }

  function isRendered(win, element) {
    if (!element || !element.getBoundingClientRect) return false;
    var style;
    try {
      style = win.getComputedStyle(element);
    } catch (error) {
      return false;
    }
    if (!style) return false;
    if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") {
      return false;
    }
    if (parseFloat(style.opacity) === 0) return false;
    var rect = element.getBoundingClientRect();
    return rect.width >= 1 && rect.height >= 1;
  }

  function firstRendered(win, doc, selector) {
    var nodes;
    try {
      nodes = doc.querySelectorAll(selector);
    } catch (error) {
      return null;
    }
    for (var i = 0; i < nodes.length; i++) {
      if (isRendered(win, nodes[i])) return nodes[i];
    }
    return null;
  }

  function styleSnapshot(style) {
    return {
      fontFamily: style.fontFamily || "",
      fontSize: style.fontSize || "",
      fontWeight: style.fontWeight || "",
      lineHeight: style.lineHeight || "",
      letterSpacing: style.letterSpacing || "",
    };
  }

  function deriveScaleSnapshot(base, overrides) {
    var snapshot = {
      fontFamily: base.fontFamily,
      fontSize: base.fontSize,
      fontWeight: base.fontWeight,
      lineHeight: base.lineHeight,
      letterSpacing: base.letterSpacing,
    };
    Object.keys(overrides || {}).forEach(function (key) {
      snapshot[key] = overrides[key];
    });
    return snapshot;
  }

  function scaledFontSize(fontSize, factor) {
    var parsed = parseFloat(fontSize);
    if (isNaN(parsed) || parsed <= 0) parsed = 16;
    return round(parsed * factor) + "px";
  }

  function splitCssList(value) {
    var parts = [];
    var current = "";
    var depth = 0;
    var text = String(value || "");
    for (var i = 0; i < text.length; i++) {
      var ch = text.charAt(i);
      if (ch === "(") {
        depth++;
      } else if (ch === ")" && depth > 0) {
        depth--;
      }
      if (ch === "," && depth === 0) {
        parts.push(current);
        current = "";
        continue;
      }
      current += ch;
    }
    parts.push(current);
    return parts;
  }

  function parseTimeToMs(value) {
    var match = String(value || "").trim().toLowerCase().match(/^(-?\d*\.?\d+)(ms|s)$/);
    if (!match) return null;
    var amount = parseFloat(match[1]);
    if (isNaN(amount)) return null;
    return match[2] === "s" ? amount * 1000 : amount;
  }

  function parseLengthNumber(value) {
    if (!value) return null;
    var match = String(value).match(/^(-?\d+(?:\.\d+)?)px$/);
    return match ? parseFloat(match[1]) : null;
  }

  /* ------------------------------------------------------------------ *
   * CSS custom properties
   * ------------------------------------------------------------------ */

  function collectCssVariables(doc, cache, ctxRef) {
    var rootVars = new Map();
    var otherVars = new Map();
    var processedRules = 0;
    var MAX_RULES = 20000;

    function storeRule(rule, isRoot) {
      var style;
      try {
        style = rule.style;
      } catch (error) {
        return;
      }
      if (!style || !style.length) return;
      for (var i = 0; i < style.length; i++) {
        var name;
        try {
          name = style[i];
        } catch (error) {
          continue;
        }
        if (!name || name.indexOf("--") !== 0) continue;
        var raw;
        try {
          raw = style.getPropertyValue(name);
        } catch (error) {
          continue;
        }
        raw = String(raw || "").trim();
        if (!raw) continue;
        var lower = raw.toLowerCase();
        if (
          lower.indexOf("var(") !== -1 ||
          lower.indexOf("calc(") !== -1 ||
          lower.indexOf("color-mix(") !== -1 ||
          lower.indexOf("gradient(") !== -1
        ) {
          continue;
        }
        var color = parseColor(raw, cache, ctxRef);
        if (!color || color.a <= 0.02) continue;
        var hex = rgbToHex(color);
        var target = isRoot ? rootVars : otherVars;
        if (!target.has(name)) target.set(name, hex);
      }
    }

    function walkRules(rules, depth, inRoot) {
      if (!rules || depth > 6) return;
      var length;
      try {
        length = rules.length;
      } catch (error) {
        return;
      }
      for (var i = 0; i < length; i++) {
        if (processedRules >= MAX_RULES) return;
        processedRules++;
        var rule;
        try {
          rule = rules[i];
        } catch (error) {
          continue;
        }
        if (!rule) continue;
        var selector = "";
        try {
          selector = rule.selectorText || "";
        } catch (error) {
          selector = "";
        }
        var isRootSelector =
          selector.indexOf(":root") !== -1 ||
          /(^|,)\s*(html|:host|body)(\s|,|$|\.|#|\[|:)/.test(selector);
        if (selector) {
          storeRule(rule, inRoot || isRootSelector || selector.indexOf(":root") !== -1);
        }
        var nested;
        try {
          nested = rule.cssRules;
        } catch (error) {
          nested = null;
        }
        if (nested && nested.length) {
          walkRules(nested, depth + 1, inRoot || isRootSelector);
        }
      }
    }

    var sheets;
    try {
      sheets = doc.styleSheets || [];
    } catch (error) {
      sheets = [];
    }
    for (var s = 0; s < sheets.length; s++) {
      var sheet = sheets[s];
      var sheetRules;
      try {
        sheetRules = sheet.cssRules;
      } catch (error) {
        // Cross-origin stylesheet: SecurityError, ignore.
        continue;
      }
      if (sheetRules) walkRules(sheetRules, 0, false);
    }

    var merged = {};
    rootVars.forEach(function (value, key) {
      merged[key] = value;
    });
    otherVars.forEach(function (value, key) {
      if (!Object.prototype.hasOwnProperty.call(merged, key)) merged[key] = value;
    });
    var keys = Object.keys(merged).sort();
    if (keys.length > 200) keys = keys.slice(0, 200);
    var result = {};
    keys.forEach(function (key) {
      result[key] = merged[key];
    });
    return result;
  }

  /* ------------------------------------------------------------------ *
   * Fonts
   * ------------------------------------------------------------------ */

  function collectLoadedFonts(doc) {
    var fonts = [];
    var seen = {};
    try {
      var fontSet = doc.fonts;
      if (fontSet && typeof fontSet.forEach === "function") {
        fontSet.forEach(function (face) {
          if (fonts.length >= 25) return;
          var status = face.status || "unknown";
          if (status !== "loaded") return;
          var family = String(face.family || "").replace(/^["']|["']$/g, "");
          var weight = String(face.weight || "400");
          var key = family + "|" + weight;
          if (!family || seen[key]) return;
          seen[key] = true;
          fonts.push({ family: family, weight: weight, status: status });
        });
      }
    } catch (error) {
      // document.fonts unavailable or restricted; keep empty list.
    }
    return fonts;
  }

  /* ------------------------------------------------------------------ *
   * Landmarks
   * ------------------------------------------------------------------ */

  var MAX_LANDMARK_SECTIONS = 8;
  var MIN_SECTION_HEIGHT = 80;

  function findHeadingText(element) {
    var headingEl = null;
    try {
      headingEl = element.querySelector("h1, h2, h3, h4, h5, h6, [role='heading']");
    } catch (error) {
      headingEl = null;
    }
    return headingEl ? elementTextPreview(headingEl, 80) : "";
  }

  function landmarkLayoutFields(win, element, index, tag, fallbackHeading) {
    var rect = element.getBoundingClientRect();
    var style = null;
    try {
      style = win.getComputedStyle(element);
    } catch (error) {
      style = null;
    }
    style = style || {};
    var display = normalizeValue(style.display || "");
    var gridColumns = 0;
    if (display.indexOf("grid") !== -1) {
      var template = normalizeValue(style.gridTemplateColumns || "");
      if (template && template !== "none") {
        gridColumns = template.split(/\s+/).filter(function (part) {
          return part && part !== "none";
        }).length;
      }
    }
    var flexDirection = display.indexOf("flex") !== -1 ? normalizeValue(style.flexDirection || "") : "";
    var gap = normalizeValue(style.gap || style.gridGap || style.columnGap || "");
    if (gap === "normal") gap = "";
    var maxWidth = normalizeValue(style.maxWidth || "");
    if (maxWidth === "none") maxWidth = "";
    var paddingTop = parseLengthNumber(normalizeValue(style.paddingTop || ""));
    var paddingBottom = parseLengthNumber(normalizeValue(style.paddingBottom || ""));
    var scrollY = 0;
    try {
      scrollY = Number(win.scrollY || win.pageYOffset || 0) || 0;
    } catch (error) {
      scrollY = 0;
    }
    var textPreview = elementTextPreview(element, MAX_TEXT_PREVIEW);
    var heading = findHeadingText(element);
    if (!heading && fallbackHeading) heading = textPreview;
    return {
      index: index,
      tag: tag,
      id: element.id ? String(element.id) : "",
      heading: heading,
      y: round(rect.top + scrollY),
      height: round(rect.height),
      display: display,
      gridColumns: gridColumns,
      flexDirection: flexDirection,
      gap: gap,
      maxWidth: maxWidth,
      paddingTop: paddingTop === null ? 0 : round(paddingTop),
      paddingBottom: paddingBottom === null ? 0 : round(paddingBottom),
      textPreview: textPreview,
    };
  }

  function findLandmarkSections(win, doc, mainElement) {
    var sections = [];
    var candidates = [];
    if (mainElement) {
      try {
        candidates = Array.prototype.slice.call(mainElement.querySelectorAll("section"));
      } catch (error) {
        candidates = [];
      }
      if (!candidates.length) {
        candidates = Array.prototype.slice.call(mainElement.children || []);
      }
    } else {
      try {
        candidates = Array.prototype.slice.call(doc.querySelectorAll("body section"));
      } catch (error) {
        candidates = [];
      }
      if (!candidates.length) {
        var body = doc.body;
        if (body) {
          candidates = Array.prototype.slice.call(body.children || []).filter(function (child) {
            var tag = child.tagName;
            return tag !== "HEADER" && tag !== "FOOTER" && tag !== "SCRIPT" && tag !== "STYLE";
          });
        }
      }
    }
    for (var i = 0; i < candidates.length; i++) {
      var el = candidates[i];
      if (sections.length >= MAX_LANDMARK_SECTIONS) break;
      if (!isRendered(win, el)) continue;
      var rect = el.getBoundingClientRect();
      if (rect.height < MIN_SECTION_HEIGHT) continue;
      var tag = el.tagName ? String(el.tagName).toLowerCase() : "section";
      sections.push(landmarkLayoutFields(win, el, sections.length, tag, true));
    }
    return sections;
  }

  function collectLandmarks(win, doc) {
    var landmarks = [];
    var header = firstRendered(win, doc, "header, [role='banner']");
    if (header) {
      landmarks.push(landmarkLayoutFields(win, header, landmarks.length, "header", true));
    }
    var main = firstRendered(win, doc, "main, [role='main']");
    if (main || doc.body) {
      var mainLandmark = main
        ? landmarkLayoutFields(win, main, landmarks.length, "main", false)
        : {
            index: landmarks.length,
            tag: "main",
            id: "",
            heading: "",
            y: 0,
            height: 0,
            display: "",
            gridColumns: 0,
            flexDirection: "",
            gap: "",
            maxWidth: "",
            paddingTop: 0,
            paddingBottom: 0,
            textPreview: "",
          };
      mainLandmark.tag = "main";
      mainLandmark.sections = findLandmarkSections(win, doc, main);
      landmarks.push(mainLandmark);
    }
    var footer = firstRendered(win, doc, "footer, [role='contentinfo']");
    if (footer) {
      landmarks.push(landmarkLayoutFields(win, footer, landmarks.length, "footer", true));
    }
    return landmarks;
  }

  /* ------------------------------------------------------------------ *
   * SVG summary (bounded: never stores large illustrations)
   * ------------------------------------------------------------------ */

  var SVG_MAX_INSPECT = 30;
  var SVG_MAX_SNIPPET = 2048;
  var SVG_MAX_SMALL_DIMENSION = 200;
  var SVG_MAX_SMALL_COUNT = 5;
  var SVG_MAX_SHAPES_PER_SVG = 60;

  function svgAttr(element, name) {
    if (!element || typeof element.getAttribute !== "function") return null;
    try {
      var value = element.getAttribute(name);
      return value === undefined ? null : value;
    } catch (error) {
      return null;
    }
  }

  function isPaintedValue(value) {
    if (value === null || value === undefined) return false;
    var text = String(value).trim().toLowerCase();
    if (!text) return false;
    if (
      text === "none" ||
      text === "transparent" ||
      text === "inherit" ||
      text === "initial" ||
      text === "unset" ||
      text === "context-fill" ||
      text === "context-stroke"
    ) {
      return false;
    }
    if (/^rgba?\([^)]*,\s*0(?:\.0+)?\s*\)$/.test(text)) return false;
    if (/^hsla?\([^)]*,\s*0(?:\.0+)?\s*\)$/.test(text)) return false;
    return true;
  }

  function normalizeStrokeWidth(value) {
    if (value === null || value === undefined) return "";
    var text = String(value).trim().toLowerCase();
    if (!text || text === "none" || text === "normal") return "";
    var number = parseFloat(text);
    if (!isFinite(number) || number <= 0) return "";
    return Number.isInteger(number) ? number + "px" : String(parseFloat(number.toFixed(2))) + "px";
  }

  function inspectSvgElement(win, svg) {
    var shapes = [];
    try {
      shapes = Array.prototype.slice.call(
        svg.querySelectorAll("path, line, polyline, polygon, circle, rect, ellipse")
      );
    } catch (error) {
      shapes = [];
    }
    if (!shapes.length) shapes = [svg];
    if (shapes.length > SVG_MAX_SHAPES_PER_SVG) shapes = shapes.slice(0, SVG_MAX_SHAPES_PER_SVG);

    var rootFill = svgAttr(svg, "fill");
    var rootStroke = svgAttr(svg, "stroke");
    var rootStrokeWidth = svgAttr(svg, "stroke-width");
    var anyStroke = false;
    var anyFill = false;
    var strokeWidthCounts = new Map();

    for (var i = 0; i < shapes.length; i++) {
      var shape = shapes[i];
      var fillAttr = svgAttr(shape, "fill");
      var strokeAttr = svgAttr(shape, "stroke");
      var fill = fillAttr !== null ? fillAttr : rootFill;
      var stroke = strokeAttr !== null ? strokeAttr : rootStroke;
      var shapeStyle = null;
      try {
        shapeStyle = win.getComputedStyle(shape);
      } catch (error) {
        shapeStyle = null;
      }
      if (fill === null && shapeStyle) fill = shapeStyle.fill;
      if (stroke === null && shapeStyle) stroke = shapeStyle.stroke;
      var hasStroke = isPaintedValue(stroke);
      var hasFill = isPaintedValue(fill);
      if (hasStroke) {
        anyStroke = true;
        var widthAttr = svgAttr(shape, "stroke-width");
        if (widthAttr === null) widthAttr = rootStrokeWidth;
        var widthValue = widthAttr;
        if (widthValue === null && shapeStyle) widthValue = shapeStyle.strokeWidth;
        var normalizedWidth = normalizeStrokeWidth(widthValue);
        if (normalizedWidth) {
          strokeWidthCounts.set(normalizedWidth, (strokeWidthCounts.get(normalizedWidth) || 0) + 1);
        }
      }
      if (hasFill) anyFill = true;
    }

    if (rootStrokeWidth !== null && isPaintedValue(rootStroke)) {
      var rootNormalizedWidth = normalizeStrokeWidth(rootStrokeWidth);
      if (rootNormalizedWidth) {
        strokeWidthCounts.set(rootNormalizedWidth, (strokeWidthCounts.get(rootNormalizedWidth) || 0) + 1);
      }
    }

    var style = "unknown";
    if (anyStroke && anyFill) style = "mixed";
    else if (anyStroke) style = "stroke";
    else if (anyFill) style = "filled";

    var topStrokeWidth = "";
    var bestWidthCount = 0;
    strokeWidthCounts.forEach(function (count, key) {
      if (count > bestWidthCount) {
        bestWidthCount = count;
        topStrokeWidth = key;
      }
    });

    return { style: style, strokeWidth: topStrokeWidth };
  }

  function topCountKeys(counts, limit) {
    return Array.from(counts.entries())
      .sort(function (a, b) {
        return b[1] - a[1] || String(a[0]).localeCompare(String(b[0]));
      })
      .slice(0, limit)
      .map(function (entry) {
        return entry[0];
      });
  }

  function collectSvgSummary(win, doc) {
    var summary = {
      count: 0,
      style: "none",
      sizes: [],
      strokeWidth: "",
      strokeWidths: [],
      smallSvgs: [],
      smallSvgCount: 0,
    };
    var svgs;
    try {
      svgs = doc.querySelectorAll("svg");
    } catch (error) {
      svgs = [];
    }
    if (!svgs || !svgs.length) return summary;

    var styleCounts = { stroke: 0, filled: 0, mixed: 0 };
    var sizeCounts = new Map();
    var strokeWidthCounts = new Map();
    var smallSvgs = [];
    var seenSnippets = {};
    var inspected = 0;

    for (var i = 0; i < svgs.length && inspected < SVG_MAX_INSPECT; i++) {
      var svg = svgs[i];
      if (!svg || typeof svg.getBoundingClientRect !== "function") continue;
      var rect = svg.getBoundingClientRect();
      if (!(rect.width > 0 && rect.height > 0)) continue;
      var svgStyle = null;
      try {
        svgStyle = win.getComputedStyle(svg);
      } catch (error) {
        svgStyle = null;
      }
      if (svgStyle) {
        if (
          svgStyle.display === "none" ||
          svgStyle.visibility === "hidden" ||
          svgStyle.visibility === "collapse" ||
          parseFloat(svgStyle.opacity) === 0
        ) {
          continue;
        }
      }
      inspected++;

      var info = inspectSvgElement(win, svg);
      if (info.style === "stroke" || info.style === "filled" || info.style === "mixed") {
        styleCounts[info.style] += 1;
      }
      var width = round(rect.width);
      var height = round(rect.height);
      var sizeKey = width + "px";
      sizeCounts.set(sizeKey, (sizeCounts.get(sizeKey) || 0) + 1);
      if (info.strokeWidth) {
        strokeWidthCounts.set(info.strokeWidth, (strokeWidthCounts.get(info.strokeWidth) || 0) + 1);
      }

      if (
        smallSvgs.length < SVG_MAX_SMALL_COUNT &&
        width <= SVG_MAX_SMALL_DIMENSION &&
        height <= SVG_MAX_SMALL_DIMENSION
      ) {
        var outer = "";
        try {
          outer = String(svg.outerHTML || "");
        } catch (error) {
          outer = "";
        }
        if (outer && outer.length <= SVG_MAX_SNIPPET && !seenSnippets[outer]) {
          seenSnippets[outer] = true;
          var pathCount = 0;
          try {
            pathCount = svg.querySelectorAll("path").length;
          } catch (error) {
            pathCount = 0;
          }
          smallSvgs.push({
            viewBox: normalizeValue(svgAttr(svg, "viewBox") || ""),
            width: width,
            height: height,
            pathCount: pathCount,
            snippet: outer,
          });
        }
      }
    }

    var dominantStyle = "none";
    var bestStyleCount = 0;
    var styleOrder = ["stroke", "filled", "mixed"];
    for (var s = 0; s < styleOrder.length; s++) {
      var key = styleOrder[s];
      if (styleCounts[key] > bestStyleCount) {
        bestStyleCount = styleCounts[key];
        dominantStyle = key;
      }
    }
    var topStrokeWidths = topCountKeys(strokeWidthCounts, 5);
    summary.count = inspected;
    summary.style = dominantStyle;
    summary.sizes = topCountKeys(sizeCounts, 5);
    summary.strokeWidth = topStrokeWidths[0] || "";
    summary.strokeWidths = topStrokeWidths;
    summary.smallSvgs = smallSvgs;
    summary.smallSvgCount = smallSvgs.length;
    return summary;
  }

  /* ------------------------------------------------------------------ *
   * Read-only interactions
   *
   * Never clicks, focuses, scrolls or navigates: only inspects the DOM and
   * same-origin stylesheet rules that are already present in the document.
   * ------------------------------------------------------------------ */

  var MAX_INTERACTION_RULES = 8;
  var MAX_INTERACTION_PROPERTIES = 8;
  var MAX_INTERACTION_SELECTOR_LENGTH = 120;
  var MAX_INTERACTION_RULE_DEPTH = 4;

  function countSelectorMatches(doc, selector) {
    try {
      var nodes = doc.querySelectorAll(selector);
      return nodes && typeof nodes.length === "number" ? nodes.length : 0;
    } catch (error) {
      return 0;
    }
  }

  function detectStickyHeader(win, doc) {
    var nodes;
    try {
      nodes = doc.querySelectorAll("header, nav, [role='banner'], [role='navigation']");
    } catch (error) {
      nodes = [];
    }
    var stickyHeight = null;
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (!isRendered(win, el)) continue;
      var style;
      try {
        style = win.getComputedStyle(el);
      } catch (error) {
        style = null;
      }
      if (!style) continue;
      if (style.position !== "sticky" && style.position !== "fixed") continue;
      var rect = el.getBoundingClientRect();
      if (!rect || !(rect.height >= 1)) continue;
      stickyHeight = round(rect.height);
      break;
    }
    return { stickyHeader: stickyHeight !== null, stickyHeight: stickyHeight };
  }

  function stylePropertyNames(style) {
    var names = [];
    if (!style) return names;
    var length = 0;
    try {
      length = typeof style.length === "number" ? style.length : 0;
    } catch (error) {
      length = 0;
    }
    if (length > 0) {
      for (var i = 0; i < length && names.length < MAX_INTERACTION_PROPERTIES; i++) {
        var name = "";
        try {
          name = style[i];
        } catch (error) {
          name = "";
        }
        name = normalizeValue(name);
        if (name && names.indexOf(name) === -1) names.push(name);
      }
      return names;
    }
    // Fallback for plain-object style shims in tests.
    var keys = Object.keys(style);
    for (var k = 0; k < keys.length && names.length < MAX_INTERACTION_PROPERTIES; k++) {
      var key = keys[k];
      if (key === "length" || typeof style[key] !== "string") continue;
      if (names.indexOf(key) === -1) names.push(key);
    }
    return names;
  }

  function collectInteractionRules(doc) {
    var rules = [];
    var byKey = {};

    function addRule(rule) {
      if (rules.length >= MAX_INTERACTION_RULES) return;
      var selectorText = "";
      try {
        selectorText = String(rule.selectorText || "");
      } catch (error) {
        selectorText = "";
      }
      if (!selectorText) return;
      var pseudo = null;
      if (selectorText.indexOf(":focus-visible") !== -1) pseudo = ":focus-visible";
      else if (selectorText.indexOf(":hover") !== -1) pseudo = ":hover";
      if (!pseudo) return;
      var selector = normalizeValue(selectorText).slice(0, MAX_INTERACTION_SELECTOR_LENGTH);
      if (!selector) return;
      var style;
      try {
        style = rule.style;
      } catch (error) {
        style = null;
      }
      var properties = stylePropertyNames(style);
      if (!properties.length) return;

      var key = pseudo + "|" + selector;
      var existing = byKey[key];
      if (existing) {
        for (var p = 0; p < properties.length; p++) {
          if (
            existing.properties.length < MAX_INTERACTION_PROPERTIES &&
            existing.properties.indexOf(properties[p]) === -1
          ) {
            existing.properties.push(properties[p]);
          }
        }
        return;
      }
      var summary = { selector: selector, pseudo: pseudo, properties: properties };
      byKey[key] = summary;
      rules.push(summary);
    }

    function walkRules(ruleList, depth) {
      if (!ruleList || depth > MAX_INTERACTION_RULE_DEPTH) return;
      var length = 0;
      try {
        length = ruleList.length;
      } catch (error) {
        return;
      }
      for (var i = 0; i < length && rules.length < MAX_INTERACTION_RULES; i++) {
        var rule;
        try {
          rule = ruleList[i];
        } catch (error) {
          continue;
        }
        if (!rule) continue;
        var selectorText = "";
        try {
          selectorText = rule.selectorText || "";
        } catch (error) {
          selectorText = "";
        }
        if (selectorText) addRule(rule);
        var nested = null;
        try {
          nested = rule.cssRules;
        } catch (error) {
          nested = null;
        }
        if (nested && nested.length) walkRules(nested, depth + 1);
      }
    }

    var sheets;
    try {
      sheets = doc.styleSheets || [];
    } catch (error) {
      sheets = [];
    }
    for (var s = 0; s < sheets.length && rules.length < MAX_INTERACTION_RULES; s++) {
      var sheet = sheets[s];
      var sheetRules;
      try {
        sheetRules = sheet.cssRules;
      } catch (error) {
        // Cross-origin stylesheet: SecurityError, skip safely.
        continue;
      }
      if (sheetRules) walkRules(sheetRules, 0);
    }
    return rules;
  }

  function collectInteractions(win, doc) {
    var header = detectStickyHeader(win, doc);
    return {
      stickyHeader: header.stickyHeader,
      stickyHeight: header.stickyHeight,
      tabsCount: countSelectorMatches(doc, '[role="tablist"]'),
      accordionCount: countSelectorMatches(doc, "details, [aria-expanded]"),
      modalTriggerCount: countSelectorMatches(doc, '[aria-haspopup="dialog"], [data-state]'),
      rules: collectInteractionRules(doc),
    };
  }

  /* ------------------------------------------------------------------ *
   * Main extractor
   * ------------------------------------------------------------------ */

  function extractDesignTokens(options) {
    options = options || {};
    var doc = options.document || global.document;
    if (!doc || !doc.documentElement) {
      throw new Error("extractDesignTokens() must run inside a browser document.");
    }
    var win = doc.defaultView || global;
    var maxElements = typeof options.maxElements === "number" && options.maxElements > 0
      ? Math.min(options.maxElements, DEFAULT_MAX_ELEMENTS)
      : DEFAULT_MAX_ELEMENTS;

    var colorCache = new Map();
    var ctxRef = { doc: doc, ctx: undefined };

    function parse(value) {
      return parseColor(value, colorCache, ctxRef);
    }

    var htmlStyle = null;
    try {
      htmlStyle = win.getComputedStyle(doc.documentElement);
    } catch (error) {
      htmlStyle = null;
    }
    var viewportWidth = round(win.innerWidth || doc.documentElement.clientWidth || 0);
    var viewportHeight = round(win.innerHeight || doc.documentElement.clientHeight || 0);
    var layoutWidth = doc.documentElement.clientWidth || viewportWidth;
    var layoutHeight = Math.max(
      doc.documentElement.scrollHeight || 0,
      doc.body ? doc.body.scrollHeight || 0 : 0,
      viewportHeight
    );

    var rootBg = { r: 255, g: 255, b: 255, a: 1 };
    var htmlBgColor = htmlStyle ? parse(htmlStyle.backgroundColor) : null;
    if (htmlBgColor && htmlBgColor.a > 0.02) {
      rootBg = blendColors(htmlBgColor, rootBg, htmlBgColor.a);
    }

    var backgroundRecords = []; // { hex, area, element } — filtered against visible sampling later
    var backgroundMap = new Map(); // hex -> { hex, areaWeight, count }
    var textMap = new Map(); // hex -> { hex, count }
    var borderMap = new Map(); // hex -> count
    var accentScores = new Map(); // hex -> score
    var radiusCounts = new Map(); // radius -> count
    var shadowCounts = new Map(); // shadow -> count
    var motionDurationCounts = new Map(); // transition-duration -> count
    var motionEasingCounts = new Map(); // transition-timing-function -> count
    var maxWidthCounts = new Map(); // px -> count
    var containerWidthCounts = new Map(); // px -> count
    var sectionPaddingCounts = new Map(); // px -> count
    var mainPaddingCounts = new Map(); // px -> count
    var wideBlockPaddingArea = new Map(); // px -> area weight (fallback when sections have no padding)
    var bodySizeWeights = new Map(); // fontSize -> { weight, snapshot }

    function addBackground(color, area, element) {
      backgroundRecords.push({ hex: rgbToHex(color), area: area, element: element || null });
    }

    function addText(color) {
      var hex = rgbToHex(color);
      var entry = textMap.get(hex);
      if (!entry) {
        entry = { hex: hex, count: 0 };
        textMap.set(hex, entry);
      }
      entry.count += 1;
    }

    function addBorder(color) {
      var hex = rgbToHex(color);
      borderMap.set(hex, (borderMap.get(hex) || 0) + 1);
    }

    function addAccent(color, weight) {
      var hsl = rgbToHsl(color);
      if (hsl.s < 0.35) return;
      // Very dark or very light colors are usually neutral ink, not accents.
      if (hsl.l < 0.12 || hsl.l > 0.92) return;
      var hex = rgbToHex(color);
      var score = weight * (0.5 + hsl.s);
      accentScores.set(hex, (accentScores.get(hex) || 0) + score);
    }

    if (htmlBgColor && htmlBgColor.a >= 0.9) {
      addBackground(
        rootBg,
        Math.max(layoutWidth * layoutHeight, viewportWidth * viewportHeight),
        doc.documentElement
      );
    }

    // Effective background cache (composited down the tree).
    var effectiveBg = new WeakMap();
    var rootElement = doc.body || doc.documentElement;
    var visibleCount = 0;
    var inspected = 0;
    var largestTextStyle = null;
    var largestTextSize = 0;
    var bodyTextStyle = null;
    var bodyTextSize = 0;

    var walker;
    try {
      walker = doc.createTreeWalker(rootElement, 1 /* NodeFilter.SHOW_ELEMENT */, null);
    } catch (error) {
      walker = null;
    }

    if (walker) {
      var node = walker.currentNode;
      var parent = node ? node.parentElement : null;
      // Seed html / body effective backgrounds.
      if (node === doc.body && doc.documentElement) {
        effectiveBg.set(doc.documentElement, rootBg);
      }
      while (node) {
        if (inspected >= MAX_INSPECTED) break;
        inspected++;

        var tag = node.tagName;
        if (SKIP_TAGS[tag]) {
          node = walker.nextNode();
          continue;
        }

        var style;
        try {
          style = win.getComputedStyle(node);
        } catch (error) {
          style = null;
        }
        if (!style) {
          node = walker.nextNode();
          continue;
        }
        if (
          style.display === "none" ||
          style.visibility === "hidden" ||
          style.visibility === "collapse" ||
          parseFloat(style.opacity) === 0
        ) {
          node = walker.nextNode();
          continue;
        }

        var rect = node.getBoundingClientRect();
        if (rect.width < 1 || rect.height < 1) {
          node = walker.nextNode();
          continue;
        }

        if (visibleCount >= maxElements) break;
        visibleCount++;

        // --- Effective background ---
        var parentEl = node.parentElement;
        var parentBg = (parentEl && effectiveBg.get(parentEl)) || rootBg;
        var ownBg = parse(style.backgroundColor);
        var effective = parentBg;
        if (ownBg && ownBg.a > 0.02) {
          effective = blendColors(ownBg, parentBg, ownBg.a);
          if (ownBg.a >= 0.1) {
            addBackground(effective, round(rect.width * rect.height), node);
          }
        }
        effectiveBg.set(node, effective);

        // --- Direct text nodes: text color frequency ---
        var directText = getDirectText(node);
        if (directText) {
          var textColor = parse(style.color);
          if (textColor && textColor.a > 0.05) {
            addText(blendColors(textColor, effective, textColor.a));
          }
          var fontSize = parseFloat(style.fontSize) || 0;
          if (fontSize > 0) {
            var isBodyText =
              tag === "P" ||
              tag === "LI" ||
              tag === "TD" ||
              tag === "DD" ||
              tag === "BLOCKQUOTE" ||
              tag === "FIGCAPTION" ||
              tag === "SPAN" ||
              tag === "DIV";
            if (isBodyText) {
              var sizeKey = style.fontSize || fontSize + "px";
              var weightEntry = bodySizeWeights.get(sizeKey);
              if (!weightEntry) {
                weightEntry = { weight: 0, snapshot: styleSnapshot(style) };
                bodySizeWeights.set(sizeKey, weightEntry);
              }
              weightEntry.weight += directText.length;
              if (!bodyTextStyle || directText.length > bodyTextSize) {
                bodyTextSize = directText.length;
                bodyTextStyle = styleSnapshot(style);
              }
            }
            if (!largestTextStyle || fontSize > largestTextSize) {
              largestTextSize = fontSize;
              largestTextStyle = styleSnapshot(style);
            }
          }
        }

        // --- Interactive elements: accent extraction ---
        var isInteractive =
          tag === "BUTTON" ||
          tag === "A" ||
          (tag === "INPUT" && (style.cursor === "pointer" || /submit|button/i.test(node.type || ""))) ||
          (node.getAttribute && node.getAttribute("role") === "button");
        if (isInteractive) {
          var area = rect.width * rect.height;
          var weight = 1 + Math.min(area / 2000, 50);
          if (ownBg && ownBg.a > 0.5) {
            addAccent(effective, weight);
          }
          var interactiveText = parse(style.color);
          if (interactiveText && interactiveText.a > 0.5) {
            addAccent(blendColors(interactiveText, effective, interactiveText.a), weight * 0.75);
          }
        }

        // --- Borders ---
        var sides = ["Top", "Right", "Bottom", "Left"];
        for (var sideIndex = 0; sideIndex < sides.length; sideIndex++) {
          var side = sides[sideIndex];
          var borderStyle = style["border" + side + "Style"];
          var borderWidth = parseFloat(style["border" + side + "Width"]) || 0;
          if (borderStyle && borderStyle !== "none" && borderStyle !== "hidden" && borderWidth >= 1) {
            var borderColor = parse(style["border" + side + "Color"]);
            if (borderColor && borderColor.a > 0.02) {
              addBorder(blendColors(borderColor, effective, borderColor.a));
            }
            break;
          }
        }

        // --- Radii ---
        var corners = ["borderTopLeftRadius", "borderTopRightRadius", "borderBottomRightRadius", "borderBottomLeftRadius"];
        for (var cornerIndex = 0; cornerIndex < corners.length; cornerIndex++) {
          var radius = normalizeValue(style[corners[cornerIndex]]);
          if (!radius || radius === "0px" || radius === "0%") continue;
          var radiusPx = parseLengthNumber(radius);
          if (radiusPx !== null && radiusPx >= 9999) radius = "9999px";
          radiusCounts.set(radius, (radiusCounts.get(radius) || 0) + 1);
        }

        // --- Shadows ---
        var shadow = normalizeValue(style.boxShadow);
        if (shadow && shadow !== "none") {
          shadowCounts.set(shadow, (shadowCounts.get(shadow) || 0) + 1);
        }

        // --- Motion: non-zero transition durations + their timing functions ---
        var transitionDuration = normalizeValue(style.transitionDuration || "");
        if (transitionDuration) {
          var durationParts = splitCssList(transitionDuration);
          var easingRaw = normalizeValue(style.transitionTimingFunction || "");
          var easingParts = easingRaw ? splitCssList(easingRaw) : [];
          for (var md = 0; md < durationParts.length; md++) {
            var durationValue = normalizeValue(durationParts[md]).toLowerCase();
            if (!durationValue) continue;
            var durationMs = parseTimeToMs(durationValue);
            if (durationMs === null || durationMs <= 0) continue;
            motionDurationCounts.set(durationValue, (motionDurationCounts.get(durationValue) || 0) + 1);
            if (easingParts.length) {
              var easingValue = normalizeValue(easingParts[md % easingParts.length]).toLowerCase();
              if (easingValue && easingValue !== "initial") {
                motionEasingCounts.set(easingValue, (motionEasingCounts.get(easingValue) || 0) + 1);
              }
            }
          }
        }

        // --- Container / spacing heuristics ---
        var maxWidth = parseLengthNumber(style.maxWidth);
        if (maxWidth !== null && maxWidth >= 480) {
          maxWidthCounts.set(maxWidth + "px", (maxWidthCounts.get(maxWidth + "px") || 0) + 1);
        }
        if (
          style.position !== "fixed" &&
          rect.width >= Math.min(640, layoutWidth * 0.55) &&
          rect.width <= layoutWidth * 0.98 &&
          Math.abs((rect.left + rect.right) / 2 - layoutWidth / 2) <= layoutWidth * 0.06 &&
          rect.height >= 120
        ) {
          var widthKey = round(rect.width) + "px";
          containerWidthCounts.set(widthKey, (containerWidthCounts.get(widthKey) || 0) + 1);
        }

        var isSectionLike =
          tag === "SECTION" ||
          (parentEl && parentEl.tagName === "MAIN") ||
          (node.getAttribute && node.getAttribute("role") === "region");
        if (isSectionLike) {
          var paddingTop = parseLengthNumber(style.paddingTop);
          var paddingBottom = parseLengthNumber(style.paddingBottom);
          if (paddingTop !== null || paddingBottom !== null) {
            var topValue = paddingTop || 0;
            var bottomValue = paddingBottom || 0;
            if (topValue > 0 || bottomValue > 0) {
              var averagePadding = round((topValue + bottomValue) / 2);
              var padKey = averagePadding + "px";
              sectionPaddingCounts.set(padKey, (sectionPaddingCounts.get(padKey) || 0) + 1);
            }
          }
        }
        if (tag === "MAIN" || (node.getAttribute && node.getAttribute("role") === "main")) {
          var mainTop = parseLengthNumber(style.paddingTop);
          var mainBottom = parseLengthNumber(style.paddingBottom);
          if (mainTop !== null || mainBottom !== null) {
            var mainAvg = round(((mainTop || 0) + (mainBottom || 0)) / 2);
            if (mainAvg > 0) {
              var mainKey = mainAvg + "px";
              mainPaddingCounts.set(mainKey, (mainPaddingCounts.get(mainKey) || 0) + 1);
            }
          }
        }
        // Fallback for sites that apply vertical rhythm to inner wrappers instead of <section>.
        if (
          rect.width >= layoutWidth * 0.55 &&
          rect.height >= 120 &&
          rect.height <= 1500
        ) {
          var blockTop = parseLengthNumber(style.paddingTop);
          var blockBottom = parseLengthNumber(style.paddingBottom);
          var blockAvg = round(((blockTop || 0) + (blockBottom || 0)) / 2);
          if (blockAvg > 0 && blockAvg < 300) {
            var blockKey = blockAvg + "px";
            wideBlockPaddingArea.set(
              blockKey,
              (wideBlockPaddingArea.get(blockKey) || 0) + rect.width * rect.height
            );
          }
        }

        node = walker.nextNode();
        parent = node ? node.parentElement : null;
      }
    }

    /* ---------------- Pick colors ---------------- */

    // Sample actual rendered backgrounds across the first-screen viewport.
    var visibleSamples = sampleVisibleBackgrounds(doc, win, layoutWidth, viewportHeight, parse);
    var hasSampling = visibleSamples.total > 0;

    for (var recIndex = 0; recIndex < backgroundRecords.length; recIndex++) {
      var rec = backgroundRecords[recIndex];
      if (hasSampling && rec.element) {
        var wasHit = visibleSamples.hitElements.has(rec.element);
        var wasVisible = visibleSamples.visibleElements.has(rec.element);
        // Element backgrounds that fall under opaque layers at every sampled point
        // (e.g. a white html/body behind a full-page dark frame) are not visible canvas.
        if (wasHit && !wasVisible) continue;
      }
      var mapEntry = backgroundMap.get(rec.hex);
      if (!mapEntry) {
        mapEntry = { hex: rec.hex, areaWeight: 0, count: 0 };
        backgroundMap.set(rec.hex, mapEntry);
      }
      mapEntry.areaWeight += rec.area;
      mapEntry.count += 1;
    }
    if (!backgroundMap.size && hasSampling) {
      var sampleCellArea = Math.max(1, round((layoutWidth * viewportHeight) / visibleSamples.total));
      visibleSamples.colorCounts.forEach(function (count, hex) {
        backgroundMap.set(hex, { hex: hex, areaWeight: count * sampleCellArea, count: count });
      });
    }

    var rawTopBackgrounds = Array.from(backgroundMap.values())
      .sort(function (a, b) {
        return b.areaWeight - a.areaWeight || b.count - a.count;
      })
      .slice(0, 10)
      .map(function (entry) {
        return { hex: entry.hex, areaWeight: entry.areaWeight, count: entry.count };
      });

    var rawTopTexts = Array.from(textMap.values())
      .sort(function (a, b) {
        return b.count - a.count;
      })
      .slice(0, 10);

    var canvasHex = null;
    if (visibleSamples.colorCounts.size) {
      var topVisibleSample = Array.from(visibleSamples.colorCounts.entries()).sort(function (a, b) {
        return b[1] - a[1];
      })[0];
      if (topVisibleSample) canvasHex = topVisibleSample[0];
    }
    if (!canvasHex) canvasHex = rawTopBackgrounds.length ? rawTopBackgrounds[0].hex : "#ffffff";
    var canvasColor = hexToColor(canvasHex);
    var canvasIsDark = relativeLuminance(canvasColor) < 0.4;

    var surfaceHex = null;
    // Prefer a visible sampled surface distinct from the canvas (covers dark sites
    // whose visible cards/panels differ from the dominant canvas).
    var visibleSampleList = Array.from(visibleSamples.colorCounts.entries()).sort(function (a, b) {
      return b[1] - a[1];
    });
    function surfaceColorChroma(color) {
      return (Math.max(color.r, color.g, color.b) - Math.min(color.r, color.g, color.b)) / 255;
    }
    for (var vs = 0; vs < visibleSampleList.length; vs++) {
      var sampledHex = visibleSampleList[vs][0];
      if (sampledHex === canvasHex) continue;
      var sampledColor = hexToColor(sampledHex);
      var sampledChroma = surfaceColorChroma(sampledColor);
      var sampledLumDiff = Math.abs(relativeLuminance(sampledColor) - relativeLuminance(canvasColor));
      if (sampledChroma <= 0.12 && sampledLumDiff <= 0.25) {
        surfaceHex = sampledHex;
        break;
      }
    }
    // Fall back to the element-area background cluster (covers surfaces below the fold).
    for (var b = 0; b < rawTopBackgrounds.length && !surfaceHex; b++) {
      var candidateBg = rawTopBackgrounds[b];
      if (candidateBg.hex === canvasHex) continue;
      var candidateColor = hexToColor(candidateBg.hex);
      // Prefer large, low-chroma surfaces close to the canvas brightness.
      var candidateChroma = surfaceColorChroma(candidateColor);
      var lumDiff = Math.abs(relativeLuminance(candidateColor) - relativeLuminance(canvasColor));
      if (candidateChroma <= 0.12 && lumDiff <= 0.25) {
        surfaceHex = candidateBg.hex;
        break;
      }
    }
    if (!surfaceHex) {
      surfaceHex = rgbToHex(
        canvasIsDark
          ? mixColors(canvasColor, { r: 255, g: 255, b: 255, a: 1 }, 0.08)
          : mixColors(canvasColor, { r: 0, g: 0, b: 0, a: 1 }, 0.04)
      );
    }

    var textPrimaryHex = null;
    for (var t = 0; t < rawTopTexts.length; t++) {
      var textCandidate = rawTopTexts[t].hex;
      if (textCandidate === canvasHex) continue;
      if (contrastRatio(hexToColor(textCandidate), canvasColor) >= 2.2) {
        textPrimaryHex = textCandidate;
        break;
      }
    }
    if (!textPrimaryHex) {
      textPrimaryHex = canvasIsDark ? "#f8fafc" : "#0f172a";
    }
    var textPrimaryColor = hexToColor(textPrimaryHex);

    var textMutedHex = null;
    // Prefer neutral gray-ish secondary text colors over saturated link/accent colors.
    for (var mutedPass = 0; mutedPass < 2 && !textMutedHex; mutedPass++) {
      for (var m = 0; m < rawTopTexts.length; m++) {
        var mutedCandidate = rawTopTexts[m].hex;
        if (mutedCandidate === textPrimaryHex || mutedCandidate === canvasHex) continue;
        var mutedColor = hexToColor(mutedCandidate);
        var mutedHsl = rgbToHsl(mutedColor);
        if (mutedPass === 0 && mutedHsl.s > 0.4) continue;
        var mutedContrast = contrastRatio(mutedColor, canvasColor);
        if (mutedContrast >= 1.6 && mutedContrast < contrastRatio(textPrimaryColor, canvasColor)) {
          textMutedHex = mutedCandidate;
          break;
        }
      }
    }
    if (!textMutedHex) {
      textMutedHex = rgbToHex(mixColors(textPrimaryColor, canvasColor, 0.42));
    }

    var borderHex = null;
    var borderEntries = Array.from(borderMap.entries()).sort(function (a, b) {
      return b[1] - a[1];
    });
    for (var bi = 0; bi < borderEntries.length; bi++) {
      var borderCandidate = borderEntries[bi][0];
      if (borderCandidate === canvasHex) continue;
      borderHex = borderCandidate;
      break;
    }
    if (!borderHex) {
      borderHex = rgbToHex(mixColors(canvasColor, textPrimaryColor, canvasIsDark ? 0.22 : 0.12));
    }

    var accentHex = null;
    var accentEntries = Array.from(accentScores.entries()).sort(function (a, b) {
      return b[1] - a[1];
    });
    if (accentEntries.length) {
      accentHex = accentEntries[0][0];
    } else {
      // Fall back to the most saturated frequent color (backgrounds + texts).
      var bestSaturation = 0;
      var allCandidates = rawTopBackgrounds.map(function (c) { return c.hex; }).concat(
        rawTopTexts.map(function (c) { return c.hex; })
      );
      for (var ai = 0; ai < allCandidates.length; ai++) {
        var ac = hexToColor(allCandidates[ai]);
        var ahsl = rgbToHsl(ac);
        if (ahsl.s > bestSaturation && ahsl.l > 0.12 && ahsl.l < 0.9) {
          bestSaturation = ahsl.s;
          accentHex = allCandidates[ai];
        }
      }
      if (!accentHex) accentHex = textPrimaryHex;
    }

    /* ---------------- Typography ---------------- */

    // Body typography: the document body's computed style is the base text style.
    // If it is missing or implausible (e.g. an 8px reset), fall back to the font
    // size that covers the most direct text characters in paragraphs.
    var bodySnapshot = null;
    try {
      var bodyEl = doc.body || doc.documentElement;
      var bodyComputed = styleSnapshot(win.getComputedStyle(bodyEl));
      var bodyComputedPx = parseFloat(bodyComputed.fontSize);
      if (bodyComputed.fontSize && bodyComputedPx >= 12 && bodyComputedPx <= 22) {
        bodySnapshot = bodyComputed;
      }
    } catch (error) {
      bodySnapshot = null;
    }
    if (!bodySnapshot) {
      var bestBodyWeight = 0;
      bodySizeWeights.forEach(function (entry) {
        if (entry.weight > bestBodyWeight) {
          bestBodyWeight = entry.weight;
          bodySnapshot = entry.snapshot;
        }
      });
    }
    if (!bodySnapshot) {
      var bodyStyleSource = firstRendered(win, doc, "p") || doc.body || doc.documentElement;
      try {
        var bodyStyle = win.getComputedStyle(bodyStyleSource);
        bodySnapshot = styleSnapshot(bodyStyle);
      } catch (error) {
        bodySnapshot = null;
      }
    }
    if (!bodySnapshot) {
      bodySnapshot = bodyTextStyle || {
        fontFamily: "system-ui, sans-serif",
        fontSize: "16px",
        fontWeight: "400",
        lineHeight: "1.5",
        letterSpacing: "normal",
      };
    }

    var h1El = firstRendered(win, doc, "h1");
    var h1Style = h1El ? win.getComputedStyle(h1El) : null;
    var h1Snapshot;
    if (h1Style && parseFloat(h1Style.fontSize) > 0) {
      h1Snapshot = styleSnapshot(h1Style);
    } else if (largestTextStyle && largestTextSize > 0) {
      h1Snapshot = largestTextStyle;
    } else {
      h1Snapshot = deriveScaleSnapshot(bodySnapshot, {
        fontSize: scaledFontSize(bodySnapshot.fontSize, 2.5),
        fontWeight: "700",
        lineHeight: "1.1",
      });
    }
    // Guard against a page whose "largest" text is smaller than the body base.
    if (parseFloat(h1Snapshot.fontSize) <= parseFloat(bodySnapshot.fontSize)) {
      h1Snapshot = deriveScaleSnapshot(h1Snapshot, {
        fontSize: scaledFontSize(bodySnapshot.fontSize, 2.5),
        fontWeight: h1Snapshot.fontWeight && h1Snapshot.fontWeight !== "400" ? h1Snapshot.fontWeight : "700",
        lineHeight: "1.1",
      });
    }

    var h2El = firstRendered(win, doc, "h2");
    var h2Style = h2El ? win.getComputedStyle(h2El) : null;
    var h2Snapshot;
    if (h2Style && parseFloat(h2Style.fontSize) > 0) {
      h2Snapshot = styleSnapshot(h2Style);
    } else {
      h2Snapshot = deriveScaleSnapshot(h1Snapshot, {
        fontSize: scaledFontSize(h1Snapshot.fontSize, 0.66),
        fontWeight: "600",
        lineHeight: "1.2",
      });
    }

    var buttonEl = firstRendered(
      win,
      doc,
      "button, [role='button'], input[type='button'], input[type='submit']"
    );
    var buttonStyle = buttonEl ? win.getComputedStyle(buttonEl) : null;
    var buttonSnapshot = buttonStyle
      ? styleSnapshot(buttonStyle)
      : deriveScaleSnapshot(bodySnapshot, { fontWeight: "500" });

    var codeEl = firstRendered(win, doc, "code, pre, kbd, samp");
    var codeStyle = codeEl ? win.getComputedStyle(codeEl) : null;
    var codeSnapshot = codeStyle
      ? styleSnapshot(codeStyle)
      : deriveScaleSnapshot(bodySnapshot, {
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace',
          fontWeight: "400",
        });

    /* ---------------- Shape & spacing ---------------- */

    function sortedValues(counts, limit) {
      return Array.from(counts.entries())
        .sort(function (a, b) {
          return b[1] - a[1] || String(a[0]).localeCompare(String(b[0]));
        })
        .slice(0, limit)
        .map(function (entry) {
          return entry[0];
        });
    }

    var radii = sortedValues(radiusCounts, 8);
    var shadows = sortedValues(shadowCounts, 5);

    function sortedCountEntries(counts, limit) {
      return Array.from(counts.entries())
        .sort(function (a, b) {
          return b[1] - a[1] || String(a[0]).localeCompare(String(b[0]));
        })
        .slice(0, limit)
        .map(function (entry) {
          return { value: entry[0], count: entry[1] };
        });
    }

    var motion = {
      topDurations: sortedCountEntries(motionDurationCounts, 5),
      topEasings: sortedCountEntries(motionEasingCounts, 5),
    };

    var containerMaxWidth = null;
    var maxWidthCandidates = sortedValues(maxWidthCounts, 1);
    if (maxWidthCandidates.length) {
      containerMaxWidth = maxWidthCandidates[0];
    } else {
      var widthCandidates = sortedValues(containerWidthCounts, 1);
      if (widthCandidates.length) containerMaxWidth = widthCandidates[0];
    }
    if (!containerMaxWidth) {
      containerMaxWidth = round(Math.min(layoutWidth, 1200)) + "px";
    }

    var sectionPaddingY = sortedValues(sectionPaddingCounts, 1)[0];
    if (!sectionPaddingY) sectionPaddingY = sortedValues(mainPaddingCounts, 1)[0];
    if (!sectionPaddingY) {
      var widestPadding = null;
      var widestPaddingArea = 0;
      wideBlockPaddingArea.forEach(function (area, key) {
        if (area > widestPaddingArea) {
          widestPaddingArea = area;
          widestPadding = key;
        }
      });
      sectionPaddingY = widestPadding || "0px";
    }

    /* ---------------- Assemble result ---------------- */

    var scale = {
      h1: h1Snapshot,
      h2: h2Snapshot,
      body: bodySnapshot,
      button: buttonSnapshot,
      code: codeSnapshot,
    };

    return {
      meta: {
        url: String(global.location ? global.location.href : doc.URL || ""),
        title: String(doc.title || ""),
        viewport: { width: viewportWidth, height: viewportHeight },
        extractedAt: new Date().toISOString(),
      },
      colors: {
        canvas: canvasHex,
        surface: surfaceHex,
        textPrimary: textPrimaryHex,
        textMuted: textMutedHex,
        border: borderHex,
        accent: accentHex,
        rawTopBackgrounds: rawTopBackgrounds,
        rawTopTexts: rawTopTexts,
      },
      typography: {
        loadedFonts: collectLoadedFonts(doc),
        scale: scale,
      },
      shapeAndSpacing: {
        radii: radii,
        shadows: shadows,
        containerMaxWidth: containerMaxWidth,
        sectionPaddingY: sectionPaddingY,
      },
      motion: motion,
      cssVariables: collectCssVariables(doc, colorCache, ctxRef),
      landmarks: collectLandmarks(win, doc),
      svgSummary: collectSvgSummary(win, doc),
      interactions: collectInteractions(win, doc),
    };
  }

  // Export for CommonJS tooling/tests and attach to globalThis for injection.
  if (typeof module !== "undefined" && module && module.exports) {
    module.exports = {
      extractDesignTokens: extractDesignTokens,
      collectLandmarks: collectLandmarks,
      collectSvgSummary: collectSvgSummary,
      collectInteractions: collectInteractions,
    };
  }
  global.extractDesignTokens = extractDesignTokens;
  global.collectInteractions = collectInteractions;
})(typeof globalThis !== "undefined" ? globalThis : this);
