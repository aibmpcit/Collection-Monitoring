import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { apiRequest } from "../../services/api";
import { LoanImportDialog, runCounts, type LoanImportResult } from "./LoanImportDialog";
import { mapAllLoanImportRows, splitLoanImportRows } from "./loanImport";

vi.mock("../../services/api", () => ({ apiRequest: vi.fn() }));

const CSV = [
  "Member Code,Member Name,Loan Acct. No.,Loan Product,Release Date,Maturity,PAR Age,Personal Visit,Demand Letter",
  "000123,Ana Cruz,0012345,Salary,01/15/2026,01/15/2027,15,Visited member,",
  ",Missing Code,LN-9,Salary,01/15/2026,01/15/2027,0,,",
  "000456,Ben Reyes,LN-2,Salary,01/15/2026,01/15/2027,0,,Sent letter"
].join("\n");

function csvFile() {
  const buffer = new TextEncoder().encode(CSV).buffer as ArrayBuffer;
  const file = new File([buffer], "altavas-oct15.csv", { type: "text/csv" });
  Object.defineProperty(file, "arrayBuffer", { value: async () => buffer });
  return file;
}

const result = (overrides: Partial<LoanImportResult> = {}): LoanImportResult => ({
  preview: true, closeMissing: false, inserted: 1, updated: 1, reopened: 0, closed: 0, notInFile: 1, openBefore: 10, skipped: 0, skippedRows: [],
  closedLoans: [{ loanAccountNo: "LN-OLD", memberName: "Old Member" }], remarksImported: 2, remarksDuplicate: 0, remarksInFile: 2, remarksNote: "",
  held: 1,
  validation: {
    masterListActive: true, ready: 2, errors: 1, conflicts: 0, warnings: 0, fileIssues: [],
    rows: [{ row: 3, loanAccountNo: "LN-9", cifKey: "", memberName: "Missing Code", masterName: "", level: "error",
      issues: [{ code: "MISSING_MEMBER_CODE", level: "error", message: "Member code is blank" }] }]
  },
  ...overrides
});

const branches = [{ id: 2, code: "BR-2", name: "North", address: "" }];

beforeEach(() => vi.mocked(apiRequest).mockReset());

describe("splitLoanImportRows", () => {
  it("reads action taken columns and explains dropped rows with their spreadsheet row", () => {
    const { rows, dropped } = splitLoanImportRows([
      { "Member Code": "C1", "Loan Product": "Salary", "Release Date": "2026-01-01", "Maturity": "2026-12-01", "Personal Visit": "Visited", "Atty’s Final Demand": "Served", __row: 2 },
      { "Member Code": "", "Loan Acct. No.": "LN-9", "Loan Product": "", "Release Date": "", "Maturity": "2026-12-01", __row: 5 }
    ]);
    expect(rows[0]).toMatchObject({ row: 2, remarks: [{ category: "personal_visit", description: "Visited" }, { category: "atty_s_final_demand", description: "Served" }] });
    expect(dropped).toEqual([{ row: 5, loanAccountNo: "LN-9", cifKey: "", reason: "Missing or invalid member code, loan product, release date" }]);
  });
});

describe("mapAllLoanImportRows", () => {
  it("keeps every row and names amount cells that are not numbers", () => {
    const rows = mapAllLoanImportRows([
      { "Member Code": "", "Loan Acct. No.": "LN-9", "Loan Balance": "N/A", "Total": "1,250.50", "PAR Age": "#REF!", __row: 5 }
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ row: 5, loanAccountNo: "LN-9", total: 1250.5, invalidFields: ["Loan Balance", "PAR Age"] });
    expect(mapAllLoanImportRows([{ "Member Code": "C1", "Loan Balance": "" }])[0]).not.toHaveProperty("invalidFields");
  });
});

describe("LoanImportDialog", () => {
  it("shows the branch's upload history with what each upload changed", async () => {
    vi.mocked(apiRequest).mockResolvedValueOnce([
      { id: 2, uploadedAt: "2026-12-14T08:00:00", uploadedBy: "mgr", fileName: "PAR week 2.xls", branch: "BR-2 - North", inserted: 1, updated: 2242, changed: 312, closed: 4, skipped: 3 },
      { id: 1, uploadedAt: "2026-12-07T08:00:00", uploadedBy: "mgr", fileName: "PAR week 1.xls", branch: "BR-2 - North", inserted: 0, updated: 2240, changed: null, closed: 0, skipped: 0 }
    ]);
    const user = userEvent.setup();
    render(<LoanImportDialog isSuperAdmin branches={branches} importBranchId={2} setImportBranchId={vi.fn()} branchError=""
      onClose={vi.fn()} onImported={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Upload history" }));
    expect(vi.mocked(apiRequest)).toHaveBeenCalledWith("/loans/imports?limit=10&branchId=2");
    const list = await screen.findByRole("list", { name: "Recent uploads" });
    expect(list).toHaveTextContent("1 new · 312 changed · 1,930 unchanged · 4 to Settled Accounts · 3 held");
    // Older uploads were not compared, so they keep "updated".
    expect(list).toHaveTextContent("0 new · 2,240 updated");
    expect(screen.getByRole("heading", { name: "Upload history · North" })).toBeInTheDocument();
  });

  it("tells changed loans from unchanged ones and offers the changed ones as a download", async () => {
    vi.mocked(apiRequest).mockResolvedValueOnce(result({
      inserted: 0, updated: 2, changed: 1, unchanged: 1,
      changedLoans: [{ loanAccountNo: "LN-2", memberName: "Ben Reyes", changes: [{ field: "PAR age", before: 0, after: 7 }] }]
    }));
    const user = userEvent.setup();
    render(<LoanImportDialog isSuperAdmin branches={branches} importBranchId={2} setImportBranchId={vi.fn()} branchError=""
      onClose={vi.fn()} onImported={vi.fn()} />);
    await user.upload(screen.getByLabelText("Loan spreadsheet"), csvFile());
    expect(await screen.findByText("0 new · 1 changed · 1 unchanged")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Changed loans" })).toBeInTheDocument();
  });

  it("offers the rows with a note as their own download when no row is held", async () => {
    vi.mocked(apiRequest).mockResolvedValueOnce(result({
      inserted: 0, updated: 2, changed: 0, unchanged: 2, changedLoans: [], held: 0,
      validation: { masterListActive: true, ready: 2, errors: 0, conflicts: 0, warnings: 1, fileIssues: [],
        rows: [{ row: 2, loanAccountNo: "LN-1", cifKey: "MC-1", memberName: "Ana", masterName: "Ana", level: "warning",
          issues: [{ code: "ZERO_BALANCE", level: "warning", message: "Balance is zero" }] }] }
    }));
    const user = userEvent.setup();
    render(<LoanImportDialog isSuperAdmin branches={branches} importBranchId={2} setImportBranchId={vi.fn()} branchError=""
      onClose={vi.fn()} onImported={vi.fn()} />);
    await user.upload(screen.getByLabelText("Loan spreadsheet"), csvFile());
    expect(await screen.findByText(/1 row has a note./)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Rows with notes" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Changed loans" })).not.toBeInTheDocument();
  });

  it("says so when every loan matches what is saved", async () => {
    vi.mocked(apiRequest).mockResolvedValueOnce(result({ inserted: 0, updated: 2, changed: 0, unchanged: 2, changedLoans: [] }));
    const user = userEvent.setup();
    render(<LoanImportDialog isSuperAdmin branches={branches} importBranchId={2} setImportBranchId={vi.fn()} branchError=""
      onClose={vi.fn()} onImported={vi.fn()} />);
    await user.upload(screen.getByLabelText("Loan spreadsheet"), csvFile());
    expect(await screen.findByText("0 new · 0 changed · 2 unchanged")).toBeInTheDocument();
    expect(screen.getByText(/Every loan matches what is already saved/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Changed loans" })).not.toBeInTheDocument();
  });

  it("checks the file as soon as it is chosen, shows one plain review, and saves only after Import", async () => {
    vi.mocked(apiRequest)
      .mockResolvedValueOnce(result({ closeMissing: true, closed: 1 }))
      .mockResolvedValueOnce(result())
      .mockResolvedValueOnce(result({ closeMissing: true, closed: 1 }))
      .mockResolvedValueOnce(result({ preview: false, closeMissing: true, closed: 1 }));
    const onImported = vi.fn();
    const onReviewIssues = vi.fn();
    const user = userEvent.setup();
    render(<LoanImportDialog isSuperAdmin branches={branches} importBranchId={2} setImportBranchId={vi.fn()} branchError=""
      onClose={vi.fn()} onImported={onImported} onReviewIssues={onReviewIssues} />);

    // No Check File button: choosing the file checks it.
    expect(screen.queryByRole("button", { name: "Check File" })).not.toBeInTheDocument();
    await user.upload(screen.getByLabelText("Loan spreadsheet"), csvFile());

    expect(await screen.findByText("2 loans will be imported")).toBeInTheDocument();
    expect(screen.getByText(/altavas-oct15.csv into North/)).toBeInTheDocument();
    expect(screen.getByText("1 new · 1 updated")).toBeInTheDocument();
    // By default, loans missing from the updated list move to Settled Accounts.
    expect(screen.getByText(/1 loan isn't in this file → move to Settled Accounts/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "See the loan" }));
    expect(screen.getByText(/LN-OLD · Old Member/)).toBeInTheDocument();
    expect(screen.getByText(/2 actions taken will be added/)).toBeInTheDocument();
    // The server's checks: one row held, listed with its reason when opened.
    expect(screen.getByText("1 row held for checking, not imported")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "See rows" }));
    expect(screen.getByText("Member code is blank")).toBeInTheDocument();

    const [, , previewBody] = vi.mocked(apiRequest).mock.calls[0] as [string, string, Record<string, unknown>];
    expect(previewBody).toMatchObject({ preview: true, closeMissing: true, branchId: 2, fileName: "altavas-oct15.csv", rowsInFile: 3 });
    const sent = previewBody.rows as Array<Record<string, unknown>>;
    // Every row is sent, including the one with no member code, so the server can hold and list it.
    expect(sent).toHaveLength(3);
    expect(sent[0]).toMatchObject({ cifKey: "000123", loanAccountNo: "0012345", row: 2, remarks: [{ category: "personal_visit", description: "Visited member" }] });
    expect(sent[1]).toMatchObject({ cifKey: "", row: 3 });
    expect(sent[2]).toMatchObject({ row: 4, remarks: [{ category: "demand_letter", description: "Sent letter" }] });
    expect(onImported).not.toHaveBeenCalled();

    // Turning the switch off (partial file) checks again with missing loans kept open; on restores it.
    const option = screen.getByRole("switch", { name: /Move loans that are not in this file to Settled Accounts/ });
    await user.click(option);
    expect(await screen.findByText(/1 open loan isn't in this file and will stay open/)).toBeInTheDocument();
    expect((vi.mocked(apiRequest).mock.calls[1][2] as Record<string, unknown>)).toMatchObject({ preview: true, closeMissing: false });
    await user.click(option);
    expect(await screen.findByText(/1 loan isn't in this file → move to Settled Accounts/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Import 2 loans" }));
    await waitFor(() => expect(onImported).toHaveBeenCalledWith("Import complete: 1 new, 1 updated, 1 moved to Settled Accounts, 2 actions taken imported, 1 held in Upload issues."));
    expect((vi.mocked(apiRequest).mock.calls[3][2] as Record<string, unknown>)).toMatchObject({ preview: false, closeMissing: true });
    expect(screen.getByText("2 loans imported")).toBeInTheDocument();
    expect(screen.getByText(/1 moved to Settled Accounts/)).toBeInTheDocument();
    // Done goes straight to the rows that were held.
    await user.click(screen.getByRole("button", { name: "Review 1 held row" }));
    expect(onReviewIssues).toHaveBeenCalled();
  });

  it("warns before closing an unusually large share of the branch", async () => {
    vi.mocked(apiRequest).mockResolvedValueOnce(result({ closeMissing: true, closed: 6, notInFile: 6, openBefore: 10, remarksImported: 0, remarksNote: "Actions taken for this branch were already imported on 2026-10-01 by admin; action taken columns were ignored." }));
    const user = userEvent.setup();
    render(<LoanImportDialog isSuperAdmin={false} branches={[]} importBranchId={0} setImportBranchId={vi.fn()} branchError="" onClose={vi.fn()} onImported={vi.fn()} />);
    await user.upload(screen.getByLabelText("Loan spreadsheet"), csvFile());
    expect(await screen.findByRole("alert")).toHaveTextContent("This would move 6 of 10 open loans (60%) to Settled Accounts");
    expect(screen.getByText(/already imported on 2026-10-01/)).toBeInTheDocument();
    expect((vi.mocked(apiRequest).mock.calls[0][2] as Record<string, unknown>)).not.toHaveProperty("branchId");
  });

  it("says when the file looks like another branch's list and can switch to it", async () => {
    const guess = { branchId: 3, label: "BR-3 - South", name: "South", matches: 3, accounts: 3 };
    vi.mocked(apiRequest)
      .mockResolvedValueOnce(result({ closeMissing: true, closed: 1, branchGuess: guess }))
      .mockResolvedValueOnce(result({ closeMissing: true, closed: 0, notInFile: 0 }));
    const setImportBranchId = vi.fn();
    const user = userEvent.setup();
    render(<LoanImportDialog isSuperAdmin branches={[...branches, { id: 3, code: "BR-3", name: "South", address: "" }]} importBranchId={2}
      setImportBranchId={setImportBranchId} branchError="" onClose={vi.fn()} onImported={vi.fn()} />);
    await user.upload(screen.getByLabelText("Loan spreadsheet"), csvFile());
    expect(await screen.findByRole("alert")).toHaveTextContent("This looks like South's list, not North's");
    await user.click(screen.getByRole("button", { name: "Import into South instead" }));
    expect(setImportBranchId).toHaveBeenCalledWith(3);
    await waitFor(() => expect((vi.mocked(apiRequest).mock.calls[1][2] as Record<string, unknown>)).toMatchObject({ preview: true, branchId: 3 }));
  });

  it("points to Members when rows wait because their member is not in Members yet", async () => {
    const noMember = result({ held: 1, validation: { masterListActive: false, ready: 2, errors: 1, conflicts: 0, warnings: 0, fileIssues: [],
      rows: [{ row: 4, loanAccountNo: "LN-2", cifKey: "000456", memberName: "Ben Reyes", masterName: "", level: "error",
        issues: [{ code: "MEMBER_NOT_FOUND", level: "error", message: "Member 000456 is not in Members yet. Add the member first, then retry this row." }] }] } });
    vi.mocked(apiRequest).mockResolvedValueOnce(noMember).mockResolvedValueOnce({ ...noMember, preview: false });
    const onUpdateMasterList = vi.fn();
    const user = userEvent.setup();
    render(<LoanImportDialog isSuperAdmin branches={branches} importBranchId={2} setImportBranchId={vi.fn()} branchError=""
      onClose={vi.fn()} onImported={vi.fn()} onReviewIssues={vi.fn()} onUpdateMasterList={onUpdateMasterList} />);
    await user.upload(screen.getByLabelText("Loan spreadsheet"), csvFile());
    expect(await screen.findByText(/Most are members who are not in Members yet/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^Import 2 loans$/ }));
    expect(await screen.findByText("1 of them are members who are not in Members yet. Add them with Add Member, then retry.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Add members" }));
    expect(onUpdateMasterList).toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Update master list" })).not.toBeInTheDocument();
  });

  it("says when an upload is the branch's first, which adds its members", async () => {
    vi.mocked(apiRequest).mockResolvedValueOnce(result({ firstUpload: true, membersAdded: 2 })).mockResolvedValueOnce(result({ preview: false, firstUpload: true, membersAdded: 2 }));
    const user = userEvent.setup();
    render(<LoanImportDialog isSuperAdmin branches={branches} importBranchId={2} setImportBranchId={vi.fn()} branchError="" onClose={vi.fn()} onImported={vi.fn()} />);
    await user.upload(screen.getByLabelText("Loan spreadsheet"), csvFile());
    expect(await screen.findByText("First upload for North: 2 members will be added")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^Import 2 loans$/ }));
    expect(await screen.findByText(/^2 members added · /)).toBeInTheDocument();
  });

  it("says which updated loans don't match what collectors recorded, and links to them", async () => {
    vi.mocked(apiRequest).mockResolvedValueOnce(result({ held: 0, collectionConflicts: 2 }))
      .mockResolvedValueOnce(result({ preview: false, held: 0, collectionConflicts: 2 }));
    const onReviewIssues = vi.fn();
    const user = userEvent.setup();
    render(<LoanImportDialog isSuperAdmin branches={branches} importBranchId={2} setImportBranchId={vi.fn()} branchError="" onClose={vi.fn()}
      onImported={vi.fn()} onReviewIssues={onReviewIssues} />);
    await user.upload(screen.getByLabelText("Loan spreadsheet"), csvFile());
    expect(await screen.findByText("2 loans don't match what collectors recorded")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^Import 2 loans$/ }));
    expect(await screen.findByText("2 collection conflicts to check in Upload Issues")).toBeInTheDocument();
    // The fixture also has a held row: one button opens Upload Issues for both.
    await user.click(screen.getByRole("button", { name: /^Review / }));
    expect(onReviewIssues).toHaveBeenCalled();
  });
});

describe("runCounts", () => {
  it("leaves out settled and held when there are none", () => {
    expect(runCounts({ id: 1, uploadedAt: "", uploadedBy: "", fileName: "", branch: "", inserted: 0, updated: 5, changed: 0, closed: 0, skipped: 0 }))
      .toBe("0 new · 0 changed · 5 unchanged");
    expect(runCounts({ id: 2, uploadedAt: "", uploadedBy: "", fileName: "", branch: "", inserted: 3, updated: 0, changed: 0, closed: 0, skipped: 0 })).toBe("3 new");
  });
});
