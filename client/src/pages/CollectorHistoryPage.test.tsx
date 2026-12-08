import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { apiRequest } from "../services/api";
import { CollectorHistoryPage } from "./CollectorHistoryPage";

vi.mock("../services/api", () => ({ apiRequest: vi.fn(), apiDownload: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../context/AuthContext", () => ({
  useAuth: () => ({ user: { id: 7, username: "ana", role: "staff", branchId: 2, permissions: {} } })
}));

const history = {
  items: [
    { id: 1, kind: "payment", occurred_at: "2026-10-15 07:30:00", amount: 1500, or_no: "OR-77", remark: null, category: null,
      loan_id: 9, loan_account_no: "LN-9", member_id: 4, member_name: "Juan Dela Cruz", cif_key: "C-4", collector_name: "ana", branch_name: "North" },
    { id: 2, kind: "loan_remark", occurred_at: "2026-10-15 08:00:00", amount: 0, or_no: null, remark: "Promised to pay on Friday",
      category: "promised_to_pay", loan_id: 9, loan_account_no: "LN-9", member_id: 4, member_name: "Juan Dela Cruz", cif_key: "C-4",
      collector_name: "ana", branch_name: "North", attachment_name: "visit.jpg" }
  ],
  summary: { total: 2, amount: 1500, payments: 1, members: 1, attachments: 1 },
  total: 2, page: 1, pageSize: 15
};

const requests = () => vi.mocked(apiRequest).mock.calls.map(([path]) => String(path));

beforeEach(() => {
  vi.mocked(apiRequest).mockReset().mockResolvedValue(history);
});

describe("collector history on a phone", () => {
  it("shows one total and one row per activity, starting on the last 7 days", async () => {
    render(<MemoryRouter><CollectorHistoryPage /></MemoryRouter>);
    const list = await screen.findByRole("region", { name: "Collection activity" });
    const rows = within(list).getAllByRole("button");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("Juan Dela Cruz");
    expect(rows[0]).toHaveTextContent("OR-77");
    expect(rows[1]).toHaveTextContent("Promised to pay on Friday");
    expect(rows[1]).toHaveTextContent("Has attachment");
    // Collectors see their own work, so rows don't repeat "By ana".
    expect(rows[0]).not.toHaveTextContent("By ana");
    const totals = screen.getByRole("region", { name: "Totals for this date range" });
    expect(totals).toHaveTextContent("1,500.00");
    expect(totals).toHaveTextContent("1 payment");
    expect(screen.getByRole("button", { name: "7 days" })).toHaveAttribute("aria-pressed", "true");
    expect(requests()[0]).toMatch(/from=\d{4}-\d{2}-\d{2}/);
    // One list: no All / Payments / Actions Taken switch.
    expect(screen.queryByRole("tab", { name: "Actions Taken" })).not.toBeInTheDocument();
  });

  it("changes the dates with one tap", async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><CollectorHistoryPage /></MemoryRouter>);
    await screen.findByRole("region", { name: "Collection activity" });
    await user.click(screen.getByRole("button", { name: "Today" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Today" })).toHaveAttribute("aria-pressed", "true"));
    const last = requests()[requests().length - 1];
    const from = /from=([\d-]+)/.exec(last)?.[1];
    expect(from).toBeTruthy();
    expect(last).toContain(`to=${from}`);
  });

  it("opens the full detail with links to the loan and the attachment", async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><CollectorHistoryPage /></MemoryRouter>);
    const list = await screen.findByRole("region", { name: "Collection activity" });
    await user.click(within(list).getAllByRole("button")[1]);
    const dialog = screen.getByRole("dialog", { name: "Juan Dela Cruz" });
    expect(within(dialog).getByText("Promised to pay on Friday")).toBeInTheDocument();
    expect(within(dialog).getByRole("link", { name: "Open loan" })).toHaveAttribute("href", "/loan-details/9");
    expect(within(dialog).getByRole("button", { name: /Download visit.jpg/ })).toBeInTheDocument();
  });
});
