/**
 * Frontend Builder - deterministic output formatters.
 *
 * Pure, zero-dependency functions that turn extractDesignTokens() output into:
 *   - generateShadcnThemeCss(tokens) -> Tailwind v4 @theme inline + :root CSS
 *   - generateDesignMd(tokens)       -> concise DESIGN.md for coding agents
 *
 * Determinism: for the same input tokens the output is byte-for-byte stable
 * (no timestamps, no random values, stable sort orders).
 */

const DEFAULT_BACKGROUND = "#ffffff";
const DEFAULT_FOREGROUND = "#09090b";
const LIGHT_INK = "#ffffff";
const DARK_INK = "#09090b";

/* ------------------------------------------------------------------ *
 * Color / contrast utilities
 * ------------------------------------------------------------------ */

function normalizeHex(value, fallback) {
  if (typeof value !== "string") return fallback;
  const raw = value.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(raw)) return raw;
  if (/^#[0-9a-f]{3}$/.test(raw)) {
    return `#${raw[1]}${raw[1]}${raw[2]}${raw[2]}${raw[3]}${raw[3]}`;
  }
  return fallback;
}

function hexToRgb(hex) {
  const normalized = normalizeHex(hex, DEFAULT_BACKGROUND);
  return {
    r: parseInt(normalized.slice(1, 3), 16),
    g: parseInt(normalized.slice(3, 5), 16),
    b: parseInt(normalized.slice(5, 7), 16),
  };
}

function rgbToHex({ r, g, b }) {
  const channel = (value) => {
    const clamped = Math.max(0, Math.min(255, Math.round(value)));
    return clamped.toString(16).padStart(2, "0");
  };
  return `#${channel(r)}${channel(g)}${channel(b)}`;
}

function relativeLuminance(hex) {
  const { r, g, b } = hexToRgb(hex);
  const linear = (channel) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

function contrastRatio(first, second) {
  const l1 = relativeLuminance(first);
  const l2 = relativeLuminance(second);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Pick `#ffffff` or `#09090b` for text on `backgroundHex` using WCAG relative
 * luminance contrast (whichever yields the higher contrast ratio).
 */
export function pickForeground(backgroundHex) {
  const background = normalizeHex(backgroundHex, DEFAULT_BACKGROUND);
  const withWhite = contrastRatio(background, LIGHT_INK);
  const withDark = contrastRatio(background, DARK_INK);
  return withWhite >= withDark ? LIGHT_INK : DARK_INK;
}

function readableInk(backgroundHex, preferredHex) {
  const background = normalizeHex(backgroundHex, DEFAULT_BACKGROUND);
  const preferred = normalizeHex(preferredHex, DEFAULT_FOREGROUND);
  if (contrastRatio(background, preferred) >= 4.5) return preferred;
  return pickForeground(background);
}

/** Mix `fromHex` toward `toHex` by `amount` (0..1). */
function mixHex(fromHex, toHex, amount) {
  const a = hexToRgb(normalizeHex(fromHex, DEFAULT_BACKGROUND));
  const b = hexToRgb(normalizeHex(toHex, DEFAULT_FOREGROUND));
  const t = Math.max(0, Math.min(1, amount));
  return rgbToHex({
    r: a.r + (b.r - a.r) * t,
    g: a.g + (b.g - a.g) * t,
    b: a.b + (b.b - a.b) * t,
  });
}

function deriveRadius(radii) {
  const list = Array.isArray(radii) ? radii : [];
  for (const raw of list) {
    const match = String(raw || "").trim().match(/^(\d+(?:\.\d+)?)px$/);
    if (!match) continue;
    const px = parseFloat(match[1]);
    if (!(px > 0) || px >= 999) continue; // skip pill / fully rounded
    const rem = px / 16;
    const formatted = Number(rem.toFixed(4)).toString();
    return `${formatted}rem`;
  }
  return "0.5rem";
}

/* ------------------------------------------------------------------ *
 * shadcn/ui theme CSS (Tailwind v4)
 * ------------------------------------------------------------------ */

/**
 * Produce a deterministic Tailwind v4 + shadcn/ui theme CSS file.
 *
 * @param {object} tokens Output of extractDesignTokens()
 * @returns {string}
 */
export function generateShadcnThemeCss(tokens) {
  const colors = (tokens && tokens.colors) || {};
  const shape = (tokens && tokens.shapeAndSpacing) || {};

  const background = normalizeHex(colors.canvas, DEFAULT_BACKGROUND);
  const foreground = normalizeHex(colors.textPrimary, pickForeground(background));
  const card = normalizeHex(colors.surface, background);
  const cardForeground = readableInk(card, foreground);
  const primary = normalizeHex(colors.accent, foreground);
  const primaryForeground = pickForeground(primary);
  const secondary = card !== background ? card : mixHex(background, foreground, 0.06);
  const secondaryForeground = readableInk(secondary, foreground);
  const muted = secondary;
  const mutedForeground = normalizeHex(
    colors.textMuted,
    mixHex(foreground, background, 0.4)
  );
  const accent = mixHex(secondary, foreground, 0.06);
  const accentForeground = readableInk(accent, foreground);
  const border = normalizeHex(colors.border, mixHex(background, foreground, 0.14));
  const input = border;
  const ring = primary;
  const radius = deriveRadius(shape.radii);
  const isDark = relativeLuminance(background) < 0.4;

  const variables = [
    ["background", background],
    ["foreground", foreground],
    ["card", card],
    ["card-foreground", cardForeground],
    ["primary", primary],
    ["primary-foreground", primaryForeground],
    ["secondary", secondary],
    ["secondary-foreground", secondaryForeground],
    ["muted", muted],
    ["muted-foreground", mutedForeground],
    ["accent", accent],
    ["accent-foreground", accentForeground],
    ["border", border],
    ["input", input],
    ["ring", ring],
    ["radius", radius],
  ];

  const lines = [];
  lines.push("/* Generated by frontend-builder extract — deterministic shadcn/ui theme. */");
  const sourceTitle = tokens && tokens.meta && tokens.meta.title ? String(tokens.meta.title).trim() : "";
  const sourceUrl = tokens && tokens.meta && tokens.meta.url ? String(tokens.meta.url).trim() : "";
  if (sourceTitle || sourceUrl) {
    lines.push(
      `/* Source: ${[sourceTitle, sourceUrl].filter(Boolean).join(" — ").replace(/\*\//g, "* /")} */`
    );
  }
  lines.push('@import "tailwindcss";');
  lines.push("");
  lines.push("@custom-variant dark (&:is(.dark *));");
  lines.push("");
  lines.push("@theme inline {");
  for (const [name] of variables) {
    if (name === "radius") continue;
    lines.push(`  --color-${name}: var(--${name});`);
  }
  lines.push("  --font-sans: var(--font-sans);");
  lines.push("  --font-mono: var(--font-mono);");
  lines.push("  --radius-sm: calc(var(--radius) * 0.6);");
  lines.push("  --radius-md: calc(var(--radius) * 0.8);");
  lines.push("  --radius-lg: var(--radius);");
  lines.push("  --radius-xl: calc(var(--radius) * 1.4);");
  lines.push("}");
  lines.push("");
  lines.push(":root {");
  for (const [name, value] of variables) {
    lines.push(`  --${name}: ${value};`);
  }
  lines.push("}");
  if (isDark) {
    lines.push("");
    lines.push("/* Extracted page uses a dark canvas — keep dark tokens active under .dark. */");
    lines.push(".dark {");
    for (const [name, value] of variables) {
      lines.push(`  --${name}: ${value};`);
    }
    lines.push("}");
  }
  lines.push("");
  return lines.join("\n");
}

/* ------------------------------------------------------------------ *
 * DESIGN.md
 * ------------------------------------------------------------------ */

const GOOGLE_FONTS = new Set([
  "albert sans",
  "archivo",
  "bricolage grotesque",
  "crimson pro",
  "dm sans",
  "fira code",
  "fira sans",
  "figtree",
  "fraunces",
  "geist",
  "geist mono",
  "ibm plex mono",
  "ibm plex sans",
  "instrument sans",
  "instrument serif",
  "inter",
  "jetbrains mono",
  "lato",
  "libre franklin",
  "lora",
  "manrope",
  "merriweather",
  "montserrat",
  "newsreader",
  "noto sans",
  "nunito",
  "onest",
  "open sans",
  "outfit",
  "playfair display",
  "plus jakarta sans",
  "poppins",
  "public sans",
  "raleway",
  "red hat display",
  "roboto",
  "source sans 3",
  "source sans pro",
  "space grotesk",
  "syne",
  "ubuntu",
  "work sans",
]);

function firstFamily(fontFamily) {
  const raw = String(fontFamily || "").split(",")[0] || "";
  return raw.trim().replace(/^["']|["']$/g, "").trim();
}

function googleFallbackHint(family) {
  if (!family) return null;
  const key = family.toLowerCase();
  if (GOOGLE_FONTS.has(key)) {
    return `\`${family}\` is available on Google Fonts — load it with \`next/font/google\`.`;
  }
  let fallback = "Inter";
  if (/mono|code|consol|courier/i.test(family)) fallback = "JetBrains Mono";
  else if (/serif|tiempos|canela|freight|editorial|georgia|garamond|baskerville|lora/i.test(family)) {
    fallback = "Fraunces";
  } else if (/display|clash|grotesk|headline|neue montreal|founders|monument/i.test(family)) {
    fallback = "Space Grotesk";
  } else if (/satoshi|general sans|switzer|jakarta|poppins|dm sans/i.test(family)) {
    fallback = "Plus Jakarta Sans";
  }
  return `\`${family}\` is not on Google Fonts — use \`${fallback}\` via \`next/font/google\` as the closest open-source fallback.`;
}

function escapeCell(value) {
  return String(value == null ? "" : value).replace(/\|/g, "\\|").replace(/\n/g, " ");
}

function formatContrastPair(foreground, background, label) {
  const ratio = contrastRatio(foreground, background);
  const aa = ratio >= 4.5;
  return `- ${label}: **${ratio.toFixed(2)}:1** (${aa ? "WCAG AA" : "below AA 4.5:1"})`;
}

/**
 * Produce a concise, structured DESIGN.md for coding agents.
 *
 * @param {object} tokens Output of extractDesignTokens()
 * @returns {string}
 */
export function generateDesignMd(tokens) {
  const safeTokens = tokens || {};
  const meta = safeTokens.meta || {};
  const colors = safeTokens.colors || {};
  const typography = safeTokens.typography || {};
  const scale = typography.scale || {};
  const shape = safeTokens.shapeAndSpacing || {};
  const motion = safeTokens.motion || {};
  const landmarks = Array.isArray(safeTokens.landmarks) ? safeTokens.landmarks : [];

  const canvas = normalizeHex(colors.canvas, DEFAULT_BACKGROUND);
  const surface = normalizeHex(colors.surface, canvas);
  const textPrimary = normalizeHex(colors.textPrimary, pickForeground(canvas));
  const textMuted = normalizeHex(colors.textMuted, mixHex(textPrimary, canvas, 0.4));
  const border = normalizeHex(colors.border, mixHex(canvas, textPrimary, 0.14));
  const accent = normalizeHex(colors.accent, textPrimary);
  const isDark = relativeLuminance(canvas) < 0.4;
  const title = String(meta.title || "Reference Site").trim() || "Reference Site";
  const url = String(meta.url || "").trim();
  const loadedFonts = Array.isArray(typography.loadedFonts) ? typography.loadedFonts : [];

  const lines = [];
  lines.push(`# Design System — ${title}`);
  lines.push("");
  if (url) lines.push(`- **Source:** ${url}`);
  if (meta.viewport && typeof meta.viewport === "object") {
    lines.push(`- **Viewport:** ${meta.viewport.width || "?"}×${meta.viewport.height || "?"}`);
  }
  lines.push(`- **Theme:** ${isDark ? "Dark" : "Light"} (canvas \`${canvas}\`)`);
  if (meta.extractedAt) lines.push(`- **Extracted:** ${meta.extractedAt}`);
  lines.push("- **Token source:** `.frontend-builder/reference-tokens.json`");
  lines.push("- **Theme CSS:** `.frontend-builder/shadcn-theme.css` (apply directly in `app/globals.css`)");
  lines.push("");

  lines.push("## Overview");
  lines.push("");
  const bodyFont = firstFamily(scale.body && scale.body.fontFamily) || firstFamily(loadedFonts[0] && loadedFonts[0].family) || "system-ui";
  const headingFont = firstFamily(scale.h1 && scale.h1.fontFamily) || bodyFont;
  lines.push(
    `This page uses a ${isDark ? "dark" : "light"} ${canvas} canvas with a ${accent} accent, ` +
      `${textPrimary} primary text, and ${bodyFont}${headingFont !== bodyFont ? ` (headings in ${headingFont})` : ""}. ` +
      `Container max width is ${shape.containerMaxWidth || "1200px"} with ${
        shape.sectionPaddingY || "0px"
      } vertical section padding and a base radius of ${deriveRadius(shape.radii)}.`
  );
  lines.push("");

  lines.push("## Color Palette");
  lines.push("");
  lines.push("| Role | Token | Hex | Maps to |");
  lines.push("| --- | --- | --- | --- |");
  const paletteRows = [
    ["Canvas", "colors.canvas", canvas, "`--background`"],
    ["Surface", "colors.surface", surface, "`--card`"],
    ["Primary text", "colors.textPrimary", textPrimary, "`--foreground`"],
    ["Muted text", "colors.textMuted", textMuted, "`--muted-foreground`"],
    ["Border", "colors.border", border, "`--border`, `--input`"],
    ["Accent", "colors.accent", accent, "`--primary`, `--ring`"],
  ];
  for (const [role, token, hex, mapped] of paletteRows) {
    lines.push(`| ${role} | \`${token}\` | \`${hex}\` | ${mapped} |`);
  }
  lines.push("");
  lines.push(formatContrastPair(textPrimary, canvas, "Primary text on canvas"));
  lines.push(formatContrastPair(accent, canvas, "Accent on canvas"));
  lines.push(`- Primary button text: \`${pickForeground(accent)}\` on \`${accent}\` (WCAG relative luminance)`);
  lines.push("");

  lines.push("## Typography");
  lines.push("");
  lines.push("| Style | Font family | Size | Weight | Line height | Letter spacing |");
  lines.push("| --- | --- | --- | --- | --- | --- |");
  for (const key of ["h1", "h2", "body", "button", "code"]) {
    const style = scale[key] || {};
    lines.push(
      `| ${key} | ${escapeCell(style.fontFamily || "—")} | ${escapeCell(style.fontSize || "—")} | ${escapeCell(
        style.fontWeight || "—"
      )} | ${escapeCell(style.lineHeight || "—")} | ${escapeCell(style.letterSpacing || "—")} |`
    );
  }
  lines.push("");
  if (loadedFonts.length) {
    lines.push("**Loaded fonts:**");
    lines.push("");
    for (const font of loadedFonts) {
      if (!font || !font.family) continue;
      lines.push(`- \`${font.family}\` (weight ${font.weight || "400"})`);
    }
    lines.push("");
  }
  const fallbackFamilies = [];
  const seenFamilies = new Set();
  for (const candidate of [
    firstFamily(scale.h1 && scale.h1.fontFamily),
    firstFamily(scale.body && scale.body.fontFamily),
    ...loadedFonts.map((font) => (font && font.family ? String(font.family) : "")),
  ]) {
    if (!candidate) continue;
    const key = candidate.toLowerCase();
    if (seenFamilies.has(key)) continue;
    seenFamilies.add(key);
    fallbackFamilies.push(candidate);
  }
  if (fallbackFamilies.length) {
    lines.push("**Open-source Google Font fallbacks:**");
    lines.push("");
    for (const family of fallbackFamilies.slice(0, 6)) {
      const hint = googleFallbackHint(family);
      if (hint) lines.push(`- ${hint}`);
    }
    lines.push("");
  }

  lines.push("## Shape, Radii, Shadows & Spacing");
  lines.push("");
  const radii = Array.isArray(shape.radii) && shape.radii.length ? shape.radii.join(", ") : "none detected";
  const shadows = Array.isArray(shape.shadows) && shape.shadows.length ? shape.shadows : [];
  lines.push(`- **Radii:** ${radii}`);
  lines.push(`- **Base radius (shadcn \`--radius\`):** \`${deriveRadius(shape.radii)}\``);
  if (shadows.length) {
    lines.push("- **Shadows:**");
    for (const shadow of shadows) lines.push(`  - \`${shadow}\``);
  } else {
    lines.push("- **Shadows:** none detected");
  }
  lines.push(`- **Container max width:** ${shape.containerMaxWidth || "not detected"}`);
  lines.push(`- **Section vertical padding:** ${shape.sectionPaddingY || "not detected"}`);
  lines.push("");

  lines.push("## Motion Tokens");
  lines.push("");
  const durations = Array.isArray(motion.topDurations) ? motion.topDurations : [];
  const easings = Array.isArray(motion.topEasings) ? motion.topEasings : [];
  if (durations.length || easings.length) {
    if (durations.length) {
      lines.push("**Top transition durations:**");
      lines.push("");
      lines.push("| Duration | Count |");
      lines.push("| --- | --- |");
      for (const entry of durations) lines.push(`| \`${entry.value}\` | ${entry.count} |`);
      lines.push("");
    }
    if (easings.length) {
      lines.push("**Top timing functions:**");
      lines.push("");
      lines.push("| Easing | Count |");
      lines.push("| --- | --- |");
      for (const entry of easings) lines.push(`| \`${entry.value}\` | ${entry.count} |`);
      lines.push("");
    }
  } else {
    lines.push("No non-zero CSS transitions were detected on the reference page. Prefer subtle 150–200ms `ease` transitions for hover/focus states.");
    lines.push("");
  }

  lines.push("## Page Landmarks");
  lines.push("");
  if (landmarks.length) {
    for (const landmark of landmarks) {
      const tag = landmark && landmark.tag ? landmark.tag : "section";
      if (tag === "main") {
        const sections = Array.isArray(landmark.sections) ? landmark.sections : [];
        lines.push(`- **main** — ${sections.length} section${sections.length === 1 ? "" : "s"}`);
        for (const section of sections) {
          const heading = section && section.heading ? ` — "${escapeCell(section.heading)}"` : "";
          const height = section && section.height != null ? ` (${section.height}px)` : "";
          lines.push(`  - ${section && section.index != null ? section.index : "?"}.${heading}${height}`);
        }
      } else {
        const parts = [];
        if (landmark && landmark.height != null) parts.push(`height ${landmark.height}px`);
        if (landmark && landmark.textPreview) parts.push(`"${escapeCell(landmark.textPreview)}"`);
        lines.push(`- **${tag}**${parts.length ? ` — ${parts.join(" — ")}` : ""}`);
      }
    }
  } else {
    lines.push("- No landmarks detected.");
  }
  lines.push("");

  lines.push("## Do's & Don'ts");
  lines.push("");
  lines.push("### Do");
  lines.push("");
  lines.push("- Apply `shadcn-theme.css` tokens directly into `app/globals.css` and reference semantic variables (`bg-background`, `text-foreground`, `bg-primary`, `border-border`, `rounded-lg`, etc.).");
  lines.push("- Use the typography scale above for headings, body, buttons and code; load the suggested Google Font with `next/font/google` (`display: \"swap\"`).");
  lines.push("- Match section rhythm to the Page Landmarks order, `containerMaxWidth` and `sectionPaddingY`.");
  lines.push("- Use the extracted radii, shadows and motion durations for cards, dialogs, and hover/focus transitions.");
  lines.push("");
  lines.push("### Don't");
  lines.push("");
  lines.push("- Don't hard-code arbitrary hex colors or off-palette Tailwind colors in components.");
  lines.push("- Don't invent extra accent colors; keep primary/ring on the extracted accent.");
  lines.push("- Don't copy proprietary fonts — use the open-source fallback hint instead.");
  lines.push("- Don't embed screenshots or base64 images in markup; use real layout components and assets.");
  lines.push("");
  return lines.join("\n");
}
