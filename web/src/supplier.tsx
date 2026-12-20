import { useState } from "react";
import { api } from "./api";
import { ErrorMsg, fmtDate, quoteWord, rfqWord, useAction, useLoad, type Go } from "./ui";

// Supplier screens call only /me/* routes.
export function Invitations({ go }: { go: Go }) {
  const { data, error } = useLoad(() => api<any[]>("/me/invitations"), []);
  return (
    <section>
      <h2>My invitations</h2>
      <ErrorMsg e={error} />
      {data && data.length === 0 && <p>You have no invitations yet.</p>}
      {data && data.length > 0 && (
        <table>
          <caption className="sr">RFQs you are invited to</caption>
          <thead><tr><th scope="col">RFQ</th><th scope="col">Deadline</th><th scope="col">Round</th><th scope="col">Your quote</th><th scope="col">RFQ status</th></tr></thead>
          <tbody>{data.map((r) => (
            <tr key={r.id}>
              <th scope="row"><button className="link" onClick={() => go({ n: "invite", id: r.id })}>{r.number}</button></th>
              <td>{fmtDate(r.deadlineAt, r.tz)}</td><td>{r.round}</td><td>{quoteWord(r.quote.status)}{r.quote.currentVersion ? ` (v${r.quote.currentVersion})` : ""}</td><td>{rfqWord(r.status)}</td>
            </tr>))}</tbody>
        </table>
      )}
    </section>
  );
}

export function InvitationDetail({ id, go }: { id: string; go: Go }) {
  const inv = useLoad(() => api<any>(`/me/invitations/${id}`), [id]);
  const ver = useLoad(() => api<any[]>(`/me/quotes/${id}/versions`), [id]);
  const r = inv.data;
  return (
    <section>
      <p><button className="link" onClick={() => go({ n: "invites" })}>Back to invitations</button></p>
      <ErrorMsg e={inv.error} />
      {r && (<>
        <h2>RFQ {r.number}</h2>
        <p>Deadline: {fmtDate(r.deadlineAt, r.tz)}. Round {r.round}. Currency {r.currency}. Status: {rfqWord(r.status)}. Your quote: {quoteWord(r.quote.status)}.</p>
        {r.status !== "open" && <p role="status" className="notice">This RFQ is not open for quotes ({rfqWord(r.status)}).</p>}
        <QuoteForm r={r} onSent={() => { inv.reload(); ver.reload(); }} />
        <h3>Your quote versions</h3>
        <ErrorMsg e={ver.error} />
        {ver.data && ver.data.length === 0 && <p>No versions submitted yet.</p>}
        {ver.data && ver.data.length > 0 && (
          <table>
            <thead><tr><th scope="col">Version</th><th scope="col">Round</th><th scope="col">Submitted</th><th scope="col">Lines</th><th scope="col">Note</th></tr></thead>
            <tbody>{[...ver.data].reverse().map((v) => (
              <tr key={v.version}><th scope="row">v{v.version}</th><td>{v.round}</td><td>{fmtDate(v.submittedAt)}</td>
                <td>{v.lines.map((l: any) => `${l.lineId.slice(-6)}: ${new Intl.NumberFormat(undefined, { style: "currency", currency: v.currency }).format(l.unitPrice)}${l.leadTimeDays != null ? `, ${l.leadTimeDays} days` : ""}`).join("; ")}</td>
                <td>{v.note ?? ""}</td></tr>))}</tbody>
          </table>)}
      </>)}
    </section>
  );
}

function QuoteForm({ r, onSent }: { r: any; onSent: () => void }) {
  const [vals, setVals] = useState<Record<string, { price: string; lead: string; note: string }>>({});
  const [note, setNote] = useState("");
  const [done, setDone] = useState("");
  const a = useAction(onSent);
  const set = (id: string, k: "price" | "lead" | "note", v: string) => setVals((s) => ({ ...s, [id]: { ...(s[id] ?? { price: "", lead: "", note: "" }), [k]: v } }));
  const submit = (e: React.FormEvent) => {
    e.preventDefault(); setDone("");
    const lines = r.parts.filter((p: any) => vals[p.partId]?.price !== undefined && vals[p.partId].price !== "").map((p: any) => {
      const v = vals[p.partId];
      return { lineId: p.partId, unitPrice: Number(v.price), ...(v.lead !== "" ? { leadTimeDays: Number(v.lead) } : {}), ...(v.note ? { note: v.note } : {}) };
    });
    a.run(async () => { const res = await api("/me/rfqs/" + r.id + "/quote", { body: { currency: r.currency, lines, ...(note ? { note } : {}) } }); setDone(`Quote saved as version ${res.version}.`); });
  };
  return (
    <form onSubmit={submit}>
      <h3>Submit a quote</h3>
      <table>
        <thead><tr><th scope="col">Part</th><th scope="col">Qty</th><th scope="col">Unit price ({r.currency})</th><th scope="col">Lead time (days)</th><th scope="col">Line note</th></tr></thead>
        <tbody>{r.parts.map((p: any) => (
          <tr key={p.partId}><th scope="row">{p.partId.slice(-6)}</th><td>{p.qty}</td>
            <td><input aria-label={`Unit price for part ${p.partId.slice(-6)}`} type="number" min="0" step="any" value={vals[p.partId]?.price ?? ""} onChange={(e) => set(p.partId, "price", e.target.value)} /></td>
            <td><input aria-label={`Lead time days for part ${p.partId.slice(-6)}`} type="number" min="0" step="1" value={vals[p.partId]?.lead ?? ""} onChange={(e) => set(p.partId, "lead", e.target.value)} /></td>
            <td><input aria-label={`Note for part ${p.partId.slice(-6)}`} value={vals[p.partId]?.note ?? ""} onChange={(e) => set(p.partId, "note", e.target.value)} /></td></tr>))}</tbody>
      </table>
      <p><label>Quote note <input value={note} onChange={(e) => setNote(e.target.value)} /></label></p>
      <button type="submit" disabled={a.busy}>Submit quote</button>
      <ErrorMsg e={a.error} />
      {done && !a.error && <p role="status" className="ok">{done}</p>}
    </form>
  );
}
