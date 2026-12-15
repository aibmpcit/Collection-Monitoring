import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { apiRequest } from "../../services/api";
import { MemberImportDialog } from "./MemberImportDialog";

vi.mock("../../services/api", () => ({ apiRequest: vi.fn() }));

const CSV = [
  "CIF Key,Member Name,Contact Info,Address",
  "000123,Ana Cruz,09171234567,Poblacion Barbaza",
  "000456,Ben Reyes,,Poblacion Barbaza"
].join("\n");

function csvFile() {
  const buffer = new TextEncoder().encode(CSV).buffer as ArrayBuffer;
  const file = new File([buffer], "members.csv", { type: "text/csv" });
  Object.defineProperty(file, "arrayBuffer", { value: async () => buffer });
  return file;
}

beforeEach(() => vi.mocked(apiRequest).mockReset());

describe("MemberImportDialog", () => {
  it("reads the file, shows rows missing details, and saves only after Import", async () => {
    vi.mocked(apiRequest).mockResolvedValueOnce({ inserted: 1, updated: 0 });
    const onImported = vi.fn();
    const user = userEvent.setup();
    render(<MemberImportDialog isSuperAdmin branches={[{ id: 2, code: "BR-2", name: "North", address: "" }]} importBranchId={2}
      setImportBranchId={vi.fn()} onClose={vi.fn()} onImported={onImported} />);

    await user.upload(screen.getByLabelText("Member spreadsheet"), csvFile());
    expect(await screen.findByText("1 member will be imported")).toBeInTheDocument();
    expect(screen.getByText("1 row missing details, not imported")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "See rows" }));
    expect(screen.getByText("Missing contact info")).toBeInTheDocument();
    // Nothing is saved before Import.
    expect(apiRequest).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Import 1 member" }));
    await waitFor(() => expect(onImported).toHaveBeenCalledWith("Imported members: 1 new, 0 updated, 1 not imported."));
    const [path, , body] = vi.mocked(apiRequest).mock.calls[0] as [string, string, { rows: Array<Record<string, unknown>> }];
    expect(path).toBe("/borrowers/bulk");
    expect(body.rows).toEqual([{ cifKey: "000123", memberName: "Ana Cruz", contactInfo: "09171234567", address: "Poblacion Barbaza", branchId: 2 }]);
    expect(screen.getByText("1 member imported")).toBeInTheDocument();
  });
});
