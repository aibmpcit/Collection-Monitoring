import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { apiRequest } from "../../services/api";
import { mapMasterListRows, MasterListDialog, type MasterListResult } from "./MasterListDialog";

vi.mock("../../services/api", () => ({ apiRequest: vi.fn() }));

const CSV = ["CIF Key,Member Name,Branch,Status", "000123,Juan Dela Cruz,ALT,active", "MC-9,,ALT,"].join("\n");
function csvFile() {
  const buffer = new TextEncoder().encode(CSV).buffer as ArrayBuffer;
  const file = new File([buffer], "members-dec.csv", { type: "text/csv" });
  Object.defineProperty(file, "arrayBuffer", { value: async () => buffer });
  return file;
}

const result = (overrides: Partial<MasterListResult> = {}): MasterListResult => ({
  preview: true, rowsInFile: 2, valid: 1, inserted: 0, renamed: 1, moved: 0, statusChanged: 0, unchanged: 0, errorCount: 1,
  errors: [{ row: 3, cifKey: "MC-9", memberName: "", reason: "Member name is blank" }],
  changes: [{ row: 2, cifKey: "000123", kind: "renamed", from: "Juan D. Cruz", to: "Juan Dela Cruz" }],
  notInList: [{ branchId: 2, branch: "ALT - Altavas", count: 3, examples: ["MC-1", "MC-2", "MC-3"] }],
  ...overrides
});

beforeEach(() => vi.mocked(apiRequest).mockReset());

describe("mapMasterListRows", () => {
  it("reads the template columns and common header spellings, keeping spreadsheet row numbers", () => {
    expect(mapMasterListRows([
      { "CIF KEY": "000123", "Name": "Juan", "Branch Code": "ALT", "Member Status": "Resigned", __row: 4 },
      { "CIF Key": "", "Member Name": "", "Branch": "", __row: 5 }
    ])).toEqual([{ row: 4, cifKey: "000123", memberName: "Juan", branch: "ALT", status: "Resigned" }]);
  });
});

describe("MasterListDialog", () => {
  it("checks the file, shows changes and errors, then saves only after confirming", async () => {
    vi.mocked(apiRequest).mockResolvedValueOnce(result()).mockResolvedValueOnce(result({ preview: false }));
    const onSaved = vi.fn();
    const user = userEvent.setup();
    render(<MasterListDialog onClose={vi.fn()} onSaved={onSaved} />);
    await user.upload(screen.getByLabelText("Master list spreadsheet"), csvFile());
    await user.click(screen.getByRole("button", { name: "Check File" }));

    expect(await screen.findByText(/Ready to save members-dec.csv: 1 of 2 row/)).toBeInTheDocument();
    expect(screen.getByText(/Name: Juan D. Cruz → Juan Dela Cruz/)).toBeInTheDocument();
    expect(screen.getByText(/ALT - Altavas: 3/)).toBeInTheDocument();
    expect(screen.getByText("Row 3 (MC-9): Member name is blank")).toBeInTheDocument();
    const [, , body] = vi.mocked(apiRequest).mock.calls[0] as [string, string, Record<string, unknown>];
    expect(body).toMatchObject({ preview: true, rows: [{ row: 2, cifKey: "000123", memberName: "Juan Dela Cruz", branch: "ALT", status: "active" }, { row: 3, cifKey: "MC-9" }] });
    expect(onSaved).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Save 1 member(s)" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith("Master list saved: 1 member(s) listed, 0 new, 1 row(s) with errors left out."));
    expect((vi.mocked(apiRequest).mock.calls[1][2] as Record<string, unknown>).preview).toBe(false);
  });

  it("can't save when no row is valid", async () => {
    vi.mocked(apiRequest).mockResolvedValueOnce(result({ valid: 0, renamed: 0, changes: [], notInList: [] }));
    const user = userEvent.setup();
    render(<MasterListDialog onClose={vi.fn()} onSaved={vi.fn()} />);
    await user.upload(screen.getByLabelText("Master list spreadsheet"), csvFile());
    await user.click(screen.getByRole("button", { name: "Check File" }));
    expect(await screen.findByRole("button", { name: "Save 0 member(s)" })).toBeDisabled();
    expect(screen.getByText(/No row can be saved/)).toBeInTheDocument();
  });
});
