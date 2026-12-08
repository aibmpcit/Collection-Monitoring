import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { apiRequest } from "../services/api";
import { TodayPage } from "./TodayPage";

vi.mock("../services/api", () => ({ apiRequest: vi.fn(), apiDownload: vi.fn(), apiBlobUrl: vi.fn() }));
vi.mock("../context/AuthContext", () => ({
  useAuth: () => ({ user: { id: 7, username: "col1", role: "staff", branchId: 2, permissions: {} } })
}));

const loan = (id: number, memberName: string, parAge: number, total: number) => ({
  id, memberName, loanAccountNo: `LN-${id}`, parAge, total, loanType: "Regular Loan", status: parAge > 0 ? "overdue" : "active",
  cifKey: "", contactInfo: "", address: "", importedAt: "", latestRemarks: []
});

let activity: unknown[] = [];

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
  activity = [{ kind: "payment", loan_id: 3, amount: "2000.00", category: null }];
  vi.mocked(apiRequest).mockReset().mockImplementation(async (path: string, method?: string) => {
    if (method === "POST") return { id: 1 };
    if (path.startsWith("/collection-history")) return { items: activity, summary: { amount: "2000.00", members: 1 } };
    if (path.startsWith("/loans?")) {
      return { items: [loan(1, "Maria Santos", 12, 3250), loan(2, "Pedro Garcia", 5, 21905), loan(3, "Ana Reyes", 0, 6120)],
        total: 3, page: 1, pageSize: 20, loanTypes: [], latestImportedAt: "", lastImport: null };
    }
    return [];
  });
});

const renderPage = () => render(<MemoryRouter><TodayPage /></MemoryRouter>);
const calls = () => vi.mocked(apiRequest).mock.calls;

describe("Today", () => {
  it("lists loans by member name for searching, with today's totals and a tick on accounts already visited", async () => {
    renderPage();
    expect(await screen.findByText("Maria Santos")).toBeInTheDocument();
    expect(calls().some(([path]) => String(path).includes("sort=name"))).toBe(true);
    expect(calls().some(([path]) => String(path).includes("sort=par"))).toBe(false);
    expect(screen.queryByRole("heading", { name: "Not overdue" })).not.toBeInTheDocument();
    expect(screen.getByText("Overdue 12 days")).toBeInTheDocument();
    const totals = screen.getByRole("region", { name: "Today so far" });
    await waitFor(() => expect(totals).toHaveTextContent("2,000.00"));
    expect(await screen.findByText(/Paid ₱2,000.00 today/)).toBeInTheDocument();
  });

  it("records a promise from the list in one form and stays on the list", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Record visit for Maria Santos" }));
    const sheet = screen.getByRole("dialog", { name: "Record visit" });
    // Payment fields only appear for Paid.
    expect(within(sheet).queryByLabelText("OR Number")).not.toBeInTheDocument();
    await user.click(within(sheet).getByRole("button", { name: "Promised to pay" }));
    await user.click(within(sheet).getByRole("button", { name: "Save visit" }));
    expect(within(sheet).getByRole("alert")).toHaveTextContent("Write when they promised to pay.");

    activity = [...activity, { kind: "loan_remark", loan_id: 1, amount: 0, category: "promised_to_pay" }];
    await user.type(within(sheet).getByLabelText("Note"), "Friday after payday");
    await user.click(within(sheet).getByRole("button", { name: "Save visit" }));

    await waitFor(() => expect(calls()).toContainEqual(["/loans/1/remarks", "POST", { remark: "Friday after payday", remarkCategory: "promised_to_pay" }]));
    expect(screen.queryByRole("dialog", { name: "Record visit" })).not.toBeInTheDocument();
    expect(await screen.findByText("Visit saved · Maria Santos")).toBeInTheDocument();
    expect(await screen.findByText(/Promised to Pay today/)).toBeInTheDocument();
  });

  it("asks a payment for amount, OR number, type and proof before saving it", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Record visit for Pedro Garcia" }));
    const sheet = screen.getByRole("dialog", { name: "Record visit" });
    await user.click(within(sheet).getByRole("button", { name: "Paid" }));
    await user.type(within(sheet).getByLabelText(/^Amount/), "1500");
    await user.type(within(sheet).getByLabelText("OR Number"), "OR-1001");
    await user.click(within(sheet).getByText("Partially Paid"));
    await user.click(within(sheet).getByRole("button", { name: "Save payment" }));
    expect(within(sheet).getByRole("alert")).toHaveTextContent("proof of payment");

    await user.upload(within(sheet).getByLabelText("Attach File"), new File(["proof"], "receipt.pdf", { type: "application/pdf" }));
    await user.click(within(sheet).getByRole("button", { name: "Save payment" }));
    await waitFor(() => expect(calls().some(([path, method]) => path === "/loans/2/payments" && method === "POST")).toBe(true));
    const [, , body] = calls().find(([path, method]) => path === "/loans/2/payments" && method === "POST")!;
    expect(body).toMatchObject({ amount: 1500, orNo: "OR-1001", paymentStatus: "partial", proof: expect.objectContaining({ name: "receipt.pdf" }) });
    expect(await screen.findByText("Payment saved · Pedro Garcia")).toBeInTheDocument();
  });
});
