import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { apiRequest } from "../services/api";
import { LoanDetailsPage } from "./LoanDetailsPage";

vi.mock("../services/api", () => ({ apiRequest: vi.fn(), apiDownload: vi.fn(), apiBlobUrl: vi.fn() }));
vi.mock("../context/AuthContext", () => ({
  useAuth: () => ({ user: { id: 7, username: "col1", role: "staff", branchId: 2, permissions: {} } })
}));

const loan = {
  id: 9, borrowerId: 4, loanAccountNo: "LN-9", loanType: "Business Loan", dateRelease: "2026-01-01", maturityDate: "2026-12-01",
  loanAmount: 50000, loanBalance: 20000, principalDue: 10244.02, penaltyDue: 275.38, interest: 549, otherCharges: 0, total: 11068.4,
  parAge: 30, principal: 10244.02, penalty: 275.38, dueDate: "2026-12-01", status: "overdue", actionStatus: null,
  memberName: "Ana Garcia", cifKey: "MC-2026-0004", contactInfo: "09171234567", address: "Poblacion"
};

beforeEach(() => {
  // jsdom has no modal dialogs; the forms only need them to open and close.
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
  vi.mocked(apiRequest).mockReset().mockImplementation(async (path: string) => {
    if (path === "/loans/9") return loan;
    return [];
  });
});

const renderPage = () => render(
  <MemoryRouter initialEntries={["/loan-details/9"]}>
    <Routes><Route path="/loan-details/:loanId" element={<LoanDetailsPage />} /></Routes>
  </MemoryRouter>
);

describe("loan details", () => {
  it("shows the member as the title, what is owed, how to reach them and the loan on one page", async () => {
    const user = userEvent.setup();
    renderPage();
    expect(await screen.findByRole("heading", { level: 1, name: "Ana Garcia" })).toBeInTheDocument();
    expect(screen.getByText("LN-9 · Business Loan")).toBeInTheDocument();
    expect(screen.getByText("Overdue 30 days")).toBeInTheDocument();

    const due = screen.getByRole("region", { name: "Amount due" });
    expect(within(due).getByText("Amount due")).toBeInTheDocument();
    expect(within(due).getByText("Penalty")).toBeInTheDocument();

    const member = screen.getByRole("region", { name: "Member" });
    expect(within(member).getByText("09171234567")).toBeInTheDocument();
    expect(within(member).getByRole("link", { name: /Open in Maps/ })).toHaveAttribute("href", expect.stringContaining("Poblacion"));
    expect(within(member).getByText("MC-2026-0004")).toBeInTheDocument();

    // No window: the loan facts open in place on a phone (and are always shown on a desktop).
    const toggle = screen.getByRole("button", { name: "Loan details" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Loan Account No")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("offers no map when the address is only the \"NA\" placeholder", async () => {
    vi.mocked(apiRequest).mockImplementation(async (path: string) => path === "/loans/9" ? { ...loan, address: "NA" } : []);
    renderPage();
    const member = await screen.findByRole("region", { name: "Member" });
    expect(within(member).getByText("No address on record")).toBeInTheDocument();
    expect(within(member).queryByRole("link", { name: /Open in Maps/ })).not.toBeInTheDocument();
  });

  it("lists payments and actions taken together, newest first, with a filter", async () => {
    const user = userEvent.setup();
    vi.mocked(apiRequest).mockImplementation(async (path: string) => {
      if (path === "/loans/9") return loan;
      if (path === "/loans/9/payments") return [{ id: 1, paymentId: "P-1", loanId: 9, amount: 1500, orNo: "OR-1", collectedBy: "col1", collectedAt: "2026-12-02T09:00:00", paymentStatus: "partial" }];
      if (path === "/loans/9/remarks") return [{ id: 2, loanId: 9, remark: "Will pay on Friday", remarkCategory: "promised_to_pay", createdAt: "2026-12-03T10:00:00", createdBy: "col1" }];
      return [];
    });
    renderPage();
    await screen.findByRole("heading", { level: 1, name: "Ana Garcia" });
    const items = () => within(screen.getByRole("tabpanel")).getAllByRole("listitem");
    expect(items()).toHaveLength(2);
    expect(items()[0]).toHaveTextContent("Will pay on Friday");
    expect(items()[1]).toHaveTextContent("OR OR-1");

    await user.click(screen.getByRole("tab", { name: /Payments/ }));
    expect(items()).toHaveLength(1);
    expect(items()[0]).toHaveTextContent("₱1,500.00");
  });

  it("gives collectors a Call and Record visit bar instead of the add buttons", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("heading", { level: 1, name: "Ana Garcia" });
    const bar = screen.getByRole("group", { name: "Record on this loan" });
    expect(within(bar).getByRole("link", { name: "Call Ana Garcia" })).toHaveAttribute("href", "tel:09171234567");

    await user.click(within(bar).getByRole("button", { name: "Record visit" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Promised to pay/ })).toBeInTheDocument();
  });
});
