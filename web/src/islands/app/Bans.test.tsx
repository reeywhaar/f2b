import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CurrentBan } from "@app/api/types";
import { Bans } from "@app/islands/app/Bans";
import { mount } from "@app/test/harness";

const go = vi.fn();
const getBans = vi.fn();

vi.mock("@app/api/actions", () => ({
  getBans: () => getBans(),
  getJails: async () => ({ jails: [] }),
}));

vi.mock("@app/islands/app/route", async (actual) => ({
  ...(await actual<typeof import("@app/islands/app/route")>()),
  go: (...a: unknown[]) => go(...a),
}));

afterEach(() => vi.clearAllMocks());

const ban = (jail: string, ip: string) =>
  ({
    jail,
    ip,
    at: 0,
    duration: 3600,
    until: 0,
    count: 1,
    failures: 0,
    matches: [],
  }) as unknown as CurrentBan;

const all = [
  ban("clock-dwarfs", "192.0.2.1"),
  ban("clock-dwarfs-slow", "192.0.2.2"),
  ban("jelly-bombers", "192.0.2.3"),
];

describe("the bans in force", () => {
  it("are one jail's by its whole name, and not those whose name starts the same", async () => {
    getBans.mockResolvedValue({ bans: all });
    mount(<Bans jail="clock-dwarfs" />);
    expect(await screen.findByText("192.0.2.1")).toBeTruthy();
    expect(screen.queryByText("192.0.2.2")).toBeNull();
    expect(screen.queryByText("192.0.2.3")).toBeNull();
    expect(screen.getByText("Banned now · 1")).toBeTruthy();
  });

  it("move to another jail in the address, in place of the one shown", async () => {
    getBans.mockResolvedValue({ bans: all });
    mount(<Bans jail="" />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Jail: Every jail" }),
    );
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "jelly-bombers",
      }),
    );
    expect(go).toHaveBeenCalledWith("/bans?jail=jelly-bombers", true);
  });

  it("lead to a jail's earlier ones when it has nobody banned now", async () => {
    getBans.mockResolvedValue({ bans: [] });
    mount(<Bans jail="jelly-bombers" />);
    const link = await screen.findByRole("link", { name: "Its earlier bans" });
    expect(link.getAttribute("href")).toBe("/history?jail=jelly-bombers");
    // And there is a way back to every jail.
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Jail: jelly-bombers" }),
      ).toBeTruthy(),
    );
  });
});
