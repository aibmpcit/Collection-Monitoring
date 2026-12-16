import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";
import { buildLoanTemplateWorkbook, LOAN_IMPORT_TEMPLATE, loanRowsFromGrid, mapLoanImportRows, reportDate, normalizeDate, parseMoney, parseWholeNumber } from "./loanImport";

describe("normalizeDate", () => {
  it.each([
    ["2026-01-15", "2026-01-15"],
    ["2026-1-5", "2026-01-05"],
    ["01/15/2026", "2026-01-15"],
    ["15/01/2026", "2026-01-15"],
    ["46037", "2026-01-15"],
    ["", ""],
    ["not a date", ""]
  ])("reads %j as %j", (input, expected) => {
    expect(normalizeDate(input)).toBe(expected);
  });
});

describe("number parsing", () => {
  it("accepts thousands separators and blanks", () => {
    expect(parseMoney("50,000.50")).toBe(50000.5);
    expect(parseMoney("")).toBe(0);
    expect(parseMoney("abc")).toBe(0);
  });

  it("keeps PAR age a non-negative whole number", () => {
    expect(parseWholeNumber("15.9")).toBe(15);
    expect(parseWholeNumber("-3")).toBe(0);
    expect(parseWholeNumber("1,200")).toBe(1200);
  });
});

describe("mapLoanImportRows", () => {
  const row = {
    "Member Code": "CIF-1",
    "Member Name": "Juan Dela Cruz",
    "Loan Acct. No.": "LN-1",
    "Loan Product": "Salary Loan",
    "Release Date": "2026-01-15",
    "Maturity": "01/15/2027",
    "Loan Amount": "50,000",
    "Principal Arears": "2,500",
    "Fines": "120",
    "PAR Age": "15"
  };

  it("matches headers in any case and spelling the importer accepts", () => {
    const [mapped] = mapLoanImportRows([row]);
    expect(mapped).toMatchObject({
      cifKey: "CIF-1", memberName: "Juan Dela Cruz", loanAccountNo: "LN-1", loanType: "Salary Loan",
      dateRelease: "2026-01-15", maturityDate: "2027-01-15", loanAmount: 50000, principalDue: 2500, penaltyDue: 120, parAge: 15
    });
    expect(mapLoanImportRows([{ " LOAN TYPE ": "Salary", "membercode": "C", "releasedate": "2026-01-01", "maturity date": "2026-12-01" }])[0])
      .toMatchObject({ loanType: "Salary", cifKey: "C" });
  });

  it("marks loans overdue from PAR age unless a status column says otherwise", () => {
    expect(mapLoanImportRows([row])[0].status).toBe("overdue");
    expect(mapLoanImportRows([{ ...row, "PAR Age": "0" }])[0].status).toBe("active");
    expect(mapLoanImportRows([{ ...row, Status: "Fully Paid" }])[0].status).toBe("closed");
  });

  it("drops rows missing a member, loan type or dates", () => {
    expect(mapLoanImportRows([{ ...row, "Member Code": "" }])).toHaveLength(0);
    expect(mapLoanImportRows([{ ...row, "Loan Product": "" }])).toHaveLength(0);
    expect(mapLoanImportRows([{ ...row, "Maturity": "" }])).toHaveLength(0);
  });

  it("adds a branch only when one is given (super admin imports)", () => {
    expect(mapLoanImportRows([row])[0]).not.toHaveProperty("branchId");
    expect(mapLoanImportRows([row], 4)[0].branchId).toBe(4);
    expect(mapLoanImportRows([{ ...row, "Branch ID": "9" }], 4)[0].branchId).toBe(9);
  });
});

describe("loan import template", () => {
  it("puts the blank Loans sheet first, with headers the importer reads back", () => {
    const workbook = buildLoanTemplateWorkbook(XLSX);
    expect(workbook.SheetNames).toEqual(["Loans", "Instructions"]);
    const headers = XLSX.utils.sheet_to_json<string[]>(workbook.Sheets.Loans, { header: 1 })[0];
    expect(headers).toEqual(LOAN_IMPORT_TEMPLATE.map(([header]) => header));

    // A row filled in using the template's own examples imports cleanly.
    const example = Object.fromEntries(LOAN_IMPORT_TEMPLATE.map(([header, , value]) => [header, value]));
    expect(mapLoanImportRows([example])[0]).toMatchObject({
      cifKey: "CIF-000123", loanAccountNo: "LN-2026-0001", loanType: "Salary Loan", maturityDate: "2027-01-15", parAge: 15, status: "overdue"
    });
  });
});

describe("loanRowsFromGrid", () => {
  // Shaped like the core system's "Aging of Loans by Portfolio At Risk" report: title block,
  // headings split over two rows, a heading and a total per product, then a grand total.
  const blank = Array(22).fill("");
  const at = (cells: Record<number, unknown>) => blank.map((_, column) => cells[column] ?? "");
  const loan = (name: string, code: string, account: string, product: string, buckets: Record<number, number>) =>
    at({ 0: name, 2: code, 3: account, 4: product, 7: 46206, 8: 46329, 9: 10000, 10: 8000, 13: 0, 14: 500, ...buckets, 21: 8000 });
  const grid = [
    at({ 9: "Barbaza MPC - Culasi Branch" }),
    at({ 9: "Aging of Loans by Portfolio At Risk Per Loan Product - [AllLoans]" }),
    at({ 8: "Date As Of :", 9: "30/09/2026" }),
    at({ 0: "AllLoans" }),
    at({ 7: "Date", 10: "No. of Days", 11: "Loan", 12: "Current", 15: "Past Due (No. of Days)" }),
    ["Member Name", "", "Member Code", "Loan Acct. No.", "Loan Product", "", "", "Release", "Maturity", "Loan Amount", "Loan Balance",
      "Past Dues", "Status", "Due", "Arears", "1 to  30", "31  to 60", "61 to 90", "91 to 180", "181 to 365", "over 365", "Total"],
    at({ 0: "Salary Loan" }),
    // The past due ranges and Total hold the balance at risk; Arears is what is due.
    loan("CRUZ, ANA", "002C00001", "002145000001", "Salary Loan", { 15: 8000 }),
    loan("REYES, BEN", "002C00002", "002145000002", "Salary Loan", { 20: 8000 }),
    at({ 0: "TOTAL  Salary Loan", 9: 20000, 10: 16000, 21: 16000 }),
    at({ 0: "Grand Total :" }),
    at({ 9: 20000, 10: 16000, 21: 16000 })
  ];

  it("finds the headings below the title block and keeps only the loan rows", () => {
    const { rows, rowsInFile } = loanRowsFromGrid(grid, 3);
    expect(rowsInFile).toBe(2);
    expect(rows.map(row => [row.row, row.cifKey, row.loanAccountNo])).toEqual([[10, "002C00001", "002145000001"], [11, "002C00002", "002145000002"]]);
  });

  it("reads the two-row headings, takes the PAR age from the oldest past due range and the total due from the arrears", () => {
    const [ana, ben] = loanRowsFromGrid(grid, 3).rows;
    expect(ana).toMatchObject({ memberName: "CRUZ, ANA", loanType: "Salary Loan", dateRelease: "2026-07-03", maturityDate: "2026-11-03",
      loanAmount: 10000, loanBalance: 8000, principalDue: 500, total: 500, parAge: 1, status: "overdue" });
    expect(ben.parAge).toBe(366);
  });

  it("reads the report date from the title block, day first", () => {
    expect(loanRowsFromGrid(grid, 3).asOf).toBe("2026-09-30");
    expect(reportDate([["", "Date As Of :", "05/09/2026"]])).toBe("2026-09-05");
    expect(reportDate([["Date As Of:", "", 46295]])).toBe("2026-09-30");
    expect(reportDate([["Barbaza MPC"]])).toBe("");
  });

  it("leaves a loan with nothing past due current", () => {
    const current = grid.map((row, index) => index === 7 ? row.map((cell, column) => column >= 14 ? 0 : cell) : row);
    expect(loanRowsFromGrid(current, 3).rows[0]).toMatchObject({ parAge: 0, status: "active", total: 0 });
  });
});
