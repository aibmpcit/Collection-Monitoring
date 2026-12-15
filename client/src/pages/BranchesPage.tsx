import { ModalShell } from "../components/ModalShell";
import { Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { PageHeader } from "../components/PageHeader";
import { ToastNotification } from "../components/ToastNotification";
import { apiRequest } from "../services/api";
import type { Branch } from "../types/models";
import type { BranchStat } from "./dashboard/AdminDashboard";

interface BranchForm {
  code: string;
  name: string;
  address: string;
}

const EMPTY_FORM: BranchForm = {
  code: "",
  name: "",
  address: ""
};

const formatMoney = (value: number) => new Intl.NumberFormat("en-PH", { style: "currency", currency: "PHP", maximumFractionDigits: 0 }).format(value);

function computeRowsPerPage(viewportHeight: number): number {
  const reservedHeight = 430;
  const rowHeight = 42;
  const rawRows = Math.floor((viewportHeight - reservedHeight) / rowHeight);
  return Math.max(8, Math.min(22, rawRows));
}

export function BranchesPage() {
  const [branches, setBranches] = useState<Branch[]>([]);
  const [form, setForm] = useState<BranchForm>(EMPTY_FORM);
  const [editingBranch, setEditingBranch] = useState<Branch | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [branchPendingDelete, setBranchPendingDelete] = useState<Branch | null>(null);
  const [isDeletePending, setIsDeletePending] = useState(false);
  const [query, setQuery] = useState("");
  const [stats, setStats] = useState<BranchStat[]>([]);
  const [page, setPage] = useState(1);
  const [rowsPerPage, setRowsPerPage] = useState(() =>
    typeof window === "undefined" ? 13 : computeRowsPerPage(window.innerHeight)
  );

  async function loadBranches() {
    // Today's figures per branch; the cards still show if they cannot load.
    apiRequest<BranchStat[]>("/dashboard/branches").then(setStats).catch(() => setStats([]));
    const data = await apiRequest<Branch[]>("/branches");
    setBranches(data);
  }

  useEffect(() => {
    void loadBranches();
  }, []);

  useEffect(() => {
    function handleResize() {
      setRowsPerPage(computeRowsPerPage(window.innerHeight));
    }

    handleResize();
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  const filteredBranches = useMemo(() => {
    const q = query.trim().toLowerCase();
    return branches.filter((branch) => !q ||
      [branch.code, branch.name, branch.address, String(branch.branchAdminCount ?? 0)]
        .join(" ")
        .toLowerCase()
        .includes(q)
    ).sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true, sensitivity: "base" }));
  }, [branches, query]);

  const totalPages = Math.max(1, Math.ceil(filteredBranches.length / rowsPerPage));

  useEffect(() => {
    setPage(1);
  }, [query]);

  useEffect(() => {
    setPage((current) => Math.min(current, totalPages));
  }, [totalPages]);


  function openCreateModal() {
    setError("");
    setMessage("");
    setEditingBranch(null);
    setForm(EMPTY_FORM);
    setIsCreateOpen(true);
  }

  function openEditModal(branch: Branch) {
    setError("");
    setMessage("");
    setEditingBranch(branch);
    setForm({
      code: branch.code,
      name: branch.name,
      address: branch.address
    });
    setIsCreateOpen(true);
  }

  function closeCreateModal() {
    setEditingBranch(null);
    setForm(EMPTY_FORM);
    setIsCreateOpen(false);
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    setMessage("");

    try {
      if (editingBranch) {
        await apiRequest(`/branches/${editingBranch.id}`, "PATCH", {
          code: form.code.trim().toUpperCase(),
          name: form.name.trim(),
          address: form.address.trim()
        });
        setMessage(`Branch updated: ${form.name.trim()}`);
      } else {
        await apiRequest("/branches", "POST", {
          code: form.code.trim().toUpperCase(),
          name: form.name.trim(),
          address: form.address.trim()
        });
        setMessage("Branch created. Add branch admin accounts from the Accounts page.");
      }
      setEditingBranch(null);
      setForm(EMPTY_FORM);
      setIsCreateOpen(false);
      await loadBranches();
    } catch (e) {
      setError(e instanceof Error ? e.message : editingBranch ? "Unable to update branch" : "Unable to create branch");
    }
  }

  function handleDeleteBranch(branch: Branch) {
    setBranchPendingDelete(branch);
  }

  async function handleConfirmDeleteBranch() {
    if (!branchPendingDelete) return;
    const branch = branchPendingDelete;
    setError("");
    setMessage("");
    setIsDeletePending(true);

    try {
      await apiRequest(`/branches/${branch.id}`, "DELETE");
      setMessage(`Branch deleted: ${branch.name}`);
      if (editingBranch?.id === branch.id) {
        closeCreateModal();
      }
      await loadBranches();
      setBranchPendingDelete(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to delete branch");
    } finally {
      setIsDeletePending(false);
    }
  }

  const createModal =
    isCreateOpen &&
    createPortal(
      <ModalShell labelledBy="branch-form-title" onClose={closeCreateModal}>
        <div className="modal-card max-w-2xl">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h3 id="branch-form-title" className="text-lg font-semibold">{editingBranch ? "Edit Branch" : "Create Branch"}</h3>
            <button type="button" className="btn-muted" onClick={closeCreateModal}>
              Close
            </button>
          </div>

          <form className="grid gap-3 md:grid-cols-3" onSubmit={handleSubmit}>
            <label className="grid gap-1 text-sm font-medium text-black/80">
              Branch Code
              <input
                className="field"
                value={form.code}
                onChange={(event) => setForm((current) => ({ ...current, code: event.target.value }))}
                placeholder="e.g. BR-001"
                required
              />
            </label>
            <label className="grid gap-1 text-sm font-medium text-black/80">
              Branch Name
              <input
                className="field"
                value={form.name}
                onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))}
                placeholder="Branch Name"
                required
              />
            </label>
            <label className="grid gap-1 text-sm font-medium text-black/80">
              Address
              <input
                className="field"
                value={form.address}
                onChange={(event) => setForm((current) => ({ ...current, address: event.target.value }))}
                placeholder="Address"
              />
            </label>
            <div className="md:col-span-3">
              <button type="submit" className="btn-primary">
                {editingBranch ? "Save Changes" : "Add Branch"}
              </button>
            </div>
          </form>
        </div>
      </ModalShell>,
      document.body
    );

  return (
    <main className="page-shell">
      {createModal}

      <PageHeader
        title="Branches"
        description={`${branches.length} branch${branches.length === 1 ? "" : "es"}`}
        actions={<button type="button" className="btn-primary" onClick={openCreateModal}>Add Branch</button>}
      />
      <ConfirmDialog
        open={Boolean(branchPendingDelete)}
        tone="danger"
        title="Delete this branch?"
        description={
          branchPendingDelete
            ? `${branchPendingDelete.name} will be removed. Linked users and members will become unassigned from a branch.`
            : ""
        }
        confirmLabel={isDeletePending ? "Deleting..." : "Delete Branch"}
        cancelLabel="Cancel"
        disabled={isDeletePending}
        onCancel={() => {
          if (!isDeletePending) {
            setBranchPendingDelete(null);
          }
        }}
        onConfirm={() => void handleConfirmDeleteBranch()}
      />

      <div className="relative w-full max-w-sm">
        <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
        <input
          className="field pl-9"
          value={query}
          aria-label="Search branches"
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search code, name, address"
        />
      </div>

      {error ? <ToastNotification message={error} tone="error" onClose={() => setError("")} />
        : message ? <ToastNotification message={message} tone="success" onClose={() => setMessage("")} /> : null}

      {/* One card per branch: who runs it, today's collections, open loans and the overdue rate. */}
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {filteredBranches.map((branch) => {
          const stat = stats.find(row => row.id === branch.id);
          const rate = stat?.overdueRate ?? 0;
          const rateTone = rate > 10 ? "text-red-700" : rate > 6 ? "text-amber-700" : "text-emerald-700";
          const staff = stat ? [stat.collectors && `${stat.collectors} collector${stat.collectors === 1 ? "" : "s"}`,
            stat.las && `${stat.las} LAS`].filter(Boolean).join(" · ") : "";
          return <article key={branch.id} className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-xs font-extrabold uppercase tracking-wider text-slate-500">{branch.code}</p>
                <h2 className="mt-0.5 break-words text-lg font-bold text-slate-900">{branch.name}</h2>
                <p className="mt-0.5 break-words text-sm text-slate-500">{branch.address || "No address"}</p>
              </div>
              <div className="flex shrink-0 gap-1.5">
                <button type="button" className="btn-muted btn-table" onClick={() => openEditModal(branch)} aria-label={`Edit ${branch.name}`}>Edit</button>
                <button type="button" className="btn-danger btn-table" onClick={() => handleDeleteBranch(branch)} aria-label={`Delete ${branch.name}`}>Delete</button>
              </div>
            </div>
            <dl className="grid grid-cols-3 gap-2 border-t border-slate-200 pt-3">
              <div><dt className="text-xs text-slate-500">Collected today</dt><dd className="mt-0.5 text-base font-extrabold text-emerald-700">{formatMoney(stat?.collectedToday ?? 0)}</dd></div>
              <div><dt className="text-xs text-slate-500">Open loans</dt><dd className="mt-0.5 text-base font-extrabold text-slate-900">{(stat?.openLoans ?? 0).toLocaleString()}</dd></div>
              <div><dt className="text-xs text-slate-500">Overdue rate</dt><dd className={`mt-0.5 text-base font-extrabold ${rateTone}`}>{rate.toFixed(1)}%</dd></div>
            </dl>
            <p className="text-sm text-slate-600">
              {staff || "No collectors yet"} · {branch.branchAdminCount ?? 0} branch admin{branch.branchAdminCount === 1 ? "" : "s"}
            </p>
          </article>;
        })}
        {filteredBranches.length === 0 && <p className="rounded-xl border border-slate-200 bg-white p-3 text-sm text-slate-600">No branches yet.</p>}
      </div>
    </main>
  );
}
