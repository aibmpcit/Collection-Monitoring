import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { apiRequest } from "../../services/api";
import type { UploadIssueRecord } from "./types";
import { UploadIssuesPanel } from "./UploadIssuesPanel";

vi.mock("../../services/api", () => ({ apiRequest: vi.fn() }));

const conflict: UploadIssueRecord = {
  id: 11, branchId: 2, branch: "BR-2 - North", fileName: "north-dec15.xlsx", uploadedAt: "2026-12-15T09:00:00", uploadedBy: "admin",
  row: 7, loanAccountNo: "LN-1", cifKey: "MC-1", memberName: "Ana Santos", masterName: "Ana Cruz", level: "conflict",
  codes: ["NAME_MISMATCH"], message: 'Name "Ana Santos" does not match the master list ("Ana Cruz")', status: "open",
  note: "", resolvedBy: "", resolvedAt: ""
};
const error: UploadIssueRecord = {
  ...conflict, id: 12, row: 9, loanAccountNo: "LN-2", cifKey: "MC-404", memberName: "Ben Reyes", masterName: "", level: "error",
  codes: ["NOT_IN_MASTER_LIST"], message: "Member code MC-404 is not in the master list"
};
const page = (items: UploadIssueRecord[]) => ({ items, total: items.length, page: 1, pageSize: 15, open: { errors: 1, conflicts: 1 } });
const paths = () => vi.mocked(apiRequest).mock.calls.map(([path]) => String(path));

beforeEach(() => {
  vi.mocked(apiRequest).mockReset().mockImplementation(async (path: string) => {
    if (path.startsWith("/upload-issues?")) return page([conflict, error]);
    return { issue: { ...conflict, status: "resolved" }, inserted: 1, updated: 0 };
  });
});

describe("UploadIssuesPanel", () => {
  it("lists open issues with their level and reports the open count", async () => {
    const onCount = vi.fn();
    render(<UploadIssuesPanel branchId={2} onOpenCountChange={onCount} />);
    const list = await screen.findByRole("list", { name: "Upload issues" });
    expect(paths()[0]).toBe("/upload-issues?status=open&branchId=2&page=1&pageSize=15");
    expect(within(list).getAllByText("Conflict")).toHaveLength(1);
    expect(within(list).getByText("Error")).toBeInTheDocument();
    expect(within(list).getByText("Master list: Ana Cruz")).toBeInTheDocument();
    expect(onCount).toHaveBeenCalledWith(2);
    expect(screen.getByText("2 row(s) shown · 1 open error(s), 1 open conflict(s)")).toBeInTheDocument();
  });

  it("offers the master list name only for name conflicts, and imports with it", async () => {
    const user = userEvent.setup();
    render(<UploadIssuesPanel branchId={0} />);
    await screen.findByRole("list", { name: "Upload issues" });
    const useName = screen.getAllByRole("button", { name: /Use master list name/ });
    // One per layout (phone list and desktop table), only for the conflict row.
    expect(useName).toHaveLength(2);
    expect(screen.queryAllByRole("button", { name: /Use master list name .* row 9/ })).toHaveLength(0);
    await user.click(useName[0]);
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith("/upload-issues/11/retry", "POST", { useMasterName: true }));
    expect(await screen.findByText("Row 7 (LN-1) was imported as a new loan.")).toBeInTheDocument();
  });

  it("shows why a retried row still can't be imported", async () => {
    vi.mocked(apiRequest).mockImplementation(async (path: string) => {
      if (path.startsWith("/upload-issues?")) return page([error]);
      throw new Error("Member code MC-404 is not in the master list");
    });
    const user = userEvent.setup();
    render(<UploadIssuesPanel branchId={0} />);
    await screen.findByRole("list", { name: "Upload issues" });
    await user.click(screen.getAllByRole("button", { name: "Check row 9 again and import it if it passes" })[0]);
    expect(await screen.findByText("Still can't import row 9: Member code MC-404 is not in the master list")).toBeInTheDocument();
  });

  it("ignores a row with a reason", async () => {
    const user = userEvent.setup();
    render(<UploadIssuesPanel branchId={0} />);
    await screen.findByRole("list", { name: "Upload issues" });
    await user.click(screen.getAllByRole("button", { name: "Ignore row 9" })[0]);
    const dialog = screen.getByRole("dialog", { name: "Ignore row 9?" });
    await user.type(within(dialog).getByLabelText("Reason (optional)"), "Restructured loan");
    await user.click(within(dialog).getByRole("button", { name: "Ignore row" }));
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith("/upload-issues/12", "PATCH", { status: "ignored", note: "Restructured loan" }));
  });

  it("marks a collection conflict checked with a note; it has nothing to import again", async () => {
    const collection: UploadIssueRecord = { ...conflict, id: 13, row: 12, loanAccountNo: "LN-7", masterName: "", codes: ["COLLECTION_BALANCE_UNCHANGED"],
      message: "₱1,000.00 collected since the last upload (1 payment), but the balance did not go down (₱5,000.00 → ₱5,000.00)" };
    vi.mocked(apiRequest).mockImplementation(async (path: string) => path.startsWith("/upload-issues?") ? page([collection]) : { ...collection, status: "resolved" });
    const user = userEvent.setup();
    render(<UploadIssuesPanel branchId={0} />);
    const list = await screen.findByRole("list", { name: "Upload issues" });
    expect(within(list).queryByRole("button", { name: /again/ })).not.toBeInTheDocument();
    await user.click(within(list).getByRole("button", { name: "Mark the collection conflict on LN-7 checked" }));
    const dialog = screen.getByRole("dialog", { name: "Mark LN-7 checked?" });
    expect(within(dialog).getByText(collection.message)).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText("What you found (optional)"), "Posted after the report date");
    await user.click(within(dialog).getByRole("button", { name: "Mark checked" }));
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith("/upload-issues/13", "PATCH", { status: "resolved", note: "Posted after the report date" }));
    expect(await screen.findByText("LN-7 marked checked.")).toBeInTheDocument();
  });

  it("filters by status and level", async () => {
    const user = userEvent.setup();
    render(<UploadIssuesPanel branchId={0} />);
    await screen.findByRole("list", { name: "Upload issues" });
    await user.selectOptions(screen.getByLabelText("Issue status"), "ignored");
    await user.selectOptions(screen.getByLabelText("Issue level"), "conflict");
    await waitFor(() => expect(paths().at(-1)).toBe("/upload-issues?status=ignored&level=conflict&page=1&pageSize=15"));
  });
});
