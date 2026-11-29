const COLORS = {
  reset: "\x1b[0m",
  red: "\x1b[31m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  cyan: "\x1b[36m",
  gray: "\x1b[90m",
  bold: "\x1b[1m",
};

function makeColorizer(enabled) {
  if (!enabled) return () => (s) => s;
  return (color, s) => `${COLORS[color] || ""}${s}${COLORS.reset}`;
}

function deepMerge(target, source) {
  if (source === null || typeof source !== "object" || Array.isArray(source)) {
    return source === undefined ? target : source;
  }
  if (target === null || typeof target !== "object" || Array.isArray(target)) {
    return source;
  }
  const out = { ...target };
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) continue;
    out[key] =
      value !== null && typeof value === "object" && !Array.isArray(value) ? deepMerge(target[key], value) : value;
  }
  return out;
}

function hasPath(obj, path) {
  let cur = obj;
  for (const key of path) {
    if (cur == null || typeof cur !== "object") return false;
    if (!Object.prototype.hasOwnProperty.call(cur, key)) return false;
    cur = cur[key];
  }
  return true;
}

export { COLORS, makeColorizer, deepMerge, hasPath };
