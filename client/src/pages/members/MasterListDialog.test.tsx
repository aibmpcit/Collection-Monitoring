import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { apiRequest } from "../../services/api";
import { mapMasterListRows, MasterListDialog, readMasterListGrid, type MasterListResult } from "./MasterListDialog";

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
    ])).toEqual([{ row: 4, cifKey: "000123", memberName: "Juan", branch: "ALT", status: "Resigned", lastActivity: "" }]);
  });

  it("reads the savings export: Br, CIF Key, AccountName and LastMoveDate, ignoring its other columns", () => {
    expect(mapMasterListRows([
      { Br: "001", Grp: "A", "AcctNo.": "S-1", AccountName: "CRUZ, JUAN", LastMoveDate: "11/30/2026", ActiveBalance: 500, "CIF Key": "000123", "Savings Number": "SV-1", __row: 2 },
      { Br: "001", AccountName: "REYES, ANA", LastMoveDate: 46356, "CIF Key": "000124", __row: 3 },
      { Br: "002", AccountName: "UY, DAN", LastMoveDate: "soon", "CIF Key": "000125", __row: 4 }
    ])).toEqual([
      { row: 2, cifKey: "000123", memberName: "CRUZ, JUAN", branch: "001", status: "", lastActivity: "2026-11-30" },
      { row: 3, cifKey: "000124", memberName: "REYES, ANA", branch: "001", status: "", lastActivity: "2026-11-30" },
      // Not a date: passed on as written so the server lists the row.
      { row: 4, cifKey: "000125", memberName: "UY, DAN", branch: "002", status: "", lastActivity: "soon" }
    ]);
  });
});

describe("readMasterListGrid", () => {
  const heading = ["Br", "Grp", "AcctNo.", "AccountName", "LastMoveDate", "LastOTCDate", "ActiveBalance", "DrmtBalance", "CIF Key", "", "Savings Number"];
  const account = (name: string, cif: string, last = "09/30/2026") => ["002", "01", "000016", name, last, "11/14/2023", "531.00", "0.00", cif, "", "00201000016"];

  it("skips the savings report's title block and keeps real row numbers", () => {
    const grid = [["BARBAZA MULTI-PURPOSE COOPERATIVE"], [""], ["Culasi, Antique", "", "PrintDate", "11/02/2026"], ["Account Masterlist", "Savings", "Active"],
      heading, [""], account("CRUZ, JUAN", "002000001C00001")];
    // The sheet starts on row 2, so its 7th grid row is spreadsheet row 8.
    expect(readMasterListGrid(grid, 2)).toEqual([{ row: 8, cifKey: "002000001C00001", memberName: "CRUZ, JUAN", branch: "002", status: "", lastActivity: "2026-09-30" }]);
  });

  it("uses the member's own name when one CIF key has several accounts", () => {
    const rows = readMasterListGrid([heading,
      account("REYES, ANA", "C-1"), account("REYES, ANA / REYES, BEN", "C-1"),       // joint account: co-owner after "/"
      account("UY, DAN", "C-2"), account("UY, DAN M.", "C-2"),                       // fuller version of the same name
      account("SY, EVA", "C-3"), account("LIM, FE", "C-3")                           // really different: left for a person to check
    ]);
    expect(rows.map(row => [row.cifKey, row.memberName])).toEqual([
      ["C-1", "REYES, ANA"], ["C-1", "REYES, ANA"], ["C-2", "UY, DAN M."], ["C-2", "UY, DAN M."], ["C-3", "SY, EVA"], ["C-3", "LIM, FE"]
    ]);
  });
});

describe("MasterListDialog", () => {
  it("checks the file as soon as it is chosen, shows changes and errors, then saves only after Save", async () => {
    vi.mocked(apiRequest).mockResolvedValueOnce(result()).mockResolvedValueOnce(result({ preview: false }));
    const onSaved = vi.fn();
    const user = userEvent.setup();
    render(<MasterListDialog onClose={vi.fn()} onSaved={onSaved} />);
    // No Check File button: choosing the file checks it.
    expect(screen.queryByRole("button", { name: "Check File" })).not.toBeInTheDocument();
    await user.upload(screen.getByLabelText("Master list spreadsheet"), csvFile());

    expect(await screen.findByText("1 member will be saved")).toBeInTheDocument();
    expect(screen.getByText(/1 of 2 rows in the file/)).toBeInTheDocument();
    // A short list of changes is open straight away.
    expect(screen.getByText(/Name: Juan D. Cruz → Juan Dela Cruz/)).toBeInTheDocument();
    expect(screen.getByText("1 row with errors, will be left out")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "See rows" }));
    expect(screen.getByText(/Member name is blank/)).toBeInTheDocument();
    expect(screen.getByText("3 members in the system aren't in this list")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "See which" }));
    expect(screen.getByText(/ALT - Altavas: 3/)).toBeInTheDocument();
    const [, , body] = vi.mocked(apiRequest).mock.calls[0] as [string, string, Record<string, unknown>];
    expect(body).toMatchObject({ preview: true, rows: [{ row: 2, cifKey: "000123", memberName: "Juan Dela Cruz", branch: "ALT", status: "active" }, { row: 3, cifKey: "MC-9" }] });
    expect(onSaved).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Save 1 member" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith("Master list saved: 1 member(s) listed, 0 new, 1 row(s) with errors left out."));
    expect((vi.mocked(apiRequest).mock.calls[1][2] as Record<string, unknown>).preview).toBe(false);
    expect(screen.getByText("1 member saved")).toBeInTheDocument();
  });

  it("can't save when no row is valid", async () => {
    vi.mocked(apiRequest).mockResolvedValueOnce(result({ valid: 0, renamed: 0, changes: [], notInList: [] }));
    const user = userEvent.setup();
    render(<MasterListDialog onClose={vi.fn()} onSaved={vi.fn()} />);
    await user.upload(screen.getByLabelText("Master list spreadsheet"), csvFile());
    expect(await screen.findByRole("button", { name: "Save 0 members" })).toBeDisabled();
    expect(screen.getByText(/No row can be saved/)).toBeInTheDocument();
  });
});
