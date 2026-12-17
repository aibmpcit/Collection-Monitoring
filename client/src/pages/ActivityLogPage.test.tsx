import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { apiRequest } from "../services/api";
import { ActivityLogPage, type AuditItem } from "./ActivityLogPage";

vi.mock("../services/api", () => ({ apiRequest: vi.fn() }));

const entry = (overrides: Partial<AuditItem>): AuditItem => ({
  id: 1, occurredAt: "2026-12-17 09:05:00", actorId: 4, actorUsername: "ana", actorRole: "staff", branchName: "Culasi",
  kind: "payments", summary: "Recorded a ₱500.00 payment", action: "POST /api/loans/:id/payments", loanId: 55, ip: "10.0.0.2", ...overrides
});
const requests = () => vi.mocked(apiRequest).mock.calls.map(([path]) => String(path));

beforeEach(() => {
  localStorage.clear();
  vi.mocked(apiRequest).mockReset().mockImplementation(async (path: string) => path.startsWith("/audit-log/actors")
    ? [{ id: 4, username: "ana" }, { id: 1, username: "boss" }]
    : { items: [entry({}), entry({ id: 2, actorId: null, actorUsername: null, actorRole: null, branchName: null, kind: "signin",
      summary: "Failed sign-in with an unknown username", action: "auth.failed", loanId: null })], page: 1, pageSize: 50, total: 2 });
});

describe("Activity log", () => {
  it("lists who did what, with failed sign-ins marked and a link to the loan", async () => {
    render(<MemoryRouter><ActivityLogPage /></MemoryRouter>);
    const table = await screen.findByRole("table", { name: /Activity log/ });
    const rows = within(table).getAllByRole("row");
    expect(within(rows[1]).getByText("ana")).toBeInTheDocument();
    expect(within(rows[1]).getByText("Collector · Culasi")).toBeInTheDocument();
    expect(within(rows[1]).getByRole("link", { name: "Open loan" })).toHaveAttribute("href", "/loan-details/55");
    expect(within(rows[2]).getByText("Not signed in")).toBeInTheDocument();
    expect(within(rows[2]).getByText("Failed sign-in")).toBeInTheDocument();
    // Starts on the last 7 days.
    expect(requests().find(path => path.startsWith("/audit-log?"))).toMatch(/dateFrom=\d{4}-\d{2}-\d{2}/);
  });

  it("filters by kind and person", async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><ActivityLogPage /></MemoryRouter>);
    await screen.findByRole("table", { name: /Activity log/ });
    await user.click(screen.getByRole("button", { name: /^Filters/ }));
    const panel = screen.getByRole("dialog", { name: "Filters" });
    await user.click(within(panel).getByRole("button", { name: "Sign-ins" }));
    await user.selectOptions(within(panel).getByLabelText("Filter by person"), "4");
    await waitFor(() => expect(requests().some(path => path.includes("kind=signin") && path.includes("actorId=4") && path.includes("page=1"))).toBe(true));
  });

  it("shows 10, 50 or 100 rows a page and remembers the choice", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<MemoryRouter><ActivityLogPage /></MemoryRouter>);
    await screen.findByRole("table", { name: /Activity log/ });
    const select = screen.getByLabelText("Rows per page");
    expect(select).toHaveValue("50");
    expect(within(select).getAllByRole("option").map(option => option.textContent)).toEqual(["10", "50", "100"]);
    await user.selectOptions(select, "100");
    await waitFor(() => expect(requests().some(path => path.includes("pageSize=100") && path.includes("page=1"))).toBe(true));
    unmount();
    render(<MemoryRouter><ActivityLogPage /></MemoryRouter>);
    await screen.findByRole("table", { name: /Activity log/ });
    expect(screen.getByLabelText("Rows per page")).toHaveValue("100");
  });
});
