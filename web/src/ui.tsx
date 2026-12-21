import { useCallback, useEffect, useState } from "react";
import { ApiError, api } from "./api";

export type Screen = { n: "login" } | { n: "invites" } | { n: "invite"; id: string } | { n: "rfqs" } | { n: "rfq"; id: string } | { n: "rfqNew" }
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
// Server clock offset (ms), set by useServerClock; used for deadline inputs and the DEADLINE_NOT_FUTURE message.
let clockOffset = 0;
const pad = (n: number) => String(n).padStart(2, "0");
const localInput = (t: number) => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
export const deadlineMsg = () => `Server time: ${fmtDate(new Date(Date.now() + clockOffset).toISOString())}; deadline must be after this.`;
// Fetch GET /api/time on mount. min = server now, def = server now + 7 days (both datetime-local strings).
export function useServerClock() {
  const [, tick] = useState(0);
  useEffect(() => { api<{ now: string }>("/time").then((r) => { clockOffset = Date.parse(r.now) - Date.now(); tick((n) => n + 1); }, () => {}); }, []);
  const now = Date.now() + clockOffset;
  return { min: localInput(now), def: localInput(now + 7 * 864e5), msg: deadlineMsg(), isFuture: (v: string) => new Date(v).getTime() > Date.now() + clockOffset };
}
export const errText = (e: unknown) => e instanceof ApiError && e.code === "DEADLINE_NOT_FUTURE" ? deadlineMsg() : e instanceof ApiError ? `${e.status} ${e.code}${e.message ? ": " + e.message : ""}` : "Network error";
export const ErrorMsg = ({ e }: { e: string }) => (e ? <p role="alert" className="banner error">{e.startsWith("Server time") ? e : <><strong>Something went wrong.</strong> {e}</>}</p> : null);
export const Ok = ({ text }: { text: string }) => (text ? <p role="status" className="banner ok">{text}</p> : null);
export const Loading = ({ what = "Loading" }: { what?: string }) => <p role="status" className="loading"><span className="spin" aria-hidden="true" />{what}...</p>;
export const Empty = ({ title, hint }: { title: string; hint?: string }) => <div className="empty"><strong>{title}</strong>{hint && <span>{hint}</span>}</div>;
export const Card = ({ title, aside, children }: { title?: string; aside?: React.ReactNode; children: React.ReactNode }) => (
  <section className="card">{(title || aside) && <div className="card-head">{title && <h3>{title}</h3>}{aside}</div>}{children}</section>);
export const PageHead = ({ title, sub, back }: { title: string; sub?: string; back?: React.ReactNode }) => (
  <div className="page-head">{back}<h2>{title}</h2>{sub && <p className="sub">{sub}</p>}</div>);
export const Table = ({ children, caption }: { children: React.ReactNode; caption?: string }) => (
  <div className="table-wrap" tabIndex={0} role="region" aria-label={caption ?? "Table"}><table>{caption && <caption className="sr">{caption}</caption>}{children}</table></div>);
export const Pill = ({ kind, children }: { kind: string; children: React.ReactNode }) => <span className={`pill p-${kind}`}>{children}</span>;
export const RfqPill = ({ s }: { s: string }) => <Pill kind={s}>{rfqWord(s)}</Pill>;
export const QuotePill = ({ s }: { s: string }) => <Pill kind={"q-" + s}>{quoteWord(s)}</Pill>;
export const SupPill = ({ s }: { s: string | null }) => <Pill kind={"s-" + (s ?? "none")}>{supWord(s)}</Pill>;
// Show a name; if the server did not send one, fall back to a short id.
export const nameOr = (name: string | null | undefined, id?: string | null) => name || (id ? id.slice(-6) : "-");
const REL = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
// Client-clock cue only; the server decides what is actually open or closed.
export function dueCue(d: string | null | undefined): { text: string; soon: boolean } | null {
  if (!d) return null;
  const ms = new Date(d).getTime() - Date.now(), h = Math.round(ms / 3600000);
  if (ms < 0) return { text: "Deadline passed", soon: false };
  if (h < 1) return { text: "Due in " + REL.format(Math.max(1, Math.round(ms / 60000)), "minute").replace(/^in /, ""), soon: true };
  return { text: h < 48 ? "Due " + REL.format(h, "hour") : "Due " + REL.format(Math.round(h / 24), "day"), soon: ms <= 24 * 3600000 };
}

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
  const [ok, setOk] = useState("");
  const run = async (f: () => Promise<unknown>, okMsg = "") => {
    setError(""); setOk(""); setBusy(true);
    try { await f(); await after(); setOk(okMsg); } catch (e) { setError(errText(e)); } finally { setBusy(false); }
  };
  return { run, error, busy, ok };
}
