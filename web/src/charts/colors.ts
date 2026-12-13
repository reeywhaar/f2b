/**
 * Jails' colors, by the number the engine gives each jail once and keeps: the same jail is the
 * same color on every chart, every range and every browser, and a new jail takes the next number
 * without moving anybody else's. The engine numbers the jails it first sees together busiest
 * first.
 *
 * The first eight are the ones checked against each other by the dataviz validator, in both
 * modes. Each after them takes the middle of the widest gap left between the hues already used,
 * the eight's among them: however many there are, each is as far from the rest as it can be, and
 * none lands on one of the eight, as a fixed step from hue 0 did. They take turns, as the eight
 * do, between the eight's two lightnesses, which keeps neighbors apart once hues crowd.
 */
export const checked = 8;

/** The eight's hues in OKLCH, the same in both modes; --color-jail-1 to 8 in main.css. */
const checkedHues = [33, 191, 332, 8, 308, 218, 58, 150];

/** The hues after the eight, as many as asked for so far, each in the widest gap left. */
const more: number[] = [];

function hueAfter(i: number): number {
  while (more.length <= i) {
    const used = [...checkedHues, ...more].toSorted((a, b) => a - b);
    let widest = -1;
    let from = 0;
    for (let k = 0; k < used.length; k++) {
      const next = k + 1 < used.length ? used[k + 1]! : used[0]! + 360;
      if (next - used[k]! > widest) {
        widest = next - used[k]!;
        from = used[k]!;
      }
    }
    more.push((from + widest / 2) % 360);
  }
  return more[i]!;
}

/** The color of a jail's number; one the engine has not numbered is grey. */
export function colorOf(n: number | undefined): string {
  if (!n || n < 1) return "var(--color-faint)";
  if (n <= checked) return `var(--color-jail-${n})`;
  const i = n - checked - 1;
  const h = hueAfter(i).toFixed(1);
  // The eight's lightnesses: odd ones dark, even ones light, darker still in the dark.
  return i % 2 === 0
    ? `light-dark(oklch(0.56 0.14 ${h}), oklch(0.5 0.13 ${h}))`
    : `light-dark(oklch(0.75 0.13 ${h}), oklch(0.66 0.12 ${h}))`;
}

/** Each jail's color, from the running jails and a chart's numbers together. */
export function jailColors(
  jails: readonly { name: string; color: number }[],
  numbers: Readonly<Record<string, number>> = {},
): Map<string, string> {
  const of = new Map<string, number>(Object.entries(numbers));
  for (const j of jails) of.set(j.name, j.color);
  return new Map([...of].map(([name, n]) => [name, colorOf(n)]));
}
