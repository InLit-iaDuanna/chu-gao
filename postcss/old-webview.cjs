/**
 * Fallbacks for old Android System WebViews (seen in the wild: Chrome 99 on
 * Honor Android 14, Chrome 73 on Android 9). Tailwind v4 emits CSS that needs
 * Chrome 104–111, so on those WebViews centred dialogs sat in the bottom-right
 * corner (no `translate` property), full-height shells collapsed (no `dvh`)
 * and every breakpoint variant was ignored (no media range syntax).
 *
 * All fallbacks are invisible to modern browsers:
 * - `dvh/svh/lvh` → a `vh` declaration placed before the original one.
 * - `translate` / `scale` / `rotate` → a `transform` inside
 *   `@supports not (translate: 0)`.
 * - `@media (width >= X)` → `(min-width: X)` etc. (identical meaning).
 */
const VIEWPORT_UNITS = /(\d*\.?\d+)(?:dvh|svh|lvh)\b/g;
const INDIVIDUAL = new Set(["translate", "scale", "rotate"]);

function splitTop(value) {
  const parts = [];
  let depth = 0;
  let current = "";
  for (const char of value.trim()) {
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;
    if (char === " " && depth === 0) {
      if (current) parts.push(current);
      current = "";
    } else current += char;
  }
  if (current) parts.push(current);
  return parts;
}

function transformFor(decls) {
  const get = (prop) => decls.find((decl) => decl.prop === prop)?.value;
  const none = (value) => value === "none";
  const t = get("translate");
  const r = get("rotate");
  const s = get("scale");
  const translate =
    t === undefined
      ? "translate(var(--tw-translate-x, 0), var(--tw-translate-y, 0))"
      : none(t)
        ? ""
        : `translate(${splitTop(t).slice(0, 2).join(", ")})`;
  const rotate = r === undefined || none(r) ? "" : `rotate(${r})`;
  const scale =
    s === undefined
      ? "scale(var(--tw-scale-x, 1), var(--tw-scale-y, 1))"
      : none(s)
        ? ""
        : `scale(${splitTop(s).slice(0, 2).join(", ")})`;
  return [translate, rotate, scale].filter(Boolean).join(" ") || "none";
}

const RANGE = /\(\s*(width|height)\s*(>=|<=|>|<)\s*([^)]+?)\s*\)/g;
function lowerMediaRange(params) {
  return params.replace(RANGE, (_, feature, op, value) => {
    if (op === ">=") return `(min-${feature}: ${value})`;
    if (op === "<=") return `(max-${feature}: ${value})`;
    if (op === ">") return `(min-${feature}: calc(${value} + 0.02px))`;
    return `(max-${feature}: calc(${value} - 0.02px))`;
  });
}

function insideKeyframes(node) {
  for (let parent = node.parent; parent; parent = parent.parent)
    if (parent.type === "atrule" && /keyframes$/i.test(parent.name)) return true;
  return false;
}

module.exports = () => ({
  postcssPlugin: "chugao-old-webview",
  OnceExit(root, { AtRule, Rule, Declaration }) {
    root.walkAtRules(/^(media|container)$/i, (atRule) => {
      if (atRule.name.toLowerCase() === "media" && RANGE.test(atRule.params)) {
        RANGE.lastIndex = 0;
        atRule.params = lowerMediaRange(atRule.params);
      }
      RANGE.lastIndex = 0;
    });
    root.walkDecls((decl) => {
      if (!/(?:dvh|svh|lvh)\b/.test(decl.value)) return;
      const prev = decl.prev();
      const fallback = decl.value.replace(VIEWPORT_UNITS, "$1vh");
      if (prev?.type === "decl" && prev.prop === decl.prop && prev.value === fallback) return;
      decl.cloneBefore({ value: fallback });
    });
    const pending = [];
    root.walkRules((rule) => {
      if (insideKeyframes(rule)) return;
      const decls = rule.nodes.filter(
        (node) => node.type === "decl" && INDIVIDUAL.has(node.prop),
      );
      if (decls.length) pending.push([rule, decls]);
    });
    for (const [rule, decls] of pending) {
      const supports = new AtRule({ name: "supports", params: "not (translate: 0)" });
      const copy = new Rule({ selector: rule.selector });
      copy.append(new Declaration({ prop: "transform", value: transformFor(decls) }));
      supports.append(copy);
      rule.after(supports);
    }
  },
});
module.exports.postcss = true;
