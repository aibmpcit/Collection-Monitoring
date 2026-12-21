import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { BAR_LIST_LIMIT, BarList } from "./ReportsPage";

describe("BarList", () => {
  it("shows the top rows first and the rest on request", async () => {
    const rows = Array.from({ length: 25 }, (_, index) => ({ label: `Branch ${index + 1}`, value: 100 - index }));
    render(<BarList title="Collected by branch" rows={rows} color="bg-brand-600" format={String} empty="None" />);
    expect(screen.getAllByRole("listitem")).toHaveLength(BAR_LIST_LIMIT);
    const toggle = screen.getByRole("button", { name: "Show all 25" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await userEvent.setup().click(toggle);
    expect(screen.getAllByRole("listitem")).toHaveLength(25);
    expect(screen.getByRole("button", { name: `Show top ${BAR_LIST_LIMIT} only` })).toHaveAttribute("aria-expanded", "true");
  });

  it("has no button when everything already fits", () => {
    render(<BarList title="Collected by branch" rows={[{ label: "Main", value: 5 }]} color="bg-brand-600" format={String} empty="None" />);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
