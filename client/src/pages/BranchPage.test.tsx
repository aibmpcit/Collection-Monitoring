import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { apiRequest } from "../services/api";
import { BranchPage } from "./BranchPage";

vi.mock("../services/api", () => ({ apiRequest: vi.fn(), apiDownload: vi.fn(), apiBlobUrl: vi.fn() }));
vi.mock("../context/AuthContext", () => ({
  useAuth: () => ({ user: { id: 9, username: "rhea", role: "las", branchId: 2, permissions: {} } })
}));

const payment = (id: number, memberName: string, amount: number, collectedBy: string) => ({
  id, paymentId: `PAY-${id}`, loanId: id + 100, loanAccountNo: `LN-${id}`, cifKey: "", memberName, amount,
  orNo: `0045${id}`, paymentStatus: "partial", collectedBy, collectedAt: "2026-12-08T10:42:00"
});

beforeEach(() => {
  vi.mocked(apiRequest).mockReset().mockImplementation(async (path: string) => {
    if (path.startsWith("/payments?")) {
      return { items: [payment(1, "Ana Reyes", 2000, "justine"), payment(2, "Liza Mendoza", 1460, "rhea")],
        total: 14, page: 1, pageSize: 20, amountTotal: 42300 };
    }
    if (path.startsWith("/loans/remarked?")) {
      return { items: [{ id: 5, kind: "loan_remark", loan_id: 205, member_id: 1, member_name: "Maria Santos", category: "promised_to_pay",
        remark: "Will pay Friday", collector_name: "justine", occurred_at: "2026-12-08T11:05:00", recentRemarks: [] }], total: 1, page: 1, pageSize: 20 };
    }
    if (path.startsWith("/loans?")) {
      return { items: [{ id: 7, memberName: "Jose Bautista", loanAccountNo: "LN-7", loanType: "Salary Loan", loanBalance: 0,
        closedAt: "2026-12-06T09:00:00", cifKey: "", contactInfo: "", address: "", importedAt: "", latestRemarks: [] }],
        total: 1, page: 1, pageSize: 20, loanTypes: [], latestImportedAt: "", lastImport: null };
    }
    return [];
  });
});

const renderPage = (url = "/branch") => render(<MemoryRouter initialEntries={[url]}><BranchPage /></MemoryRouter>);
const paths = () => vi.mocked(apiRequest).mock.calls.map(([path]) => String(path));

describe("Branch (LAS)", () => {
  it("opens on today's payments, newest first, with the branch total and who recorded each", async () => {
    renderPage();
    expect(await screen.findByText("Ana Reyes")).toBeInTheDocument();
    const call = paths().find(path => path.startsWith("/payments?"))!;
    expect(call).toContain("sort=recent");
    expect(call).toContain("dateFrom=");
    const total = screen.getByRole("region", { name: "Total" });
    await waitFor(() => expect(total).toHaveTextContent("42,300.00"));
    expect(total).toHaveTextContent("14 payments");
    expect(screen.getByText("by justine")).toBeInTheDocument();
    expect(screen.getByText("by rhea (you)")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Ana Reyes/ })).toHaveAttribute("href", "/loan-details/101?from=branch&branchTab=payments&tab=payments");
  });

  it("switches to actions taken with one tap", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Ana Reyes");
    await user.click(screen.getByRole("tab", { name: "Actions" }));
    expect(await screen.findByText("Maria Santos")).toBeInTheDocument();
    expect(paths().some(path => path.startsWith("/loans/remarked?") && path.includes("sort=recent"))).toBe(true);
    expect(screen.getByText("Promised to Pay")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Total" })).toHaveTextContent("Members with actions taken today");
  });

  it("lists settled accounts for the last 7 days by default", async () => {
    renderPage("/branch?tab=settled");
    expect(await screen.findByText("Jose Bautista")).toBeInTheDocument();
    expect(paths().some(path => path.startsWith("/loans?") && path.includes("settled=true"))).toBe(true);
    expect(screen.getByRole("button", { name: "7 days" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("region", { name: "Total" })).toHaveTextContent("Accounts settled in the last 7 days");
  });
});
