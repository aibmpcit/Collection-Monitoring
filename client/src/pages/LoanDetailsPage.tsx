import { newRequestId } from "../services/requestId";
import { useEscapeToClose } from "../hooks/useEscapeToClose";
import { ArrowLeft, Banknote, Camera, Check, ChevronDown, ClipboardCheck, Copy, FileText, MapPin, NotebookPen, Phone } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link, useSearchParams, useParams } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import { hasPermission } from "../services/permissions";
import { RecordVisitSheet, type SavedVisit } from "../components/RecordVisitSheet";
import { RemarkSummaryModal } from "../components/RemarkSummaryModal";
import { ToastNotification } from "../components/ToastNotification";
import { actionStatusClass, DEFAULT_REMARK_CATEGORY, getRemarkCategoryLabel, PAYMENT_STATUSES, paymentStatusLabel, type PaymentStatus, type RemarkCategory, pickableRemarkCategories, useRemarkCategories } from "../constants/remarkCategories";
import { apiBlobUrl, apiDownload, apiRequest } from "../services/api";
import { realAddress } from "../services/address";
import { fileToAttachment } from "../services/attachments";
import { MapLink, PaymentProofField, proofPayload, RemarkEvidenceField, remarkEvidencePayload, type PaymentProofUpload , type RemarkEvidence } from "../components/FieldEvidence";
import type { Loan, LoanPayment, LoanRemark } from "../types/models";
import { dayCount } from "../services/format";

interface LoanDetails extends Loan {
  cifKey: string;
  memberName: string;
  contactInfo: string;
  address: string;
}

const HISTORY_PAGE_SIZE = 8;

type ActivityFilter = "all" | "payments" | "remarks";
type ActivityEntry = { kind: "payment"; at: number; item: LoanPayment } | { kind: "remark"; at: number; item: LoanRemark };

const ACTIVITY_FILTERS: [ActivityFilter, string][] = [["all", "All"], ["payments", "Payments"], ["remarks", "Actions Taken"]];

/** ?tab=payments or ?tab=remarks opens the activity list on that kind; anything else shows both. */
function filterFromTab(tab: string | null): ActivityFilter {
  return tab === "payments" ? "payments" : tab === "remarks" || tab === "actions" ? "remarks" : "all";
}

function timeOf(value: string): number {
  const time = new Date(value).getTime();
  return Number.isNaN(time) ? 0 : time;
}

/** Shown as one-tap buttons at the top of the Add Action Taken form. */
const QUICK_REMARK_CATEGORIES: RemarkCategory[] = ["visited", "promised_to_pay", "follow_up_collection", "rescheduled_payment"];

const pesoFormatter = new Intl.NumberFormat("en-PH", {
  style: "currency",
  currency: "PHP",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2
});

function formatCurrency(value: number): string {
  return pesoFormatter.format(value || 0);
}

function formatDate(value: string): string {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? "-" : parsed.toLocaleDateString();
}

function formatDateTime(value: string): string {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? "-" : parsed.toLocaleString();
}

function getLocalDateTimeInputValue(): string {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function toLocalDateTimeInputValue(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return getLocalDateTimeInputValue();
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

/** The Branch page tab to return to; anything unknown goes back to Payments. */
function branchBackTab(tab: string | null) {
  return tab === "actions" || tab === "settled" ? tab : "payments";
}

export function LoanDetailsPage() {
  const { user } = useAuth();
  // Collectors and LAS work on phones: a Call / Record visit bar at the bottom instead of the add buttons.
  const isFieldUser = user?.role === "staff" || user?.role === "las";
  const { loanId = "0" } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const numericLoanId = Number(loanId);
  const [loan, setLoan] = useState<LoanDetails | null>(null);
  const [loanCardOpen, setLoanCardOpen] = useState(false);
  const [visitOpen, setVisitOpen] = useState(false);
  const [remarks, setRemarks] = useState<LoanRemark[]>([]);
  const [payments, setPayments] = useState<LoanPayment[]>([]);
  const [activityFilter, setActivityFilter] = useState<ActivityFilter>(filterFromTab(searchParams.get("tab")));
  const [activityPage, setActivityPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [remarksLoading, setRemarksLoading] = useState(false);
  const [paymentsLoading, setPaymentsLoading] = useState(false);
  const [remarksSubmitting, setRemarksSubmitting] = useState(false);
  const [paymentsSubmitting, setPaymentsSubmitting] = useState(false);
  const [remarkError, setRemarkError] = useState("");
  const [paymentError, setPaymentError] = useState("");
  const [remarkInput, setRemarkInput] = useState("");
  const [remarkCategory, setRemarkCategory] = useState<RemarkCategory>(DEFAULT_REMARK_CATEGORY);
  const remarkCategoryList = useRemarkCategories();
  const [remarkProof, setRemarkProof] = useState<RemarkEvidence | null>(null);
  const [editingHasEvidence, setEditingHasEvidence] = useState(false);
  const [paymentAmount, setPaymentAmount] = useState("");
  const [paymentOrNo, setPaymentOrNo] = useState("");
  const [paymentStatus, setPaymentStatus] = useState<PaymentStatus | "">("");
  const [paymentProof, setPaymentProof] = useState<PaymentProofUpload | null>(null);
  // One id per payment form: a double tap or retry returns the saved payment instead of a second one.
  const paymentRequestId = useRef(newRequestId());
  const [editingPaymentHasProof, setEditingPaymentHasProof] = useState(false);
  const [paymentDateTime, setPaymentDateTime] = useState(getLocalDateTimeInputValue());
  const [paymentModalOpen, setPaymentModalOpen] = useState(false);
  const [remarkModalOpen, setRemarkModalOpen] = useState(false);
  const [editingPaymentId, setEditingPaymentId] = useState<number | null>(null);
  const [editingRemarkId, setEditingRemarkId] = useState<number | null>(null);
  const [confirmingRemarkDelete, setConfirmingRemarkDelete] = useState(false);
  const [summaryPayment, setSummaryPayment] = useState<LoanPayment | null>(null);
  const [summaryRemark, setSummaryRemark] = useState<LoanRemark | null>(null);
  const remarkDialogRef = useRef<HTMLDialogElement>(null);
  const paymentDialogRef = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!paymentModalOpen && !remarkModalOpen) return;
    const previousFocus = document.activeElement as HTMLElement | null;
    const dialog = paymentModalOpen ? paymentDialogRef.current : remarkDialogRef.current;
    dialog?.showModal();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      dialog?.close();
      document.body.style.overflow = previousOverflow;
      previousFocus?.focus();
    };
  }, [paymentModalOpen, remarkModalOpen]);
  useEffect(() => {
    setActivityFilter(filterFromTab(searchParams.get("tab")));
    setActivityPage(1);
  }, [numericLoanId, searchParams]);

  const origin = searchParams.get("from");
  const backLink =
    origin === "due-monitoring"
      ? { to: "/reports/overdue", label: "Back to Due Monitoring" }
      : origin === "settled"
        ? { to: "/loans?tab=settled", label: "Back to Settled Accounts" }
      : origin === "payments"
        ? { to: "/loans?tab=payments", label: "Back to Payments" }
        : origin === "remarks"
        ? { to: "/loans?tab=remarks", label: "Back to Actions Taken" }
        : origin === "today"
        ? { to: "/today", label: "Back to Today" }
        : origin === "branch"
        ? { to: `/branch?tab=${branchBackTab(searchParams.get("branchTab"))}`, label: "Back to Branch" }
        : { to: "/loans", label: "Back to Collections" };

  async function loadRemarks(targetLoanId: number) {
    setRemarksLoading(true);
    try {
      const data = await apiRequest<LoanRemark[]>(`/loans/${targetLoanId}/remarks`);
      setRemarks(data);
    } finally {
      setRemarksLoading(false);
    }
  }

  async function loadPayments(targetLoanId: number) {
    setPaymentsLoading(true);
    try {
      const data = await apiRequest<LoanPayment[]>(`/loans/${targetLoanId}/payments`);
      setPayments(data);
    } finally {
      setPaymentsLoading(false);
    }
  }

  useEffect(() => {
    if (!Number.isInteger(numericLoanId) || numericLoanId <= 0) {
      setLoan(null);
      setRemarks([]);
      setPayments([]);
      setError("Invalid loan selected.");
      setLoading(false);
      return;
    }

    async function fetchLoanWorkspace() {
      setLoanCardOpen(false);
      setActivityPage(1);
      setLoading(true);
      setError("");
      setMessage("");

      try {
        const [loanData, remarkData, paymentData] = await Promise.all([
          apiRequest<LoanDetails>(`/loans/${numericLoanId}`),
          apiRequest<LoanRemark[]>(`/loans/${numericLoanId}/remarks`),
          apiRequest<LoanPayment[]>(`/loans/${numericLoanId}/payments`)
        ]);
        setLoan(loanData);
        setRemarks(remarkData);
        setPayments(paymentData);
      } catch (e) {
        setLoan(null);
        setRemarks([]);
        setPayments([]);
        setError(e instanceof Error ? e.message : "Unable to load loan details.");
      } finally {
        setLoading(false);
      }
    }

    void fetchLoanWorkspace();
  }, [numericLoanId]);

  useEffect(() => {
    const requestedId = Number(searchParams.get("paymentId"));
    if (loading || loan?.id !== numericLoanId || !Number.isInteger(requestedId) || requestedId <= 0) return;
    const payment = payments.find(item => item.id === requestedId);
    if (payment) {
      setActivityFilter("payments");
      setSummaryPayment(payment);
    }
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete("paymentId");
    setSearchParams(nextParams, { replace: true });
  }, [loading, loan, numericLoanId, payments, searchParams, setSearchParams]);

  async function handleAddRemark(event: React.FormEvent) {
    event.preventDefault();
    if (!loan || remarksSubmitting) return;

    const remark = remarkInput.trim();
    if (!remark) {
      setRemarkError("Enter an action taken.");
      return;
    }

    setRemarksSubmitting(true);
    setRemarkError("");
    setMessage("");
    try {
      await apiRequest(`/loans/${loan.id}/remarks${editingRemarkId ? `/${editingRemarkId}` : ""}`, editingRemarkId ? "PATCH" : "POST", { remark, remarkCategory, ...remarkEvidencePayload(remarkProof, Boolean(editingRemarkId)) });
      setRemarkInput("");
      setRemarkProof(null);
      setEditingRemarkId(null);
      setEditingHasEvidence(false);
      setRemarkModalOpen(false);
      setMessage(editingRemarkId ? "Action taken updated." : "Action taken added.");
      try {
        await loadRemarks(loan.id);
        setActivityPage(1);
      } catch {
        setError("Action taken was added, but the actions taken list could not be refreshed. Reload the page to see it.");
      }
    } catch (e) {
      setRemarkError(e instanceof Error ? e.message : "Unable to add action taken.");
    } finally {
      setRemarksSubmitting(false);
    }
  }

  async function handleDeleteRemark() {
    if (!loan || !editingRemarkId || remarksSubmitting) return;
    setRemarksSubmitting(true);
    setRemarkError("");
    try {
      await apiRequest(`/loans/${loan.id}/remarks/${editingRemarkId}`, "DELETE");
      setEditingRemarkId(null);
      setEditingHasEvidence(false);
      setConfirmingRemarkDelete(false);
      setRemarkModalOpen(false);
      setMessage("Action taken deleted.");
      await loadRemarks(loan.id)
        .catch(() => setError("Action taken was deleted, but the list could not be refreshed. Reload the page."));
    } catch (e) {
      setRemarkError(e instanceof Error ? e.message : "Unable to delete action taken.");
    } finally {
      setRemarksSubmitting(false);
    }
  }

  async function openPaymentProof(paymentId: number, proof: { kind: string; fileName: string }) {
    if (!loan) return;
    const path = `/loans/${loan.id}/payments/${paymentId}/proof`;
    try {
      // Photos open in a new tab; attached files download.
      if (proof.kind === "photo") window.open(await apiBlobUrl(path), "_blank", "noopener");
      else await apiDownload(path, proof.fileName);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to open the payment proof.");
    }
  }

  async function handleAddPayment(event: React.FormEvent) {
    event.preventDefault();
    if (!loan || paymentsSubmitting) return;

    const amount = Number(paymentAmount);
    const orNo = paymentOrNo.trim();
    if (!Number.isFinite(amount) || amount <= 0) {
      setPaymentError("Enter a valid payment amount.");
      return;
    }
    if (!orNo) {
      setPaymentError("Enter the OR number.");
      return;
    }
    if (orNo.length > 80) {
      setPaymentError("OR number is too long.");
      return;
    }
    if (!paymentStatus) {
      setPaymentError("Choose the payment type.");
      return;
    }
    if (!paymentProof && !(editingPaymentId && editingPaymentHasProof)) {
      setPaymentError("Add a photo or an attachment, with location, as proof of payment.");
      return;
    }

    setPaymentsSubmitting(true);
    setPaymentError("");
    setMessage("");
    try {
      await apiRequest(`/loans/${loan.id}/payments${editingPaymentId ? `/${editingPaymentId}` : ""}`, editingPaymentId ? "PATCH" : "POST", {
        amount,
        orNo,
        collectedAt: paymentDateTime,
        paymentStatus,
        proof: proofPayload(paymentProof),
        ...(editingPaymentId ? {} : { requestId: paymentRequestId.current })
      });
      paymentRequestId.current = newRequestId();
      setPaymentAmount("");
      setPaymentProof(null);
      setPaymentOrNo("");
      setPaymentDateTime(getLocalDateTimeInputValue());
      setEditingPaymentId(null);
      setPaymentModalOpen(false);
      setMessage(editingPaymentId ? "Payment updated." : "Payment recorded.");
      try {
        await loadPayments(loan.id);
        setActivityPage(1);
        // The loan's status follows its newest payment.
        setLoan(await apiRequest<LoanDetails>(`/loans/${loan.id}`));
      } catch {
        setError("Payment was recorded, but the payment list could not be refreshed. Reload the page to see it.");
      }
    } catch (e) {
      setPaymentError(e instanceof Error ? e.message : "Unable to record payment.");
    } finally {
      setPaymentsSubmitting(false);
    }
  }

  function openAddPayment() {
    setPaymentError("");
    setEditingPaymentId(null);
    setPaymentAmount("");
    setPaymentOrNo("");
    setPaymentStatus("");
    setPaymentProof(null);
    setEditingPaymentHasProof(false);
    setPaymentDateTime(getLocalDateTimeInputValue());
    paymentRequestId.current = newRequestId();
    setPaymentModalOpen(true);
  }

  function openAddRemark() {
    setRemarkError("");
    setEditingRemarkId(null);
    setEditingHasEvidence(false);
    setRemarkInput("");
    setRemarkCategory(DEFAULT_REMARK_CATEGORY);
    setRemarkProof(null);
    setRemarkModalOpen(true);
  }

  function startEditPayment(item: LoanPayment) {
    setEditingPaymentId(item.id);
    setPaymentAmount(String(item.amount));
    setPaymentOrNo(item.orNo || "");
    setPaymentStatus(item.paymentStatus === "settled" || item.paymentStatus === "partial" ? item.paymentStatus : "");
    setPaymentProof(null);
    setEditingPaymentHasProof(Boolean(item.proof));
    setPaymentDateTime(toLocalDateTimeInputValue(item.collectedAt));
    setPaymentError("");
    paymentRequestId.current = newRequestId();
    setPaymentModalOpen(true);
  }

  function startEditRemark(item: LoanRemark) {
    setEditingRemarkId(item.id);
    setEditingHasEvidence(Boolean(item.attachmentName || item.photo));
    setConfirmingRemarkDelete(false);
    setRemarkInput(item.remark);
    setRemarkCategory(item.remarkCategory as RemarkCategory);
    setRemarkError("");
    setRemarkProof(null);
    setRemarkModalOpen(true);
  }

  // After Record visit: the new payment or action shows at the top, and the loan's status follows a payment.
  async function handleVisitSaved(saved: SavedVisit) {
    setVisitOpen(false);
    setMessage(saved.message);
    if (!loan) return;
    try {
      const [loanData, remarkData, paymentData] = await Promise.all([
        apiRequest<LoanDetails>(`/loans/${loan.id}`),
        apiRequest<LoanRemark[]>(`/loans/${loan.id}/remarks`),
        apiRequest<LoanPayment[]>(`/loans/${loan.id}/payments`)
      ]);
      setLoan(loanData);
      setRemarks(remarkData);
      setPayments(paymentData);
      setActivityPage(1);
    } catch {
      setError("The visit was saved, but the page could not be refreshed. Reload the page to see it.");
    }
  }

  async function copyPhone() {
    try {
      await navigator.clipboard.writeText(phone);
      setMessage("Phone number copied.");
    } catch {
      setError("Could not copy the number.");
    }
  }

  // A number to dial from the contact text, which may also hold names or a second number.
  const phone = loan?.contactInfo?.match(/\+?\d[\d\s-]{5,}\d/)?.[0].replace(/[\s-]/g, "") ?? "";
  const canAddPayment = hasPermission(user, "add_payments");
  const canAddRemark = hasPermission(user, "add_remarks");
  const amountDue = loan ? Number(loan.principalDue) + Number(loan.interest) + Number(loan.penaltyDue) : 0;
  const dues = loan ? [
    { label: "Principal", value: Number(loan.principalDue) || 0, color: "bg-brand-600" },
    { label: "Interest", value: Number(loan.interest) || 0, color: "bg-brand-300" },
    { label: "Penalty", value: Number(loan.penaltyDue) || 0, color: "bg-secondary-500" }
  ] : [];
  const pastMaturity = Boolean(loan && loan.status !== "closed" && timeOf(loan.maturityDate) > 0 && timeOf(loan.maturityDate) < Date.now());
  const address = realAddress(loan?.address);
  // Payments and actions taken in one list, newest first.
  const activity: ActivityEntry[] = [
    ...(activityFilter === "remarks" ? [] : payments.map(item => ({ kind: "payment" as const, at: timeOf(item.collectedAt), item }))),
    ...(activityFilter === "payments" ? [] : remarks.map(item => ({ kind: "remark" as const, at: timeOf(item.createdAt), item })))
  ].sort((a, b) => b.at - a.at);
  const activityPages = Math.max(1, Math.ceil(activity.length / HISTORY_PAGE_SIZE));
  const currentActivityPage = Math.min(activityPage, activityPages);
  const activityOnPage = activity.slice((currentActivityPage - 1) * HISTORY_PAGE_SIZE, currentActivityPage * HISTORY_PAGE_SIZE);

  // Escape closes the payment summary (the forms are native dialogs).
  useEscapeToClose(Boolean(summaryPayment), () => setSummaryPayment(null));

  if (loading) {
    return (
      <main className="page-shell">
        <section className="panel p-5 text-sm text-slate-700">Loading loan details...</section>
      </main>
    );
  }

  return (
    <main className={`page-shell ${isFieldUser ? "pb-24 lg:pb-0" : ""}`}>
      {loan && summaryPayment && createPortal(
        <section className="modal-shell" role="dialog" aria-modal="true" aria-labelledby="payment-summary-title"
          onMouseDown={event => { if (event.target === event.currentTarget) setSummaryPayment(null); }}>
          <div className="modal-card max-w-3xl">
            <div className="flex items-center justify-between gap-3">
              <h2 id="payment-summary-title" className="text-xl font-semibold">Payment Summary</h2>
              <button type="button" autoFocus className="btn-muted" onClick={() => setSummaryPayment(null)}>Close</button>
            </div>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <Detail label="Amount" value={formatCurrency(summaryPayment.amount)} />
              <Detail label="Payment ID" value={summaryPayment.paymentId} />
              <Detail label="OR Number" value={summaryPayment.orNo || "-"} />
              <Detail label="Collected By" value={summaryPayment.collectedBy || "System"} />
              <Detail label="Collected At" value={formatDateTime(summaryPayment.collectedAt)} />
              <Detail label="Member Name" value={loan.memberName} />
              <Detail label="CIF Key" value={loan.cifKey} />
              <Detail label="Loan Account No" value={loan.loanAccountNo} />
              <Detail label="Loan Type" value={loan.loanType} />
            </div>
          </div>
        </section>, document.body
      )}
      {loan && summaryRemark && <RemarkSummaryModal
        open
        remark={summaryRemark.remark}
        category={summaryRemark.remarkCategory}
        createdAt={summaryRemark.createdAt}
        createdBy={summaryRemark.createdBy}
        member={{ name: loan.memberName, cifKey: loan.cifKey, contact: loan.contactInfo, address: loan.address }}
        loan={{ accountNo: loan.loanAccountNo, type: loan.loanType, status: loan.status, maturityDate: formatDate(loan.maturityDate) }}
        attachmentName={summaryRemark.attachmentName}
        photo={summaryRemark.photo}
        photoPath={`/loans/${loan.id}/remarks/${summaryRemark.id}/photo`}
        onDownload={summaryRemark.attachmentName ? () => void apiDownload(
          `/loans/${loan.id}/remarks/${summaryRemark.id}/attachment`, summaryRemark.attachmentName || "attachment"
        ).catch(e => setError(e instanceof Error ? e.message : "Unable to download attachment")) : undefined}
        onClose={() => setSummaryRemark(null)}
      />}
      {paymentModalOpen && createPortal(
        <dialog ref={paymentDialogRef} aria-labelledby="payment-modal-title"
          className="modal-card form-sheet fixed inset-0 m-auto max-h-[90dvh] w-[calc(100%-2rem)] max-w-xl overflow-y-auto backdrop:bg-slate-900/50 backdrop:backdrop-blur-[3px]"
          onCancel={event => { event.preventDefault(); if (!paymentsSubmitting) { setPaymentModalOpen(false); setEditingPaymentId(null); } }}>
          <div className="mb-4 flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 id="payment-modal-title" className="text-lg font-semibold">{editingPaymentId ? "Edit Payment" : "Add Payment"}</h2>
              {loan && <p className="mt-0.5 break-words text-xs text-slate-600">{loan.memberName} · {loan.loanAccountNo}</p>}
            </div>
            <button type="button" className="btn-muted h-11 shrink-0 sm:h-10" disabled={paymentsSubmitting} onClick={() => { setPaymentModalOpen(false); setEditingPaymentId(null); }}>Close</button>
          </div>
              <form className="grid gap-3 sm:grid-cols-2" onSubmit={handleAddPayment}>
                <label className="grid gap-1 text-sm font-medium text-black/80">
                  Amount
                  <span className="relative block">
                    <span aria-hidden="true" className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-xl font-bold text-slate-500 sm:text-sm sm:font-semibold">₱</span>
                    <input
                      className="field h-14 pl-10 text-2xl font-bold sm:h-10 sm:pl-9 sm:text-sm sm:font-normal"
                      type="number"
                      inputMode="decimal"
                      min="0.01"
                      step="0.01"
                      value={paymentAmount}
                      onChange={(event) => setPaymentAmount(event.target.value)}
                      required
                    />
                  </span>
                </label>
                <label className="grid gap-1 text-sm font-medium text-black/80">
                  OR Number
                  <input
                    className="field h-12 sm:h-10"
                    value={paymentOrNo}
                    onChange={(event) => setPaymentOrNo(event.target.value)}
                    placeholder="Official receipt number"
                    maxLength={80}
                    required
                  />
                </label>
                {/* Two large buttons instead of a dropdown: one tap in the field. The submit handler asks for a choice if none is made. */}
                <fieldset className="min-w-0">
                  <legend className="mb-1 text-sm font-medium text-black/80">Payment Type</legend>
                  <div className="grid grid-cols-2 gap-2">
                    {PAYMENT_STATUSES.map(status => {
                      const chosen = paymentStatus === status.value;
                      return (
                        <label key={status.value}
                          className={`flex h-12 cursor-pointer items-center justify-center gap-1.5 rounded-xl border px-2 text-sm font-semibold transition focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-brand-600 sm:h-10 ${
                            chosen ? "border-brand-600 bg-brand-100 text-brand-700 ring-1 ring-brand-600" : "border-slate-300 bg-white text-slate-700"
                          }`}>
                          <input type="radio" name="payment-type" className="sr-only" value={status.value} checked={chosen}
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
                  <input
                    className="field h-12 sm:h-10"
                    type="datetime-local"
                    value={paymentDateTime}
                    onChange={(event) => setPaymentDateTime(event.target.value)}
                    required
                  />
                </label>
                <div className="sm:col-span-2">
                  <PaymentProofField proof={paymentProof} onChange={setPaymentProof} hasExisting={Boolean(editingPaymentId) && editingPaymentHasProof} disabled={paymentsSubmitting} />
                </div>
                <div className="flex justify-stretch sm:col-span-2 sm:justify-end">
                  <button type="submit" className="btn-primary h-12 w-full sm:h-10 sm:w-auto" disabled={paymentsSubmitting}>
                    {paymentsSubmitting ? "Saving..." : editingPaymentId ? "Update Payment" : "Save Payment"}
                  </button>
                </div>
              </form>

              {paymentError && <p role="alert" className="mt-3 text-sm text-red-700">{paymentError}</p>}

        </dialog>, document.body
      )}
      {remarkModalOpen && createPortal(
        <dialog ref={remarkDialogRef} aria-labelledby="remark-modal-title"
          className="modal-card form-sheet fixed inset-0 m-auto max-h-[90dvh] w-[calc(100%-2rem)] max-w-xl overflow-y-auto backdrop:bg-slate-900/50 backdrop:backdrop-blur-[3px]"
          onCancel={event => { event.preventDefault(); if (!remarksSubmitting) { setRemarkModalOpen(false); setEditingRemarkId(null); } }}>
          <div className="mb-4 flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 id="remark-modal-title" className="text-lg font-semibold">{editingRemarkId ? "Edit Action Taken" : "Add Action Taken"}</h2>
              {loan && <p className="mt-0.5 break-words text-xs text-slate-600">{loan.memberName} · {loan.loanAccountNo}</p>}
            </div>
            <button type="button" className="btn-muted h-11 shrink-0 sm:h-10" disabled={remarksSubmitting} onClick={() => { setRemarkModalOpen(false); setEditingRemarkId(null); }}>Close</button>
          </div>
              <form className="grid gap-3" onSubmit={handleAddRemark}>
                {/* The four categories collectors record most, one tap each; the full list stays in the dropdown below. */}
                <fieldset className="min-w-0">
                  <legend className="mb-1 text-sm font-medium text-black/80">Common actions</legend>
                  <div className="grid grid-cols-2 gap-2">
                    {QUICK_REMARK_CATEGORIES.map(value => {
                      const chosen = remarkCategory === value;
                      return (
                        <button key={value} type="button" aria-pressed={chosen} onClick={() => setRemarkCategory(value)}
                          className={`flex h-12 items-center justify-center gap-1.5 rounded-xl border px-2 text-center text-sm font-semibold leading-tight transition sm:h-10 ${
                            chosen ? "border-brand-600 bg-brand-100 text-brand-700 ring-1 ring-brand-600" : "border-slate-300 bg-white text-slate-700"
                          }`}>
                          {chosen && <Check size={16} aria-hidden="true" className="shrink-0" />}
                          {getRemarkCategoryLabel(value)}
                        </button>
                      );
                    })}
                  </div>
                </fieldset>
                <label className="grid gap-1 text-sm font-medium text-black/80">
                  Category
                  <select
                    className="field h-12 sm:h-10"
                    value={remarkCategory}
                    onChange={(event) => setRemarkCategory(event.target.value as RemarkCategory)}
                    required
                  >
                    {pickableRemarkCategories(remarkCategoryList, remarkCategory).map((item) => (
                      <option key={item.value} value={item.value}>
                        {item.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="grid gap-1 text-sm font-medium text-black/80">
                  What happened?
                  <textarea
                    className="field"
                    rows={4}
                    value={remarkInput}
                    onChange={(event) => setRemarkInput(event.target.value)}
                    placeholder="Describe the action taken..."
                    required
                  />
                </label>
                <RemarkEvidenceField proof={remarkProof} onChange={setRemarkProof} hasExisting={Boolean(editingRemarkId) && editingHasEvidence} disabled={remarksSubmitting} />
                <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-end">
                  {editingRemarkId && (confirmingRemarkDelete ? (
                    <div className="flex flex-wrap items-center gap-2 sm:mr-auto" role="group" aria-label="Confirm action taken deletion">
                      <span className="text-sm text-red-700">Delete this action taken?</span>
                      <button type="button" className="btn-danger h-9 px-3" disabled={remarksSubmitting} onClick={() => void handleDeleteRemark()}>Yes, delete</button>
                      <button type="button" className="btn-muted h-9 px-3" disabled={remarksSubmitting} onClick={() => setConfirmingRemarkDelete(false)}>Keep</button>
                    </div>
                  ) : (
                    <button type="button" className="btn-muted w-full text-red-700 sm:mr-auto sm:w-auto" disabled={remarksSubmitting} onClick={() => setConfirmingRemarkDelete(true)}>Delete Action Taken</button>
                  ))}
                  <button type="submit" className="btn-primary h-12 w-full sm:h-10 sm:w-auto" disabled={remarksSubmitting}>
                    {remarksSubmitting ? "Saving..." : editingRemarkId ? "Update Action Taken" : "Save Action Taken"}
                  </button>
                </div>
              </form>

              {remarkError && <p role="alert" className="mt-3 text-sm text-red-700">{remarkError}</p>}

        </dialog>, document.body
      )}
      <div className="grid gap-1">
        <Link to={backLink.to} className="inline-flex min-h-[2.75rem] items-center gap-1.5 justify-self-start text-sm font-semibold text-brand-700 lg:min-h-0">
          <ArrowLeft size={16} aria-hidden="true" />{backLink.label}
        </Link>
        {/* The member is the page title; the two add buttons sit at the top right (phones use the Record visit bar). */}
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="page-title break-words">{loan?.memberName || "Loan Details"}</h1>
            {loan && <p className="mt-0.5 break-words text-sm text-slate-600">{loan.loanAccountNo} · {loan.loanType}</p>}
            {loan && (
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <span className={loan.status === "overdue" ? "status-danger" : loan.status === "closed" ? "status-warning" : "status-success"}>
                  {loan.status === "overdue" ? (loan.parAge > 0 ? `Overdue ${dayCount(loan.parAge)}` : "Overdue") : loan.status === "closed" ? "Closed" : "Active"}
                </span>
                {loan.actionStatus && (
                  <span className={actionStatusClass(loan.actionStatus)}
                    title={`Latest payment${loan.actionStatusAt ? ` · ${formatDateTime(loan.actionStatusAt)}` : ""}${loan.actionStatusBy ? ` · ${loan.actionStatusBy}` : ""}`}>
                    {paymentStatusLabel(loan.actionStatus)}
                  </span>
                )}
              </div>
            )}
          </div>
          {loan && (canAddPayment || canAddRemark) && (
            <div className={`flex-wrap items-center gap-2 ${isFieldUser ? "hidden lg:flex" : "flex"}`}>
              {canAddRemark && <button type="button" className="btn-muted gap-1.5" onClick={openAddRemark}><NotebookPen size={16} aria-hidden="true" />Add Action Taken</button>}
              {canAddPayment && <button type="button" className="btn-primary gap-1.5" onClick={openAddPayment}><Banknote size={16} aria-hidden="true" />Add Payment</button>}
            </div>
          )}
        </header>
      </div>

      {error ? <ToastNotification message={error} tone="error" onClose={() => setError("")} />
        : message ? <ToastNotification message={message} tone="success" onClose={() => setMessage("")} /> : null}

      {loan && (
        // Desktop: amount and activity on the left, member and loan on the right. Phones: one column, in the
        // order amount, member, loan details, activity (the two column wrappers turn into plain contents).
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start">
          <div className="contents lg:grid lg:min-w-0 lg:gap-4">
            <section className="panel order-1 p-4" aria-label="Amount due">
              <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-slate-600">Amount due</p>
                  <p className="mt-1 break-words text-[1.625rem] font-bold leading-tight tracking-tight text-slate-900">{formatCurrency(amountDue)}</p>
                </div>
                <p className="text-sm text-slate-600">
                  Balance <span className="font-semibold text-slate-900">{formatCurrency(loan.loanBalance)}</span> of {formatCurrency(loan.loanAmount)} loan
                </p>
              </div>
              {amountDue > 0 && (
                <div className="mt-3 flex h-2.5 overflow-hidden rounded-full bg-slate-100" aria-hidden="true">
                  {dues.map(item => item.value > 0 && <span key={item.label} className={item.color} style={{ width: `${(item.value / amountDue) * 100}%` }} />)}
                </div>
              )}
              <dl className="mt-3 grid grid-cols-3 gap-2">
                {dues.map(item => (
                  <div key={item.label} className="min-w-0">
                    <dt className="flex items-center gap-1.5 text-xs font-semibold text-slate-600">
                      <span className={`h-2 w-2 shrink-0 rounded-full ${item.color}`} aria-hidden="true" />{item.label}
                    </dt>
                    <dd className="mt-0.5 break-words text-sm font-bold text-slate-900">{formatCurrency(item.value)}</dd>
                  </div>
                ))}
              </dl>
            </section>

            <section className="panel order-4 p-4" aria-labelledby="activity-title">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 id="activity-title" className="text-base font-semibold text-slate-900">Activity</h2>
                <div className="inline-flex rounded-xl bg-slate-100 p-1" role="tablist" aria-label="Loan activity">
                  {ACTIVITY_FILTERS.map(([value, label]) => {
                    const count = value === "all" ? payments.length + remarks.length : value === "payments" ? payments.length : remarks.length;
                    return (
                      <button key={value} type="button" role="tab" aria-selected={activityFilter === value}
                        className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                          activityFilter === value ? "bg-white text-brand-700 shadow-sm" : "text-slate-600 hover:text-slate-900"
                        }`}
                        onClick={() => { setActivityFilter(value); setActivityPage(1); }}>
                        {label}<span className="font-semibold text-slate-500">{count}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div role="tabpanel" aria-label={ACTIVITY_FILTERS.find(([value]) => value === activityFilter)?.[1]}>
                {(paymentsLoading || remarksLoading) && <p className="mt-3 text-sm text-slate-600">Loading activity...</p>}
                {activity.length === 0 && !paymentsLoading && !remarksLoading ? (
                  <p className="py-8 text-center text-sm text-slate-600">
                    {activityFilter === "payments" ? "No payments yet." : activityFilter === "remarks" ? "No actions taken yet." : "No payments or actions taken yet."}
                  </p>
                ) : (
                  <ol className="mt-2 divide-y divide-slate-100">
                    {activityOnPage.map(entry => entry.kind === "payment" ? (
                      <li key={`payment-${entry.item.id}`} className="flex gap-3 py-3">
                        <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-full bg-emerald-50 text-emerald-700" aria-hidden="true"><Banknote size={16} /></span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-start justify-between gap-2">
                            <button type="button" className="min-w-0 text-left text-sm font-semibold text-slate-900 hover:underline" onClick={() => setSummaryPayment(entry.item)}>
                              Payment · {formatCurrency(entry.item.amount)}
                              {entry.item.paymentStatus && <span className={`ml-2 align-middle ${actionStatusClass(entry.item.paymentStatus)}`}>{paymentStatusLabel(entry.item.paymentStatus)}</span>}
                            </button>
                            {entry.item.canEdit !== false && <button type="button" className="btn-muted h-8 shrink-0 px-3 text-xs" onClick={() => startEditPayment(entry.item)}>Edit</button>}
                          </div>
                          <p className="mt-0.5 text-xs text-slate-600">
                            OR {entry.item.orNo || "-"} · {entry.item.collectedBy || "System"} · {formatDateTime(entry.item.collectedAt)}
                          </p>
                          {entry.item.proof && (
                            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
                              <button type="button" className="inline-flex items-center gap-1 text-xs font-semibold text-brand-700 underline" onClick={() => void openPaymentProof(entry.item.id, entry.item.proof!)}>
                                {entry.item.proof.kind === "photo" ? <><Camera size={12} aria-hidden="true" />View photo</> : <><FileText size={12} aria-hidden="true" />Open {entry.item.proof.fileName}</>}
                              </button>
                              {entry.item.proof.latitude != null && entry.item.proof.longitude != null
                                && <MapLink point={{ ...entry.item.proof, latitude: entry.item.proof.latitude, longitude: entry.item.proof.longitude }} />}
                            </div>
                          )}
                        </div>
                      </li>
                    ) : (
                      <li key={`remark-${entry.item.id}`} className="flex gap-3 py-3">
                        <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-full bg-brand-100 text-brand-700" aria-hidden="true"><NotebookPen size={16} /></span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-start justify-between gap-2">
                            {/* Opens the action's summary, with its photo and attachment. */}
                            <button type="button" className="min-w-0 rounded text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-600" onClick={() => setSummaryRemark(entry.item)}>
                              <span className="block text-sm font-semibold text-slate-900 hover:underline">{getRemarkCategoryLabel(entry.item.remarkCategory)}</span>
                              <span className="mt-0.5 block break-words text-sm text-slate-700">{entry.item.remark}</span>
                            </button>
                            {entry.item.canEdit !== false && <button type="button" className="btn-muted h-8 shrink-0 px-3 text-xs" onClick={() => startEditRemark(entry.item)}>Edit</button>}
                          </div>
                          <p className="mt-0.5 text-xs text-slate-600">
                            {entry.item.createdBy} · {formatDateTime(entry.item.createdAt)}
                            {entry.item.photo && <span className="ml-2 inline-flex items-center gap-1 text-slate-500"><Camera size={12} aria-hidden="true" />Photo{entry.item.photo.latitude != null ? " · geotagged" : ""}</span>}
                            {entry.item.attachmentName && <span className="ml-2 inline-flex items-center gap-1 text-slate-500"><FileText size={12} aria-hidden="true" />File</span>}
                          </p>
                          {entry.item.location && <p className="mt-1 text-xs"><MapLink point={entry.item.location} /></p>}
                        </div>
                      </li>
                    ))}
                  </ol>
                )}
                <HistoryPagination label="Activity" page={currentActivityPage} pages={activityPages} onChange={setActivityPage} disabled={paymentsLoading || remarksLoading} />
              </div>
            </section>
          </div>

          <div className="contents lg:grid lg:gap-4">
            <section className="panel order-2 grid gap-3 p-4 text-sm" aria-labelledby="member-card-title">
              <h2 id="member-card-title" className="text-sm font-semibold text-slate-900">Member</h2>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-slate-500">Phone</p>
                  <p className="mt-0.5 break-words font-semibold text-slate-900">{loan.contactInfo || "No contact number on record"}</p>
                </div>
                {phone && (
                  <div className="flex shrink-0 gap-1.5">
                    {/* Field users call from the bar at the bottom of the phone screen. */}
                    <a href={`tel:${phone}`} className={`btn-muted h-9 gap-1.5 px-3 ${isFieldUser ? "hidden lg:inline-flex" : ""}`} aria-label={`Call ${loan.memberName}`}>
                      <Phone size={15} aria-hidden="true" />Call
                    </a>
                    <button type="button" className="btn-muted h-9 px-2.5" aria-label="Copy phone number" onClick={() => void copyPhone()}>
                      <Copy size={15} aria-hidden="true" />
                    </button>
                  </div>
                )}
              </div>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-slate-500">Address</p>
                  <p className={`mt-0.5 break-words ${address ? "text-slate-900" : "text-slate-500"}`}>{address || "No address on record"}</p>
                </div>
                {/* A placeholder such as "NA" has nowhere to show on a map. */}
                {address && (
                  <a className="btn-muted h-9 shrink-0 gap-1.5 px-3" target="_blank" rel="noopener noreferrer"
                    href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`}>
                    <MapPin size={15} aria-hidden="true" />Open in Maps
                  </a>
                )}
              </div>
              <div className="border-t border-slate-100 pt-3">
                <p className="text-xs font-semibold text-slate-500">CIF Key</p>
                <p className="mt-0.5 break-words font-semibold text-slate-900">{loan.cifKey || "-"}</p>
              </div>
            </section>

            <section className="panel order-3 p-4 text-sm" aria-labelledby="loan-card-title">
              {/* Phones: closed until tapped, so the activity stays near the top. Desktop: always open. */}
              <h2 id="loan-card-title" className="text-sm font-semibold text-slate-900">
                <button type="button" className="-my-2 flex min-h-[2.75rem] w-full items-center justify-between gap-2 text-left lg:hidden"
                  aria-expanded={loanCardOpen} aria-controls="loan-card-body" onClick={() => setLoanCardOpen(open => !open)}>
                  Loan details
                  <ChevronDown size={18} aria-hidden="true" className={`text-slate-500 transition-transform motion-reduce:transition-none ${loanCardOpen ? "rotate-180" : ""}`} />
                </button>
                <span className="hidden lg:inline">Loan</span>
              </h2>
              <dl id="loan-card-body" className={`${loanCardOpen ? "grid" : "hidden"} mt-3 gap-2.5 lg:grid`}>
                <LoanFact label="Loan Account No" value={loan.loanAccountNo} />
                <LoanFact label="Released" value={formatDate(loan.dateRelease)} />
                <LoanFact label="Matures" value={formatDate(loan.maturityDate)} tone={pastMaturity ? "danger" : undefined} />
                <LoanFact label="Loan amount" value={formatCurrency(loan.loanAmount)} />
                <LoanFact label="Balance" value={formatCurrency(loan.loanBalance)} />
                <LoanFact label="Next due" value={formatDate(loan.dueDate)} />
                <LoanFact label="PAR age" value={`${loan.parAge} ${loan.parAge === 1 ? "day" : "days"}`} />
                {loan.notes?.trim() && (
                  <div className="border-t border-slate-100 pt-2.5">
                    <dt className="text-xs font-semibold text-slate-500">Notes</dt>
                    <dd className="mt-0.5 whitespace-pre-line break-words text-slate-900">{loan.notes}</dd>
                  </div>
                )}
              </dl>
            </section>
          </div>
        </div>
      )}

      {/* Phones: call and record a visit from a bar that stays at the bottom. */}
      {loan && isFieldUser && (phone || canAddPayment || canAddRemark) && typeof document !== "undefined" && createPortal(
        <div role="group" aria-label="Record on this loan" className="field-action-bar fixed inset-x-4 z-[90] flex gap-2 lg:hidden">
          {phone && (
            <a href={`tel:${phone}`} className="btn-muted h-12 flex-1 gap-1.5 bg-white shadow-lg" aria-label={`Call ${loan.memberName}`}>
              <Phone size={18} aria-hidden="true" />Call
            </a>
          )}
          {(canAddPayment || canAddRemark) && (
            <button type="button" className="btn-primary h-12 flex-[2] gap-1.5 shadow-lg" onClick={() => setVisitOpen(true)}>
              <ClipboardCheck size={18} aria-hidden="true" />Record visit
            </button>
          )}
        </div>, document.body
      )}
      {loan && visitOpen && (
        <RecordVisitSheet loan={{ id: loan.id, memberName: loan.memberName, loanAccountNo: loan.loanAccountNo, total: amountDue }}
          canPay={canAddPayment} canRemark={canAddRemark} onClose={() => setVisitOpen(false)} onSaved={saved => void handleVisitSaved(saved)} />
      )}
    </main>
  );
}

function LoanFact({ label, value, tone }: { label: string; value: string; tone?: "danger" }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="shrink-0 text-xs font-semibold text-slate-500">{label}</dt>
      <dd className={`min-w-0 break-words text-right font-semibold ${tone === "danger" ? "text-red-700" : "text-slate-900"}`}>{value}</dd>
    </div>
  );
}

function Detail
({ label, value }: { label: string; value: string }) {
  return (
    <article className="surface-soft p-3">
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-600">{label}</p>
      <p className="mt-1 break-words text-sm font-semibold text-slate-900">{value}</p>
    </article>
  );
}

function HistoryPagination({ label, page, pages, onChange, disabled }: {
  label: string; page: number; pages: number; onChange: (page: number) => void; disabled: boolean;
}) {
  if (pages <= 1) return null;
  return <nav aria-label={label + " pagination"} className="mt-4 flex items-center justify-between gap-2">
    <button type="button" className="btn-muted" disabled={disabled || page <= 1} onClick={() => onChange(page - 1)}>Previous</button>
    <span className="text-sm text-slate-600" aria-live="polite">Page {page} of {pages}</span>
    <button type="button" className="btn-muted" disabled={disabled || page >= pages} onClick={() => onChange(page + 1)}>Next</button>
  </nav>;
}
