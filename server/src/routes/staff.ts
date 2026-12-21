import { Router } from "express";
import { z } from "zod";
import { query } from "../config/db.js";
import { authenticate, authorize, type AuthedRequest } from "../middleware/auth.js";
import {
  getRequestUser,
  hashPassword,
  isSuperAdmin,
  userBranchId
} from "../services/access.js";
import { parsePermissions } from "../services/permissions.js";

const router = Router();

const managedRoleSchema = z.enum(["staff", "branch_admin", "las"]);
const permissionsSchema = z.object({
  import_collections: z.boolean().optional(),
  add_remarks: z.boolean().optional(),
  add_payments: z.boolean().optional()
}).strict();

/** The person's name as shown on screens; blank falls back to the username. */
const fullNameSchema = z.string().trim().max(120);

const createStaffSchema = z.object({
  username: z.string().trim().min(1),
  fullName: fullNameSchema.optional(),
  password: z.string().min(8),
  branchId: z.coerce.number().int().positive(),
  role: managedRoleSchema.optional(),
  permissions: permissionsSchema.optional()
});

const updateStaffSchema = z.object({
  username: z.string().trim().min(1).optional(),
  fullName: fullNameSchema.optional(),
  role: managedRoleSchema.optional(),
  permissions: permissionsSchema.optional(),
  branchId: z.coerce.number().int().positive().optional(),
  password: z.string().min(8).optional()
}).refine((data) => data.username !== undefined || data.fullName !== undefined || data.branchId !== undefined || data.password !== undefined || data.role !== undefined || data.permissions !== undefined, {
  message: "At least one change is required"
});

router.get("/", authenticate, authorize(["super_admin", "branch_admin"]), async (req: AuthedRequest, res, next) => {
  try {
    const user = getRequestUser(req);
    const params: unknown[] = [];
    const where = isSuperAdmin(user)
      ? "WHERE u.role IN ('super_admin', 'staff', 'branch_admin', 'las')"
      : "WHERE u.role IN ('staff', 'las', 'branch_admin') AND u.branch_id = $1";
    if (!isSuperAdmin(user)) {
      params.push(userBranchId(user));
    }

    const result = await query<{
      id: number;
      username: string;
      full_name: string | null;
      role: "super_admin" | "staff" | "branch_admin" | "las";
      permissions: unknown;
      branch_id: number | null;
      branch_name: string | null;
    }>(
      `SELECT
         u.id,
         u.username,
         u.full_name,
         u.role,
         u.permissions,
         u.branch_id,
         b.name AS branch_name
       FROM users u
       LEFT JOIN branches b ON b.id = u.branch_id
       ${where}
      ORDER BY u.username ASC`,
      params
    );

    return res.json(
      result.rows.map((row) => ({
        id: row.id,
        username: row.username,
        fullName: row.full_name ?? "",
        role: row.role,
        permissions: parsePermissions(row.permissions),
        branchId: row.branch_id,
        branchName: row.branch_name
      }))
    );
  } catch (error) {
    return next(error);
  }
});

router.post("/", authenticate, authorize(["super_admin", "branch_admin"]), async (req: AuthedRequest, res, next) => {
  try {
    const user = getRequestUser(req);
    const parsed = createStaffSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: "Username, password (min 8 chars), and branch are required" });
    }

    const role = isSuperAdmin(user) ? (parsed.data.role ?? "staff") : "staff";
    if (!isSuperAdmin(user) && (parsed.data.permissions !== undefined || (parsed.data.role && parsed.data.role !== "staff"))) {
      return res.status(403).json({ message: "Only super admins can assign roles and permissions" });
    }
    const branchId = isSuperAdmin(user) ? parsed.data.branchId : userBranchId(user);
    if (branchId <= 0) {
      return res.status(400).json({ message: "Branch is required" });
    }

    const branch = await query<{ id: number }>("SELECT id FROM branches WHERE id = $1 LIMIT 1", [branchId]);
    if (branch.rowCount === 0) {
      return res.status(404).json({ message: "Branch not found" });
    }

    const passwordHash = await hashPassword(parsed.data.password);
    const created = await query<{ id: number }>(
      "INSERT INTO users (username, full_name, password_hash, role, branch_id, permissions) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id",
      [parsed.data.username.trim(), parsed.data.fullName || null, passwordHash, role, branchId, JSON.stringify(parsed.data.permissions ?? {})]
    );

    return res.status(201).json({
      id: created.rows[0].id,
      username: parsed.data.username.trim(),
      fullName: parsed.data.fullName ?? "",
      role,
      branchId
    });
  } catch (error) {
    return next(error);
  }
});

router.delete("/:userId", authenticate, authorize(["super_admin"]), async (req: AuthedRequest, res, next) => {
  try {
    const user = getRequestUser(req);
    const targetUserId = Number(req.params.userId);
    if (!Number.isInteger(targetUserId) || targetUserId <= 0) {
      return res.status(400).json({ message: "Invalid user id" });
    }

    if (targetUserId === user.id) {
      return res.status(400).json({ message: "You cannot delete your own account" });
    }

    const targetResult = await query<{ id: number; role: string }>(
      "SELECT id, role FROM users WHERE id = $1 LIMIT 1",
      [targetUserId]
    );
    const target = targetResult.rows[0];
    if (!target) {
      return res.status(404).json({ message: "User not found" });
    }
    if (!["branch_admin", "staff", "las"].includes(target.role)) {
      return res.status(400).json({ message: "Only staff or branch admin accounts can be deleted" });
    }

    await query("DELETE FROM users WHERE id = $1", [targetUserId]);
    return res.json({ message: "Account deleted" });
  } catch (error) {
    return next(error);
  }
});

router.patch("/:userId", authenticate, authorize(["super_admin"]), async (req, res, next) => {
  try {
    const targetUserId = Number(req.params.userId);
    if (!Number.isInteger(targetUserId) || targetUserId <= 0) {
      return res.status(400).json({ message: "Invalid user id" });
    }

    const parsed = updateStaffSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: "Provide a valid branch or password (min 8 chars)" });
    }

    const target = await query<{ id: number; role: string }>("SELECT id, role FROM users WHERE id = $1 LIMIT 1", [targetUserId]);
    if (target.rowCount === 0) {
      return res.status(404).json({ message: "User not found" });
    }
    if (!["staff", "branch_admin", "las"].includes(target.rows[0].role)) {
      return res.status(400).json({ message: "Only staff or branch admin accounts can be edited here" });
    }

    const updates: string[] = [];
    const params: unknown[] = [];

    if (parsed.data.username !== undefined) {
      const duplicate = await query("SELECT id FROM users WHERE username = $1 AND id <> $2 LIMIT 1", [parsed.data.username, targetUserId]);
      if (duplicate.rowCount) return res.status(409).json({ message: "Username is already in use" });
      params.push(parsed.data.username);
      updates.push(`username = $${params.length}`);
    }

    if (parsed.data.fullName !== undefined) {
      params.push(parsed.data.fullName || null);
      updates.push(`full_name = $${params.length}`);
    }

    if (parsed.data.role !== undefined) {
      params.push(parsed.data.role);
      updates.push(`role = $${params.length}`);
    }
    if (parsed.data.permissions !== undefined) {
      params.push(JSON.stringify(parsed.data.permissions));
      updates.push(`permissions = $${params.length}`);
    }

    if (parsed.data.branchId !== undefined) {
      const branch = await query<{ id: number }>("SELECT id FROM branches WHERE id = $1 LIMIT 1", [parsed.data.branchId]);
      if (branch.rowCount === 0) {
        return res.status(404).json({ message: "Branch not found" });
      }

      params.push(parsed.data.branchId);
      updates.push(`branch_id = $${params.length}`);
    }

    if (parsed.data.password) {
      const passwordHash = await hashPassword(parsed.data.password);
      params.push(passwordHash);
      updates.push(`password_hash = $${params.length}`);
      // Signs the account out everywhere it is still logged in with the old password.
      updates.push("token_version = token_version + 1");
    }

    params.push(targetUserId);
    await query(`UPDATE users SET ${updates.join(", ")} WHERE id = $${params.length}`, params);
    return res.json({ message: "Account updated" });
  } catch (error) {
    return next(error);
  }
});

export { router as staffRouter };
