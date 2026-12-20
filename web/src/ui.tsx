import { useCallback, useEffect, useState } from "react";
import { ApiError } from "./api";

export type Screen = { n: "login" } | { n: "invites" } | { n: "invite"; id: string } | { n: "rfqs" } | { n: "rfq"; id: string }
  | { n: "approvals" } | { n: "suppliers" } | { n: "audit" };
export type Go = (s: Screen) => void;

export const fmtDate = (d: string | null | undefined, tz?: string | null) =>
  d ? new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short", ...(tz ? { timeZone: tz } : {}) }).format(new Date(d)) : "No deadline";
export const fmtMoney = (n: number | null | undefined, cur: string) =>
  n == null ? "-" : new Intl.NumberFormat(undefined, { style: "currency", currency: cur }).format(n);

const RFQ_WORDS: Record<string, string> = { draft: "Draft", bid_pending: "Waiting for bid list approval", bid_approved: "Bid list approved, ready to send",
  open: "Open for quotes", closed: "Closed", awarding: "Being awarded", awarded: "Awarded", cancelled: "Cancelled" };
const QUOTE_WORDS: Record<string, string> = { none: "No quote yet", submitted: "Quote submitted", locked: "Quote locked" };
const SUP_WORDS: Record<string, string> = { candidate: "Candidate (not yet approved)", approved: "Approved", active: "Active", blocked: "Blocked" };
export const rfqWord = (s: string) => RFQ_WORDS[s] ?? s;
export const quoteWord = (s: string) => QUOTE_WORDS[s] ?? s;
export const supWord = (s: string | null) => (s ? SUP_WORDS[s] ?? s : "Unknown");

// Server errors are shown as returned: code plus message.
export const errText = (e: unknown) => e instanceof ApiError ? `${e.status} ${e.code}${e.message ? ": " + e.message : ""}` : "Network error";
export const ErrorMsg = ({ e }: { e: string }) => (e ? <p role="alert" className="error">{e}</p> : null);

export function useLoad<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const load = useCallback(() => { setError(""); return fn().then(setData, (e) => setError(errText(e))); }, deps);
  useEffect(() => { load(); }, [load]);
  return { data, error, reload: load };
}

// Run a server action, show its error, then reload.
export function useAction(after: () => unknown) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const run = async (f: () => Promise<unknown>) => {
    setError(""); setBusy(true);
    try { await f(); await after(); } catch (e) { setError(errText(e)); } finally { setBusy(false); }
  };
  return { run, error, busy };
}
