import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getRemarkCategoryLabel, setRemarkCategories, type RemarkCategoryOption } from "../constants/remarkCategories";
import { apiRequest } from "../services/api";
import { SettingsPage } from "./SettingsPage";

vi.mock("../services/api", () => ({ apiRequest: vi.fn(), apiDownload: vi.fn(), apiBlobUrl: vi.fn() }));

let rows: RemarkCategoryOption[];

beforeEach(() => {
  rows = [
    { value: "visited", label: "Visited", active: true, locked: true },
    { value: "demand_letter", label: "Demand Letter", active: true, locked: false },
    { value: "foreclosed", label: "Foreclosed", active: false, locked: false }
  ];
  setRemarkCategories(rows);
  vi.mocked(apiRequest).mockReset().mockImplementation(async (path: string, method = "GET", body?: unknown) => {
    const data = body as Record<string, unknown> | undefined;
    if (path === "/settings/remark-categories" && method === "POST") {
      rows = [...rows, { value: "sent_text_message", label: String(data?.label), active: true, locked: false }];
      return rows.at(-1);
    }
    if (path.startsWith("/settings/remark-categories/") && method === "PATCH") {
      const value = decodeURIComponent(path.split("/").pop()!);
      rows = rows.map(row => (row.value === value ? { ...row, ...(data as Partial<RemarkCategoryOption>) } : row));
      return rows.find(row => row.value === value);
    }
    if (path === "/settings/remark-categories/order") {
      const order = (data?.values as string[]);
      rows = order.map(value => rows.find(row => row.value === value)!);
      return rows;
    }
    return rows;
  });
});

async function openCategories() {
  const user = userEvent.setup();
  render(<SettingsPage />);
  await user.click(screen.getByRole("button", { name: "Manage Action Taken categories" }));
  return { user, dialog: screen.getByRole("dialog", { name: "Action Taken categories" }) };
}

describe("Settings: Action Taken categories", () => {
  it("shows one compact card per setting with a summary", () => {
    render(<SettingsPage />);
    const card = screen.getByRole("heading", { name: "Action Taken categories" }).closest("article")!;
    expect(card).toHaveTextContent("2 shown · 1 hidden");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("lists the categories as chips in order; one the app needs can't be hidden", async () => {
    const { user, dialog } = await openCategories();
    const chips = within(within(dialog).getByRole("group", { name: "Categories" })).getAllByRole("button");
    expect(chips.map(chip => chip.textContent)).toEqual(["Visited", "Demand Letter", "Foreclosed(hidden)"]);
    await user.click(chips[0]);
    expect(within(dialog).getByText("Used by the app, so it can't be hidden")).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "Hide" })).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Foreclosed (hidden)" }));
    expect(within(dialog).getByRole("button", { name: "Show again" })).toBeInTheDocument();
  });

  it("adds a category and the new name is used everywhere at once", async () => {
    const { user, dialog } = await openCategories();
    await user.click(within(dialog).getByRole("button", { name: "Add" }));
    expect(within(dialog).getByText("Enter a name of at least 2 characters.")).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText("New category"), "Sent text message");
    await user.click(within(dialog).getByRole("button", { name: "Add" }));
    expect(await within(dialog).findByRole("button", { name: "Sent text message" })).toBeInTheDocument();
    expect(apiRequest).toHaveBeenCalledWith("/settings/remark-categories", "POST", { label: "Sent text message" });
    expect(getRemarkCategoryLabel("sent_text_message")).toBe("Sent text message");
  });

  it("renames, hides and moves a category", async () => {
    const { user, dialog } = await openCategories();
    await user.click(within(dialog).getByRole("button", { name: "Demand Letter" }));
    const input = within(dialog).getByLabelText("Name");
    await user.clear(input);
    await user.type(input, "First demand letter{Enter}");
    expect(await within(dialog).findByRole("button", { name: "First demand letter" })).toBeInTheDocument();
    expect(getRemarkCategoryLabel("demand_letter")).toBe("First demand letter");

    await user.click(within(dialog).getByRole("button", { name: "Hide" }));
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "Show again" })).toBeInTheDocument());

    await user.click(within(dialog).getByRole("button", { name: "Move earlier" }));
    await waitFor(() => expect(within(within(dialog).getByRole("group", { name: "Categories" })).getAllByRole("button")[0])
      .toHaveTextContent("First demand letter"));
    expect(within(dialog).getByRole("button", { name: "Move earlier" })).toBeDisabled();
  });
});
