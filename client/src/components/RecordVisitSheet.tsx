import { Banknote, Check, DoorClosed, Handshake, NotebookPen, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { PaymentProofField, proofPayload, RemarkEvidenceField, remarkEvidencePayload, type PaymentProofUpload, type RemarkEvidence } from "./FieldEvidence";
import { PAYMENT_STATUSES, type PaymentStatus, type RemarkCategory, pickableRemarkCategories, useRemarkCategories } from "../constants/remarkCategories";
import { apiRequest } from "../services/api";
import { newRequestId } from "../services/requestId";

export interface VisitLoan {
  id: number;
  memberName: string;
  loanAccountNo: string;
  total: number;
}

export type VisitOutcome = "paid" | "promised" | "not_home" | "other";

/** What the list needs after a save: which loan, how much was paid (0 for a visit), and a line for the toast. */
export interface SavedVisit {
  loanId: number;
  amount: number;
  message: string;
}

const OUTCOMES: { value: VisitOutcome; label: string; icon: JSX.Element }[] = [
  { value: "paid", label: "Paid", icon: <Banknote size={20} aria-hidden="true" /> },
  { value: "promised", label: "Promised to pay", icon: <Handshake size={20} aria-hidden="true" /> },
  { value: "not_home", label: "Not home", icon: <DoorClosed size={20} aria-hidden="true" /> },
  { value: "other", label: "Other", icon: <NotebookPen size={20} aria-hidden="true" /> }
];

const NOTE_HINT: Record<VisitOutcome, string> = {
  paid: "Optional",
  promised: "When will they pay? e.g. Friday after payday",
  not_home: "Optional, e.g. left a message with a relative",
  other: "Describe what happened"
};

const peso = new Intl.NumberFormat("en-PH", { style: "currency", currency: "PHP", minimumFractionDigits: 2 });

function nowForInput(): string {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

/**
 * One form for a field visit, opened from the Today list. The outcome comes first; only a payment asks
 * for amount, OR number, type and proof. It saves to the same places as the loan page's two forms:
 * a payment, and/or an action taken (a note on a payment is saved as a Partially Paid / Fully Paid action).
 */
export function RecordVisitSheet({ loan, canPay, canRemark, onClose, onSaved }: {
  loan: VisitLoan;
  canPay: boolean;
  canRemark: boolean;
  onClose: () => void;
  onSaved: (saved: SavedVisit) => void;
}) {
  const choices = OUTCOMES.filter(item => (item.value === "paid" ? canPay : canRemark));
  const [outcome, setOutcome] = useState<VisitOutcome | "">(choices.length === 1 ? choices[0].value : "");
  const [amount, setAmount] = useState("");
  const [orNo, setOrNo] = useState("");
  const [paymentStatus, setPaymentStatus] = useState<PaymentStatus | "">("");
  const [collectedAt, setCollectedAt] = useState(nowForInput());
  const [paymentProof, setPaymentProof] = useState<PaymentProofUpload | null>(null);
  const [category, setCategory] = useState<RemarkCategory>("others");
  const remarkCategoryList = useRemarkCategories();
  const [note, setNote] = useState("");
  const [evidence, setEvidence] = useState<RemarkEvidence | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  // One id per sheet: a double tap or a retry returns the saved payment instead of a second one.
  const requestId = useRef(newRequestId());
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const previousFocus = document.activeElement as HTMLElement | null;
    const dialog = dialogRef.current;
    dialog?.showModal();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      dialog?.close();
      document.body.style.overflow = previousOverflow;
      previousFocus?.focus();
    };
  }, []);

  function close() {
    if (!saving) onClose();
  }

  async function saveRemark(remark: string, remarkCategory: string) {
    await apiRequest(`/loans/${loan.id}/remarks`, "POST", { remark, remarkCategory, ...remarkEvidencePayload(evidence, false) });
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (saving) return;
    if (!outcome) { setError("Choose what happened."); return; }
    const text = note.trim();

    if (outcome === "paid") {
      const value = Number(amount);
      if (!Number.isFinite(value) || value <= 0) { setError("Enter a valid payment amount."); return; }
      if (!orNo.trim()) { setError("Enter the OR number."); return; }
      if (orNo.trim().length > 80) { setError("OR number is too long."); return; }
      if (!paymentStatus) { setError("Choose the payment type."); return; }
      if (!paymentProof) { setError("Add a photo or an attachment as proof of payment."); return; }
      setSaving(true);
      setError("");
      try {
        await apiRequest(`/loans/${loan.id}/payments`, "POST", {
          amount: value, orNo: orNo.trim(), collectedAt, paymentStatus, proof: proofPayload(paymentProof), requestId: requestId.current
        });
      } catch (e) {
        setError(e instanceof Error ? e.message : "Unable to record payment.");
        setSaving(false);
        return;
      }
      let message = `Payment saved · ${loan.memberName}`;
      if (text && canRemark) {
        try {
          await saveRemark(text, paymentStatus === "settled" ? "fully_paid" : "partially_paid");
        } catch {
          message = `Payment saved · ${loan.memberName}. The note could not be saved; add it from the loan page.`;
        }
      }
      setSaving(false);
      onSaved({ loanId: loan.id, amount: value, message });
      return;
    }

    if ((outcome === "promised" || outcome === "other") && !text) {
      setError(outcome === "promised" ? "Write when they promised to pay." : "Describe what happened.");
      return;
    }
    const remarkCategory = outcome === "promised" ? "promised_to_pay" : outcome === "not_home" ? "visited" : category;
    const remark = outcome === "not_home" ? (text ? `Not home: ${text}` : "Not home") : text;
    setSaving(true);
    setError("");
    try {
      await saveRemark(remark, remarkCategory);
      setSaving(false);
      onSaved({ loanId: loan.id, amount: 0, message: `Visit saved · ${loan.memberName}` });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to save the visit.");
      setSaving(false);
    }
  }

  const choiceClass = (chosen: boolean) =>
    `flex h-12 items-center gap-2 rounded-xl border px-3 text-left text-sm font-semibold leading-tight transition ${
      chosen ? "border-brand-600 bg-brand-100 text-brand-700 ring-1 ring-brand-600" : "border-slate-300 bg-white text-slate-700 hover:border-slate-400"
    }`;

  return createPortal(
    <dialog ref={dialogRef} aria-labelledby="record-visit-title"
      className="modal-card form-sheet fixed inset-0 m-auto max-h-[90dvh] w-[calc(100%-2rem)] max-w-xl overflow-y-auto backdrop:bg-slate-900/50 backdrop:backdrop-blur-[3px]"
      onCancel={event => { event.preventDefault(); close(); }}>
      <div className="mb-4 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id="record-visit-title" className="text-lg font-semibold">Record visit</h2>
          <p className="mt-0.5 break-words text-xs text-slate-600">{loan.memberName} · {loan.loanAccountNo} · <span className="whitespace-nowrap">Due {peso.format(loan.total || 0)}</span></p>
        </div>
        <button type="button" className="btn-muted h-11 w-11 shrink-0 p-0" aria-label="Close" disabled={saving} onClick={close}>
          <X size={18} aria-hidden="true" />
        </button>
      </div>

      <form className="grid gap-3" onSubmit={handleSubmit} noValidate>
        <fieldset className="min-w-0">
          <legend className="mb-1.5 text-sm font-medium text-black/80">What happened?</legend>
          <div className="grid grid-cols-2 gap-2">
            {choices.map(item => (
              <button key={item.value} type="button" aria-pressed={outcome === item.value} className={choiceClass(outcome === item.value)}
                onClick={() => { setOutcome(item.value); setError(""); }}>
                {item.icon}{item.label}
              </button>
            ))}
          </div>
        </fieldset>

        {outcome === "paid" && <>
          <div className="grid grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] gap-2">
            <label className="grid gap-1 text-sm font-medium text-black/80">
              Amount
              <span className="relative block">
                <span aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-lg font-bold text-slate-500">₱</span>
                <input className="field h-12 pl-8 text-lg font-bold" type="number" inputMode="decimal" min="0.01" step="0.01"
                  value={amount} onChange={event => setAmount(event.target.value)} />
              </span>
            </label>
            <label className="grid gap-1 text-sm font-medium text-black/80">
              OR Number
              <input className="field h-12" value={orNo} maxLength={80} onChange={event => setOrNo(event.target.value)} />
            </label>
          </div>
          <fieldset className="min-w-0">
            <legend className="mb-1 text-sm font-medium text-black/80">Payment Type</legend>
            <div className="grid grid-cols-2 gap-2">
              {PAYMENT_STATUSES.map(status => {
                const chosen = paymentStatus === status.value;
                return (
                  <label key={status.value}
                    className={`flex h-12 cursor-pointer items-center justify-center gap-1.5 rounded-xl border px-2 text-sm font-semibold transition focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-brand-600 ${
                      chosen ? "border-brand-600 bg-brand-100 text-brand-700 ring-1 ring-brand-600" : "border-slate-300 bg-white text-slate-700"
                    }`}>
                    <input type="radio" name="visit-payment-type" className="sr-only" value={status.value} checked={chosen}
                      onChange={() => setPaymentStatus(status.value as PaymentStatus)} />
                    {chosen && <Check size={16} aria-hidden="true" className="shrink-0" />}
                    {status.label}
                  </label>
                );
              })}
            </div>
          </fieldset>
          <label className="grid gap-1 text-sm font-medium text-black/80">
            Payment Date/Time
            <input className="field h-12" type="datetime-local" value={collectedAt} onChange={event => setCollectedAt(event.target.value)} />
          </label>
          <PaymentProofField proof={paymentProof} onChange={setPaymentProof} disabled={saving} />
        </>}

        {outcome === "other" && (
          <label className="grid gap-1 text-sm font-medium text-black/80">
            Action taken
            <select className="field h-12" value={category} onChange={event => setCategory(event.target.value as RemarkCategory)}>
              {pickableRemarkCategories(remarkCategoryList, category).map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
            </select>
          </label>
        )}

        {outcome && (outcome !== "paid" || canRemark) && (
          <label className="grid gap-1 text-sm font-medium text-black/80">
            Note
            <textarea className="field min-h-[4.5rem] py-2.5" rows={2} maxLength={1000} placeholder={NOTE_HINT[outcome]}
              value={note} onChange={event => setNote(event.target.value)} />
          </label>
        )}

        {outcome && outcome !== "paid" && <RemarkEvidenceField proof={evidence} onChange={setEvidence} disabled={saving} />}

        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}

        {!outcome && <p id="record-visit-hint" className="text-center text-sm text-slate-600">Choose what happened first.</p>}
        <button type="submit" className="btn-primary h-12 w-full" disabled={saving || !outcome} aria-describedby={!outcome ? "record-visit-hint" : undefined}>
          {saving ? "Saving..." : outcome === "paid" ? "Save payment" : "Save visit"}
        </button>
      </form>
    </dialog>,
    document.body
  );
}
