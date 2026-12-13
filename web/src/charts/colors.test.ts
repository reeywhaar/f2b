import { describe, expect, it } from "vitest";

import { colorOf, jailColors } from "@app/charts/colors";

const hueOf = (color: string) =>
  Number(/oklch\([\d.]+ [\d.]+ ([\d.]+)\)/.exec(color)![1]);
const apart = (a: number, b: number) => {
  const d = Math.abs(a - b) % 360;
  return Math.min(d, 360 - d);
};
const checkedHues = [33, 191, 332, 8, 308, 218, 58, 150];

describe("jails' colors", () => {
  it("are the checked eight first, and grey for a jail not numbered", () => {
    expect(colorOf(1)).toBe("var(--color-jail-1)");
    expect(colorOf(8)).toBe("var(--color-jail-8)");
    expect(colorOf(undefined)).toBe("var(--color-faint)");
  });

  it("go on in the widest gaps the eight's hues leave", () => {
    // 58 to 150, then 218 to 308.
    expect(hueOf(colorOf(9))).toBe(104);
    expect(hueOf(colorOf(10))).toBe(263);
    for (let n = 9; n <= 16; n++) {
      for (const h of checkedHues) {
        expect(apart(hueOf(colorOf(n)), h)).toBeGreaterThanOrEqual(12);
      }
    }
  });

  it("never give two jails one color", () => {
    const colors = Array.from({ length: 200 }, (_, i) => colorOf(i + 9));
    expect(new Set(colors).size).toBe(colors.length);
  });

  it("come from the running jails and a chart's numbers alike", () => {
    const colors = jailColors([{ name: "sshd", color: 2 }], {
      "sshd-slow": 1,
      gone: 12,
    });
    expect(colors.get("sshd")).toBe("var(--color-jail-2)");
    expect(colors.get("sshd-slow")).toBe("var(--color-jail-1)");
    expect(colors.get("gone")).toContain("oklch");
  });
});
