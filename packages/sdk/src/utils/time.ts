export const timeUnits: { [key: string]: number } = {
  s: 1,
  m: 60,
  h: 3600,
  d: 86400,
  w: 604800,
  mo: 2592000,
  y: 31536000,
};

/** A length of time in words: "45s", "5m 30s", "2h 5m", "7d". Its two
 *  largest units. */
export function timeText(seconds: number): string {
  let left = Math.max(0, seconds);
  const parts: string[] = [];
  for (const [unit, size] of [
    ["d", 86_400],
    ["h", 3_600],
    ["m", 60],
  ] as const) {
    const count = Math.floor(left / size);
    left -= count * size;
    if (count) parts.push(`${count}${unit}`);
  }
  if (left || !parts.length) parts.push(`${Math.round(left * 100) / 100}s`);
  return parts.slice(0, 2).join(" ");
}
