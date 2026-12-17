import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { apiRequest } from "../services/api";
import { DashboardPage } from "./DashboardPage";
import { LoansPage } from "./LoansPage";
import { OverdueReportPage } from "./OverdueReportPage";

vi.mock("../services/api", () => ({ apiRequest: vi.fn(), apiDownload: vi.fn() }));
const writeFile = vi.hoisted(() => vi.fn());
vi.mock("xlsx", async () => ({ ...await vi.importActual<typeof import("xlsx")>("xlsx"), writeFile }));
vi.mock("../context/AuthContext", () => ({
  useAuth: () => ({ user: { id: 3, username: "manager", role: "branch_admin", branchId: 2, permissions: {} } })
}));

const loan = (id: number) => ({
  id, borrowerId: id, branchId: 2, cifKey: `CIF-${id}`, memberName: `Member ${id}`, contactInfo: "", address: "",
  loanAccountNo: `LN-${id}`, loanType: "Salary", dateRelease: "2026-01-01", maturityDate: "2026-12-01", loanAmount: 1000,
  loanBalance: 500, principalDue: 100, penaltyDue: 0, interest: 10, otherCharges: 0, total: 110, parAge: 0, status: "active",
  notes: "", importedAt: "2026-10-01T09:00:00", latestRemarks: [], actionStatus: id === 101 ? "partial" : null
});

const requests = () => vi.mocked(apiRequest).mock.calls.map(([path]) => String(path));
// Loan Records page requests (not the one-row count for the summary line, which asks for pageSize=1).
const loanPageRequests = () => requests().filter(path => path.startsWith("/loans?") && path.includes("page=") && !path.endsWith("pageSize=1"));

beforeEach(() => {
  vi.mocked(apiRequest).mockReset();
  vi.mocked(apiRequest).mockImplementation(async (path: string) => {
    if (path.startsWith("/loans?") && path.includes("idsOnly=true")) return { ids: [1, 2, 3] };
    if (path.startsWith("/loans?")) {
      const page = Number(new URLSearchParams(path.split("?")[1]).get("page"));
      return { items: [loan(page * 100 + 1)], total: 40, page, pageSize: 15, loanTypes: ["Salary"], latestImportedAt: "2026-10-01T09:00:00" };
    }
    if (path.startsWith("/payments?") && path.includes("sort=recent")) {
      return { items: [{ id: 1, paymentId: "PAY-000001", loanId: 1, loanAccountNo: "LN-1", memberName: "Payer One", amount: 300, collectedAt: "2026-10-14 09:00:00" }], total: 1, page: 1, pageSize: 7 };
    }
    if (path.startsWith("/payments?")) return { items: [], total: 0, page: 1, pageSize: 15 };
    if (path.startsWith("/loans/remarked?")) return { items: [], total: 0, page: 1, pageSize: 15 };
    if (path.startsWith("/loans/due-soon?")) {
      const page = Number(new URLSearchParams(path.split("?")[1]).get("page"));
      return { items: [{ ...loan(page), daysUntilDue: page, outstanding: 110 }], total: 12, page, pageSize: 8 };
    }
    if (path === "/reports/overdue") return [];
    if (path === "/dashboard/metrics") return { totalPortfolio: 5000, totalOverdue: 1200, collectionsToday: 300, activeLoans: 6, overdueLoans: 2 };
    if (path.startsWith("/reports/summary?")) {
      return { summary: { collected: 300, payments: 1, remarks: 2, membersFollowedUp: 2 },
        byCollector: [{ userId: 7, username: "ana", role: "staff", amount: 300, payments: 1, members: 1 }], byDay: [] };
    }
    if (path === "/analytics/overview") return { overdueRate: 25, collectionEfficiency: 50, activeLoans: 8 };
    return [];
  });
});

describe("Collections page", () => {
  it("asks the server for one page of loans instead of the whole list", async () => {
    render(<MemoryRouter><LoansPage /></MemoryRouter>);
    expect((await screen.findAllByText("Member 101")).length).toBeGreaterThan(0);
    expect(loanPageRequests()[0]).toBe("/loans?page=1&pageSize=15");
    expect(requests()).not.toContain("/loans");
    expect(requests()).not.toContain("/payments");
    expect(screen.getAllByText("Showing 1-15 of 40").length).toBeGreaterThan(0);
  });

  it("pages, searches and filters on the server", async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><LoansPage /></MemoryRouter>);
    await screen.findAllByText("Member 101");

    await user.click(screen.getAllByRole("button", { name: "Next" })[0]);
    expect((await screen.findAllByText("Member 201")).length).toBeGreaterThan(0);
    expect(loanPageRequests()).toContain("/loans?page=2&pageSize=15");

    await user.type(screen.getByPlaceholderText("Search loan records"), "ana");
    await waitFor(() => expect(loanPageRequests().some(path => path.includes("search=ana") && path.includes("page=1"))).toBe(true));
    // Typing is debounced: no request is sent for the partial words.
    expect(loanPageRequests().some(path => path.includes("search=a&") || path.includes("search=an&"))).toBe(false);

    await user.click(screen.getByRole("button", { name: "Filters" }));
    const panel = screen.getByRole("dialog", { name: "Filters" });
    await user.click(within(panel).getByRole("button", { name: "PAR 31-60" }));
    expect(screen.getByRole("button", { name: "Filters (1 active)" })).toBeInTheDocument();
    await user.click(within(panel).getByRole("button", { name: "No action in the last 30 days" }));
    await user.click(within(panel).getByRole("button", { name: /^Show/ }));
    expect(screen.queryByRole("dialog", { name: "Filters" })).not.toBeInTheDocument();
    // Sort is its own menu, not a filter.
    await user.click(screen.getByRole("button", { name: "Sort by: Member name" }));
    await user.click(screen.getByRole("menuitemradio", { name: "Highest PAR age" }));
    await waitFor(() => expect(loanPageRequests().some(path => path.includes("followUp=stale") && path.includes("sort=par") && path.includes("parAge=31-60"))).toBe(true));
    expect(screen.getByRole("button", { name: "Filters (2 active)" })).toBeInTheDocument();
    // The filters that are on show as chips; one can be removed, or all cleared (the sort stays).
    const on = screen.getByRole("group", { name: "Filters on" });
    expect(within(on).getByText("PAR 31-60")).toBeInTheDocument();
    await user.click(within(on).getByRole("button", { name: "Clear all" }));
    await waitFor(() => expect(loanPageRequests().at(-1)).not.toMatch(/followUp|parAge/));
    expect(loanPageRequests().at(-1)).toContain("sort=par");
    await waitFor(() => expect(loanPageRequests().some(path => path.includes("parAge=31-60"))).toBe(true));
  });

  it("selects every matching loan across pages for bulk delete", async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><LoansPage /></MemoryRouter>);
    await screen.findAllByText("Member 101");
    // The selection bar (Select All Results, Delete Selected) appears once a row is ticked.
    expect(screen.queryByRole("button", { name: "Select All Results" })).not.toBeInTheDocument();
    await user.click(screen.getAllByRole("checkbox", { name: "Select loan LN-101" })[0]);
    await user.click(screen.getByRole("button", { name: "Select All Results" }));
    expect(await screen.findByRole("button", { name: "Delete Selected (3)" })).toBeEnabled();
    expect(requests()).toContain("/loans?idsOnly=true");
  });
});

describe("Collections loan status", () => {
  it("shows each loan's latest payment status and filters by it on the server", async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><LoansPage /></MemoryRouter>);
    await screen.findAllByText("Member 101");
    expect(screen.getAllByText("Partially Paid").length).toBeGreaterThan(0);
    await user.click(screen.getByRole("button", { name: "Filters" }));
    const panel = screen.getByRole("dialog", { name: "Filters" });
    await user.click(within(panel).getByRole("button", { name: "No payment yet" }));
    await waitFor(() => expect(loanPageRequests().some(path => path.includes("actionStatus=none") && path.includes("page=1"))).toBe(true));
    await user.click(within(panel).getByRole("button", { name: "Settled" }));
    await waitFor(() => expect(loanPageRequests().some(path => path.includes("actionStatus=settled"))).toBe(true));
  });
});

describe("Collections row actions", () => {
  it("offers Update (payment and status) from the row menu", async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><LoansPage /></MemoryRouter>);
    await screen.findAllByText("Member 101");
    await user.click(screen.getByRole("button", { name: "Open actions for loan LN-101" }));
    await user.click(screen.getByRole("button", { name: "Update" }));
    expect(await screen.findByRole("heading", { name: "Update" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: /Payment Type/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add current location" })).toBeInTheDocument();
  });
});

describe("Collections settled accounts tab", () => {
  it("shows settled accounts in their own tab", async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><LoansPage /></MemoryRouter>);
    await screen.findAllByText("Member 101");
    await user.click(screen.getByRole("tab", { name: "Settled Accounts" }));
    expect(screen.getByRole("tab", { name: "Settled Accounts" })).toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(requests()).toContain("/loans?settled=true&page=1&pageSize=15"));
    expect(await screen.findByRole("list", { name: "Settled accounts" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Filters" }));
    // Pick dates: From/To appear and are sent as whole days.
    const panel = screen.getByRole("dialog", { name: "Filters" });
    await user.click(within(panel).getByRole("button", { name: "Pick dates" }));
    fireEvent.change(screen.getByLabelText("Settled from"), { target: { value: "2026-09-01" } });
    fireEvent.change(screen.getByLabelText("Settled to"), { target: { value: "2026-09-15" } });
    await user.click(within(panel).getByRole("button", { name: /^Show/ }));
    await user.click(screen.getByRole("button", { name: /^Sort by/ }));
    await user.click(screen.getByRole("menuitemradio", { name: "Highest total due" }));
    await waitFor(() => expect(requests().some(path => path.includes("settled=true") && path.includes("dateFrom=2026-09-01")
      && path.includes("dateTo=2026-09-15") && path.includes("sort=total"))).toBe(true));
  });
});

describe("Collections tab filters", () => {
  it("filters payments and actions taken from their Filters panels", async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><LoansPage /></MemoryRouter>);
    await screen.findAllByText("Member 101");

    await user.click(screen.getByRole("tab", { name: "Payments" }));
    await user.click(screen.getByRole("button", { name: "Filters" }));
    const panel = screen.getByRole("dialog", { name: "Filters" });
    await user.click(within(panel).getByRole("button", { name: "Settled" }));
    // This month is sent as its first and last day.
    const now = new Date();
    const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
    const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    await user.click(within(panel).getByRole("button", { name: "This month" }));
    await waitFor(() => expect(requests().some(path => path.startsWith("/payments?") && path.includes("paymentStatus=settled")
      && path.includes(`dateFrom=${month}-01`) && path.includes(`dateTo=${month}-${lastDay}`) && path.includes("page=1"))).toBe(true));
    expect(screen.getByRole("button", { name: "Filters (2 active)" })).toBeInTheDocument();
    await user.click(within(panel).getByRole("button", { name: /^Show/ }));

    await user.click(screen.getByRole("tab", { name: "Actions Taken" }));
    await user.click(screen.getByRole("button", { name: "Filters" }));
    await user.selectOptions(screen.getByLabelText("Filter by category"), "visited");
    await waitFor(() => expect(requests().some(path => path.startsWith("/loans/remarked?") && path.includes("category=visited"))).toBe(true));
  });
});

describe("Due Monitoring page", () => {
  it("pages upcoming accounts on the server", async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><OverdueReportPage /></MemoryRouter>);
    expect((await screen.findAllByText("Member 1")).length).toBeGreaterThan(0);
    expect(requests()).toContain("/loans/due-soon?page=1&pageSize=8");
    expect(screen.getByText("12 upcoming account(s)")).toBeInTheDocument();
    const nextButtons = screen.getAllByRole("button", { name: "Next" });
    await user.click(nextButtons[nextButtons.length - 1]);
    expect((await screen.findAllByText("Member 2")).length).toBeGreaterThan(0);
    expect(requests()).toContain("/loans/due-soon?page=2&pageSize=8");
    expect(requests()).not.toContain("/loans");
  });
});

describe("Dashboard", () => {
  it("shows admins today's numbers, who collected and the most overdue accounts", async () => {
    render(<MemoryRouter><DashboardPage /></MemoryRouter>);
    expect(screen.getByRole("heading", { level: 1, name: "Dashboard" })).toBeInTheDocument();
    // Branch admins see who collected today instead of the per-branch table.
    expect(await screen.findByRole("heading", { name: "Collectors today" })).toBeInTheDocument();
    expect(await screen.findByText("ana")).toBeInTheDocument();
    expect(screen.getAllByText(/300\.00/).length).toBeGreaterThan(0);
    expect(screen.getByText(/1,200\.00/)).toBeInTheDocument();
    expect(requests()).toContain("/dashboard/metrics");
    expect(requests()).toContain("/dashboard/branches");
    expect(requests().some(path => path.startsWith("/loans?page=1&pageSize=25&sort=par"))).toBe(true);
    // Only small pages are asked for, never whole lists.
    expect(requests()).not.toContain("/loans");
    expect(requests()).not.toContain("/payments");
  });
});

describe("Collections exports", () => {
  it("lets a manager export the filtered loan records to Excel", async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><LoansPage /></MemoryRouter>);
    await screen.findAllByText("Member 101");
    await user.click(screen.getByRole("button", { name: "Filters" }));
    const panel = screen.getByRole("dialog", { name: "Filters" });
    await user.click(within(panel).getByRole("button", { name: "PAR 31-60" }));
    await user.click(within(panel).getByRole("button", { name: /^Show/ }));

    await user.click(screen.getByRole("button", { name: "Export loan records" }));
    await user.click(screen.getByRole("button", { name: /Excel/ }));
    await waitFor(() => expect(writeFile).toHaveBeenCalled());
    const exportRequest = requests().find(path => path.includes("pageSize=200"))!;
    expect(exportRequest).toContain("parAge=31-60");
    expect(exportRequest).toContain("page=1");
    // 40 matching loans fit on the first page of 200, so one request is enough.
    expect(requests().filter(path => path.includes("pageSize=200"))).toHaveLength(1);
    const [, fileName] = writeFile.mock.calls[0];
    expect(fileName).toMatch(/^loan-records-.*[.]xlsx$/);
    expect(await screen.findByText(/Exported 1 loan records/)).toBeInTheDocument();
  });
});
