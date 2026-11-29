import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@app/api/transport";
import type { Admin, Invitation } from "@app/api/types";
import { Admins } from "@app/islands/app/Admins";
import { mount } from "@app/test/harness";

const now = Math.floor(Date.now() / 1000);
const keeper: Admin = {
  id: "k",
  name: "keeper",
  created: now - 30 * 86400,
  hasPassword: true,
  lastSeen: now,
};
const eve: Admin = {
  id: "e",
  name: "eve",
  created: now - 86400,
  hasPassword: true,
  lastSeen: 0,
};
const invitation: Invitation = {
  id: "i1",
  kind: "invitation",
  name: "",
  by: "keeper",
  created: now - 60,
  expires: now + 86400 - 60,
};

const getAuthAdmins = vi.fn();
const getAuthMe = vi.fn();
const postAuthInvitations = vi.fn();
const postAuthAdminsByIdReset = vi.fn();
const deleteAuthAdminsById = vi.fn();
const deleteAuthInvitationsById = vi.fn();
const leaveFor = vi.fn();

vi.mock("@app/api/actions", () => ({
  getAuthAdmins: () => getAuthAdmins(),
  getAuthMe: () => getAuthMe(),
  postAuthInvitations: (b: unknown) => postAuthInvitations(b),
  postAuthAdminsByIdReset: (id: string) => postAuthAdminsByIdReset(id),
  deleteAuthAdminsById: (id: string) => deleteAuthAdminsById(id),
  deleteAuthInvitationsById: (id: string) => deleteAuthInvitationsById(id),
}));
vi.mock("@app/leave", () => ({ leaveFor: (p: string) => leaveFor(p) }));

afterEach(() => vi.clearAllMocks());

function open(invitations: Invitation[] = []) {
  getAuthMe.mockResolvedValue({
    ok: true,
    version: "dev",
    label: "",
    admin: { id: "k", name: "keeper" },
  });
  getAuthAdmins.mockResolvedValue({ admins: [eve, keeper], invitations });
  mount(<Admins />);
}

const row = async (text: string) =>
  (await screen.findByText(text)).closest("li")!;

describe("admins", () => {
  it("lists each, and the invitations out", async () => {
    open([invitation]);
    const mine = await row("keeper");
    await waitFor(() => expect(within(mine).getByText("you")).toBeTruthy());
    // No resetting one's own: that is Signing in's, with the current password.
    expect(within(mine).queryByRole("button", { name: /Reset/ })).toBeNull();
    expect(within(await row("eve")).getByText(/not signed in/)).toBeTruthy();
    expect(
      within(await row("Invitation, any name")).getByText(/by keeper/),
    ).toBeTruthy();
  });

  it("invites somebody, for a name or not, and shows the link this once", async () => {
    postAuthInvitations.mockResolvedValue({
      invitation: { ...invitation, name: "cy" },
      link: "https://f2b.example.com/password#tok",
    });
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Invite…" }));
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: " cy " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Make link" }));
    await waitFor(() =>
      expect(postAuthInvitations).toHaveBeenCalledWith({ name: "cy" }),
    );
    expect(
      await screen.findByText("https://f2b.example.com/password#tok"),
    ).toBeTruthy();
    expect(screen.getByText(/signs in as cy/)).toBeTruthy();
  });

  it("resets another's password, asked first, and shows their link", async () => {
    postAuthAdminsByIdReset.mockResolvedValue({
      invitation: { ...invitation, kind: "reset", name: "eve" },
      link: "https://f2b.example.com/password#reset",
    });
    open();
    fireEvent.click(
      within(await row("eve")).getByRole("button", {
        name: "Reset password…",
      }),
    );
    expect(postAuthAdminsByIdReset).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "Reset" }));
    await waitFor(() =>
      expect(postAuthAdminsByIdReset).toHaveBeenCalledWith("e"),
    );
    expect(
      await screen.findByText("https://f2b.example.com/password#reset"),
    ).toBeTruthy();
  });

  it("revokes an invitation, asked first", async () => {
    deleteAuthInvitationsById.mockResolvedValue(undefined);
    open([invitation]);
    fireEvent.click(
      within(await row("Invitation, any name")).getByRole("button", {
        name: "Revoke…",
      }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Revoke" }));
    await waitFor(() =>
      expect(deleteAuthInvitationsById).toHaveBeenCalledWith("i1"),
    );
  });

  it("says why the last admin who can sign in stays", async () => {
    deleteAuthAdminsById.mockRejectedValue(
      new ApiError(
        409,
        "conflict",
        "keeper is the only admin who can sign in. Invite another first, and wait for them to set a password.",
      ),
    );
    open();
    fireEvent.click(
      within(await row("keeper")).getByRole("button", { name: "Delete…" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    expect(
      await screen.findByText(/keeper is the only admin who can sign in/),
    ).toBeTruthy();
    expect(leaveFor).not.toHaveBeenCalled();
  });
});
