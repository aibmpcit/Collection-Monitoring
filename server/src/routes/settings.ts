import { Router } from "express";
import { z } from "zod";
import { query, withTransaction } from "../config/db.js";
import { authenticate, authorize } from "../middleware/auth.js";
import { categoryValueFromLabel, clearRemarkCategoryCache, listRemarkCategories } from "../services/remarkCategories.js";

// Settings: lists the app's choices come from. Everyone signed in can read them (pickers and labels
// need them); only super admins change them, because they apply to every branch.

const router = Router();
const label = z.string().trim().min(2, "Name must be at least 2 characters").max(120, "Name is too long");

router.get("/remark-categories", authenticate, async (_req, res, next) => {
  try {
    return res.json(await listRemarkCategories());
  } catch (error) {
    return next(error);
  }
});

async function labelTaken(name: string, exceptValue?: string) {
  const rows = await listRemarkCategories();
  return rows.some(row => row.value !== exceptValue && row.label.trim().toLowerCase() === name.trim().toLowerCase());
}

router.post("/remark-categories", authenticate, authorize(["super_admin"]), async (req, res, next) => {
  try {
    const parsed = z.object({ label }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: parsed.error.issues[0]?.message ?? "Enter a category name" });
    if (await labelTaken(parsed.data.label)) return res.status(409).json({ message: "A category with this name already exists" });
    const rows = await listRemarkCategories();
    const value = categoryValueFromLabel(parsed.data.label, new Set(rows.map(row => row.value)));
    const sortOrder = Math.max(0, ...rows.map(row => row.sortOrder)) + 10;
    await query("INSERT INTO remark_categories (value, label, sort_order, active, built_in) VALUES ($1, $2, $3, 1, 0)",
      [value, parsed.data.label, sortOrder]);
    clearRemarkCategoryCache();
    return res.status(201).json((await listRemarkCategories()).find(row => row.value === value));
  } catch (error) {
    return next(error);
  }
});

router.patch("/remark-categories/:value", authenticate, authorize(["super_admin"]), async (req, res, next) => {
  try {
    const parsed = z.object({ label: label.optional(), active: z.boolean().optional() })
      .refine(body => body.label !== undefined || body.active !== undefined, "Nothing to change").safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: parsed.error.issues[0]?.message ?? "Invalid change" });
    const existing = (await listRemarkCategories()).find(row => row.value === req.params.value);
    if (!existing) return res.status(404).json({ message: "Category not found" });
    if (parsed.data.active === false && existing.locked) {
      return res.status(400).json({ message: "This category is used by the app (Record visit or the default) and can't be hidden" });
    }
    if (parsed.data.label !== undefined && await labelTaken(parsed.data.label, existing.value)) {
      return res.status(409).json({ message: "A category with this name already exists" });
    }
    await query("UPDATE remark_categories SET label = $1, active = $2 WHERE value = $3", [
      parsed.data.label ?? existing.label, parsed.data.active === undefined ? (existing.active ? 1 : 0) : (parsed.data.active ? 1 : 0), existing.value
    ]);
    clearRemarkCategoryCache();
    return res.json((await listRemarkCategories()).find(row => row.value === existing.value));
  } catch (error) {
    return next(error);
  }
});

/** New display order: every category's value, top first. */
router.put("/remark-categories/order", authenticate, authorize(["super_admin"]), async (req, res, next) => {
  try {
    const parsed = z.object({ values: z.array(z.string().max(64)).min(1).max(500) }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Send every category in its new order" });
    const rows = await listRemarkCategories();
    const known = new Set(rows.map(row => row.value));
    const values = parsed.data.values;
    if (new Set(values).size !== values.length || values.length !== known.size || values.some(value => !known.has(value))) {
      return res.status(400).json({ message: "The list changed; reload Settings and try again" });
    }
    await withTransaction(async client => {
      for (const [index, value] of values.entries()) {
        await client.query("UPDATE remark_categories SET sort_order = $1 WHERE value = $2", [(index + 1) * 10, value]);
      }
    });
    clearRemarkCategoryCache();
    return res.json(await listRemarkCategories());
  } catch (error) {
    return next(error);
  }
});

export { router as settingsRouter };
