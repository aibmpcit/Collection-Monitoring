import { ArrowLeft, ArrowRight, Eye, EyeOff, Lock, Plus, Tags } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ModalShell } from "../components/ModalShell";
import { PageHeader } from "../components/PageHeader";
import { ToastNotification } from "../components/ToastNotification";
import { setRemarkCategories, useRemarkCategories, type RemarkCategoryOption } from "../constants/remarkCategories";
import { apiRequest } from "../services/api";

type Toast = { message: string; tone: "success" | "error" } | null;

/**
 * Settings (super admins): one small card per setting, each opening its own editor.
 * New settings are added as another card in the grid.
 */
export function SettingsPage() {
  const categories = useRemarkCategories();
  const [open, setOpen] = useState<"categories" | null>(null);
  const [toast, setToast] = useState<Toast>(null);
  const hidden = categories.filter(item => !item.active).length;

  return (
    <main className="page-shell">
      <PageHeader title="Settings" description="Options that apply to every branch" />
      {toast && <ToastNotification message={toast.message} tone={toast.tone} onClose={() => setToast(null)} />}

      <section aria-label="Settings" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        <SettingCard
          icon={<Tags size={18} aria-hidden="true" />}
          title="Action Taken categories"
          description="The choices people pick when they record an action taken."
          summary={`${categories.length - hidden} shown${hidden ? ` · ${hidden} hidden` : ""}`}
          onManage={() => setOpen("categories")}
        />
      </section>

      {open === "categories" && typeof document !== "undefined" && createPortal(
        <CategoriesDialog categories={categories} onClose={() => setOpen(null)} onToast={setToast} />, document.body
      )}
    </main>
  );
}

function SettingCard({ icon, title, description, summary, onManage }: {
  icon: ReactNode; title: string; description: string; summary: string; onManage: () => void;
}) {
  return (
    <article className="panel flex min-w-0 flex-col gap-3 p-4">
      <div className="flex items-start gap-3">
        <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-700">{icon}</span>
        <div className="min-w-0">
          <h2 className="font-bold text-slate-900">{title}</h2>
          <p className="mt-0.5 text-sm text-slate-600">{description}</p>
        </div>
      </div>
      <div className="mt-auto flex items-center justify-between gap-3 border-t border-slate-200 pt-3">
        <span className="text-sm font-semibold text-slate-700">{summary}</span>
        <button type="button" className="btn-muted h-10" onClick={onManage} aria-label={`Manage ${title}`}>Manage</button>
      </div>
    </article>
  );
}

/**
 * Action Taken categories as compact chips. Picking one opens a small editor under the chips.
 * Categories are never deleted, because old records point at them: they're renamed, hidden or moved.
 */
function CategoriesDialog({ categories, onClose, onToast }: {
  categories: RemarkCategoryOption[]; onClose: () => void; onToast: (toast: Toast) => void;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [newLabel, setNewLabel] = useState("");
  const [error, setError] = useState<{ field: "new" | "name"; message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const index = categories.findIndex(item => item.value === selected);
  const current = index >= 0 ? categories[index] : null;

  function choose(item: RemarkCategoryOption) {
    setSelected(item.value === selected ? null : item.value);
    setName(item.label);
    setError(null);
  }

  async function run(action: () => Promise<RemarkCategoryOption[] | void>, success?: string) {
    setBusy(true);
    try {
      const rows = await action();
      setRemarkCategories(rows ?? await apiRequest<RemarkCategoryOption[]>("/settings/remark-categories"));
      if (success) onToast({ message: success, tone: "success" });
      return true;
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : "Couldn't save the change.";
      return message;
    } finally {
      setBusy(false);
    }
  }

  async function add(event: FormEvent) {
    event.preventDefault();
    const label = newLabel.trim();
    if (label.length < 2) { setError({ field: "new", message: "Enter a name of at least 2 characters." }); return; }
    const result = await run(async () => { await apiRequest("/settings/remark-categories", "POST", { label }); }, `"${label}" added.`);
    if (result === true) { setNewLabel(""); setError(null); } else setError({ field: "new", message: result });
  }

  async function rename(event: FormEvent) {
    event.preventDefault();
    if (!current) return;
    const label = name.trim();
    if (label === current.label) return;
    if (label.length < 2) { setError({ field: "name", message: "Enter a name of at least 2 characters." }); return; }
    const result = await run(async () => {
      await apiRequest(`/settings/remark-categories/${encodeURIComponent(current.value)}`, "PATCH", { label });
    }, "Name saved. Old records show the new name too.");
    if (result !== true) setError({ field: "name", message: result });
  }

  async function setShown(active: boolean) {
    if (!current) return;
    const result = await run(async () => {
      await apiRequest(`/settings/remark-categories/${encodeURIComponent(current.value)}`, "PATCH", { active });
    }, active ? `"${current.label}" is a choice again.` : `"${current.label}" is hidden. Records that already use it keep it.`);
    if (result !== true) onToast({ message: result, tone: "error" });
  }

  async function move(step: -1 | 1) {
    const target = index + step;
    if (!current || target < 0 || target >= categories.length) return;
    const values = categories.map(item => item.value);
    [values[index], values[target]] = [values[target], values[index]];
    const result = await run(() => apiRequest<RemarkCategoryOption[]>("/settings/remark-categories/order", "PUT", { values }));
    if (result !== true) onToast({ message: result, tone: "error" });
  }

  return (
    <ModalShell labelledBy="categories-title" onClose={onClose} busy={busy}>
      <div className="modal-card grid max-w-2xl gap-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id="categories-title" className="text-lg font-bold text-slate-900">Action Taken categories</h2>
            <p className="mt-0.5 text-sm text-slate-600">Shown in this order in the forms. Pick one to rename, hide or move it.</p>
          </div>
          <button type="button" className="btn-muted h-10 shrink-0" onClick={onClose} disabled={busy}>Done</button>
        </div>

        <form onSubmit={add} className="grid gap-1" noValidate>
          <label htmlFor="new-category" className="sr-only">New category</label>
          <div className="flex gap-2">
            <input id="new-category" className="field h-10" value={newLabel} maxLength={120} placeholder="New category name"
              aria-invalid={error?.field === "new"} aria-describedby={error?.field === "new" ? "new-category-error" : undefined}
              onChange={event => { setNewLabel(event.target.value); if (error?.field === "new") setError(null); }} />
            <button type="submit" className="btn-primary h-10 shrink-0 gap-1" disabled={busy}><Plus size={16} aria-hidden="true" />Add</button>
          </div>
          {error?.field === "new" && <p id="new-category-error" className="text-sm text-red-700">{error.message}</p>}
        </form>

        <div role="group" aria-label="Categories" aria-busy={busy} className="flex max-h-72 flex-wrap gap-2 overflow-y-auto">
          {categories.map(item => (
            <button key={item.value} type="button" aria-pressed={item.value === selected} onClick={() => choose(item)}
              className={`inline-flex h-9 items-center gap-1.5 rounded-full border px-3 text-sm font-semibold ${
                item.value === selected ? "border-brand-700 bg-brand-700 text-white"
                  : item.active ? "border-slate-300 bg-white text-slate-800 hover:border-brand-300"
                  : "border-dashed border-slate-300 bg-slate-50 text-slate-600"}`}>
              {!item.active && <EyeOff size={14} aria-hidden="true" />}
              {item.label}
              {!item.active && <span className="sr-only">(hidden)</span>}
            </button>
          ))}
        </div>

        {current && (
          <section aria-label={`Edit ${current.label}`} className="grid gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-3">
            <form onSubmit={rename} className="grid gap-1" noValidate>
              <label htmlFor="category-name" className="text-sm font-semibold text-slate-800">Name</label>
              <div className="flex gap-2">
                <input id="category-name" className="field h-10" value={name} maxLength={120}
                  aria-invalid={error?.field === "name"} aria-describedby={error?.field === "name" ? "category-name-error" : undefined}
                  onChange={event => { setName(event.target.value); if (error?.field === "name") setError(null); }} />
                <button type="submit" className="btn-primary h-10 shrink-0" disabled={busy || name.trim() === current.label}>Save</button>
              </div>
              {error?.field === "name" && <p id="category-name-error" className="text-sm text-red-700">{error.message}</p>}
            </form>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className="btn-muted h-10 gap-1" disabled={busy || index === 0} onClick={() => void move(-1)}>
                <ArrowLeft size={15} aria-hidden="true" />Move earlier
              </button>
              <button type="button" className="btn-muted h-10 gap-1" disabled={busy || index === categories.length - 1} onClick={() => void move(1)}>
                Move later<ArrowRight size={15} aria-hidden="true" />
              </button>
              {current.locked
                ? <span className="inline-flex items-center gap-1 text-sm text-slate-600"><Lock size={14} aria-hidden="true" />Used by the app, so it can't be hidden</span>
                : current.active
                  ? <button type="button" className="btn-muted h-10 gap-1" disabled={busy} onClick={() => void setShown(false)}><EyeOff size={15} aria-hidden="true" />Hide</button>
                  : <button type="button" className="btn-muted h-10 gap-1" disabled={busy} onClick={() => void setShown(true)}><Eye size={15} aria-hidden="true" />Show again</button>}
            </div>
          </section>
        )}
      </div>
    </ModalShell>
  );
}
