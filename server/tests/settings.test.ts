import express from "express";
import type { Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { JwtUser } from "../src/types/models.js";

// Settings: Action Taken categories in a fake remark_categories table.
const mocks = vi.hoisted(() => ({ query: vi.fn(), transaction: vi.fn(), user: { id: 1, role: "super_admin", branchId: null } as unknown as JwtUser }));
vi.mock("../src/config/db.js", () => ({ query: mocks.query, withTransaction: mocks.transaction }));
vi.mock("../src/middleware/auth.js", async () => ({
  ...await vi.importActual<typeof import("../src/middleware/auth.js")>("../src/middleware/auth.js"),
  authenticate: (req: { user: JwtUser }, _res: unknown, next: () => void) => { req.user = mocks.user; next(); }
}));
import { errorResponse } from "../src/services/access.js";
import { settingsRouter } from "../src/routes/settings.js";
import { clearRemarkCategoryCache, resolveRemarkCategory } from "../src/services/remarkCategories.js";

type Row = { value: string; label: string; sort_order: number; active: number; built_in: number };
let table: Row[];
let server: Server;
let base: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/settings", settingsRouter);
  app.use((error: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const { status, message } = errorResponse(error);
    res.status(status).json({ message });
  });
  server = await new Promise<Server>(resolve => { const listening = app.listen(0, "127.0.0.1", () => resolve(listening)); });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => new Promise<void>(resolve => server.close(() => resolve())));

beforeEach(() => {
  mocks.user = { id: 1, role: "super_admin", branchId: null } as unknown as JwtUser;
  table = [
    { value: "visited", label: "Visited", sort_order: 10, active: 1, built_in: 1 },
    { value: "demand_letter", label: "Demand Letter", sort_order: 20, active: 1, built_in: 1 },
    { value: "follow_up_collection", label: "Follow-up Collection", sort_order: 30, active: 1, built_in: 1 }
  ];
  clearRemarkCategoryCache();
  const handle = async (sql: string, params: unknown[] = []) => {
    if (sql.startsWith("SELECT value, label")) return { rows: [...table].sort((a, b) => a.sort_order - b.sort_order), rowCount: table.length };
    if (sql.startsWith("INSERT INTO remark_categories")) {
      table.push({ value: String(params[0]), label: String(params[1]), sort_order: Number(params[2]), active: 1, built_in: 0 });
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith("UPDATE remark_categories SET label")) {
      const row = table.find(item => item.value === params[2])!;
      row.label = String(params[0]); row.active = Number(params[1]);
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith("UPDATE remark_categories SET sort_order")) {
      table.find(item => item.value === params[1])!.sort_order = Number(params[0]);
      return { rows: [], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  };
  mocks.query.mockReset().mockImplementation(handle);
  mocks.transaction.mockReset().mockImplementation(handler => handler({ query: mocks.query }));
});

const send = (method: string, path: string, body?: unknown) =>
  fetch(`${base}/settings${path}`, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });

describe("Action Taken categories in Settings", () => {
  it("lists every category for anyone signed in, with which ones the app needs", async () => {
    mocks.user = { id: 7, role: "staff", branchId: 2 } as JwtUser;
    const response = await send("GET", "/remark-categories");
    expect(response.status).toBe(200);
    const rows = await response.json() as Array<{ value: string; locked: boolean }>;
    expect(rows.map(row => row.value)).toEqual(["visited", "demand_letter", "follow_up_collection"]);
    expect(rows.find(row => row.value === "visited")?.locked).toBe(true);
    expect(rows.find(row => row.value === "demand_letter")?.locked).toBe(false);
  });

  it("only super admins can change the list", async () => {
    for (const role of ["staff", "las", "branch_admin"] as const) {
      mocks.user = { id: 7, role, branchId: 2 } as JwtUser;
      expect((await send("POST", "/remark-categories", { label: "Text message" })).status).toBe(403);
      expect((await send("PATCH", "/remark-categories/demand_letter", { active: false })).status).toBe(403);
      expect((await send("PUT", "/remark-categories/order", { values: ["visited"] })).status).toBe(403);
    }
  });

  it("adds a category at the end with a stored value made from its name", async () => {
    const response = await send("POST", "/remark-categories", { label: "Sent text message" });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ value: "sent_text_message", label: "Sent text message", active: true, builtIn: false, locked: false, sortOrder: 40 });
    expect((await send("POST", "/remark-categories", { label: "demand letter" })).status).toBe(409);
    expect((await send("POST", "/remark-categories", { label: " " })).status).toBe(400);
  });

  it("renames and hides a category but never hides one the app needs", async () => {
    const renamed = await send("PATCH", "/remark-categories/demand_letter", { label: "First demand letter", active: false });
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toMatchObject({ value: "demand_letter", label: "First demand letter", active: false });
    expect((await send("PATCH", "/remark-categories/visited", { active: false })).status).toBe(400);
    expect((await send("PATCH", "/remark-categories/visited", { label: "Visited the member" })).status).toBe(200);
    expect((await send("PATCH", "/remark-categories/nope", { label: "Anything" })).status).toBe(404);
    expect((await send("PATCH", "/remark-categories/visited", { label: "Follow-up collection" })).status).toBe(409);
  });

  it("reorders only when every category is sent exactly once", async () => {
    expect((await send("PUT", "/remark-categories/order", { values: ["demand_letter", "visited"] })).status).toBe(400);
    expect((await send("PUT", "/remark-categories/order", { values: ["visited", "visited", "demand_letter"] })).status).toBe(400);
    const response = await send("PUT", "/remark-categories/order", { values: ["follow_up_collection", "demand_letter", "visited"] });
    expect(response.status).toBe(200);
    expect((await response.json() as Array<{ value: string }>).map(row => row.value)).toEqual(["follow_up_collection", "demand_letter", "visited"]);
  });

  it("a hidden category can't be used for a new action taken, but an edit may keep it", async () => {
    await send("PATCH", "/remark-categories/demand_letter", { active: false });
    expect(await resolveRemarkCategory("demand_letter")).toBe("follow_up_collection");
    expect(await resolveRemarkCategory("demand_letter", "demand_letter")).toBe("demand_letter");
    expect(await resolveRemarkCategory("visited")).toBe("visited");
    expect(await resolveRemarkCategory("made_up")).toBe("follow_up_collection");
  });
});
