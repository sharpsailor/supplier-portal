import { useState } from "react";
import { api } from "./api";
import { Card, Empty, ErrorMsg, Loading, Ok, PageHead, QuotePill, RfqPill, Table, dueCue, fmtDate, fmtMoney, rfqWord, useAction, useLoad, type Go } from "./ui";

const partLabel = (p: any) => (p.number ? `${p.number}${p.name ? " - " + p.name : ""}` : p.partId.slice(-6));

// Supplier screens call only /me/* routes.
export function Invitations({ go }: { go: Go }) {
  const { data, error } = useLoad(() => api<any[]>("/me/invitations"), []);
  return (
    <section>
      <PageHead title="My invitations" sub="RFQs you have been invited to quote on. Open one to see parts and submit a price." />
      <ErrorMsg e={error} />
      {!data && !error && <Loading what="Loading invitations" />}
      {data && data.length === 0 && <Empty title="No invitations yet" hint="When a buyer invites you to an RFQ it will show up here." />}
      {data && data.length > 0 && (
        <Card>
          <Table caption="RFQs you are invited to">
            <thead><tr><th scope="col">RFQ</th><th scope="col">Deadline</th><th scope="col" className="num">Round</th><th scope="col">Your quote</th><th scope="col">RFQ status</th></tr></thead>
            <tbody>{data.map((r) => {
              const cue = r.status === "open" ? dueCue(r.deadlineAt) : null;
              return (
                <tr key={r.id} className={cue?.soon ? "soon" : ""}>
                  <th scope="row"><button className="link" onClick={() => go({ n: "invite", id: r.id })}>{r.number}</button></th>
                  <td>{fmtDate(r.deadlineAt, r.tz)}{cue && <> <span className={"cue" + (cue.soon ? " soon" : "")}>{cue.text}</span></>}</td>
                  <td className="num">{r.round}</td>
                  <td><QuotePill s={r.quote.status} />{r.quote.currentVersion ? <small> v{r.quote.currentVersion}</small> : null}</td>
                  <td><RfqPill s={r.status} /></td>
                </tr>);
            })}</tbody>
          </Table>
        </Card>
      )}
    </section>
  );
}

export function InvitationDetail({ id, go }: { id: string; go: Go }) {
  const inv = useLoad(() => api<any>(`/me/invitations/${id}`), [id]);
  const ver = useLoad(() => api<any[]>(`/me/quotes/${id}/versions`), [id]);
  const r = inv.data;
  const names: Record<string, string> = Object.fromEntries((r?.parts ?? []).map((p: any) => [p.partId, partLabel(p)]));
  const cue = r?.status === "open" ? dueCue(r.deadlineAt) : null;
  return (
    <section>
      <PageHead title={r ? `RFQ ${r.number}` : "RFQ"} sub="Review the parts and submit your unit prices. You can resubmit until the deadline."
        back={<p><button className="link" onClick={() => go({ n: "invites" })}>Back to invitations</button></p>} />
      <ErrorMsg e={inv.error} />
      {!r && !inv.error && <Loading what="Loading RFQ" />}
      {r && (<>
        <Card>
          <dl className="facts">
            <div><dt>Deadline</dt><dd>{fmtDate(r.deadlineAt, r.tz)}{cue && <> <span className={"cue" + (cue.soon ? " soon" : "")}>{cue.text}</span></>}</dd></div>
            <div><dt>Round</dt><dd>{r.round}</dd></div>
            <div><dt>Currency</dt><dd>{r.currency}</dd></div>
            <div><dt>RFQ status</dt><dd><RfqPill s={r.status} /></dd></div>
            <div><dt>Your quote</dt><dd><QuotePill s={r.quote.status} /></dd></div>
          </dl>
          {r.status !== "open" && <p role="status" className="notice">This RFQ is not open for quotes ({rfqWord(r.status)}).</p>}
        </Card>
        <QuoteForm r={r} onSent={() => { inv.reload(); ver.reload(); }} />
        <Card title="Your quote versions">
          <ErrorMsg e={ver.error} />
          {!ver.data && !ver.error && <Loading what="Loading versions" />}
          {ver.data && ver.data.length === 0 && <Empty title="No versions submitted yet" hint="Your submitted quotes will be listed here, newest first." />}
          {ver.data && ver.data.length > 0 && (
            <Table caption="Your quote versions">
              <thead><tr><th scope="col">Version</th><th scope="col" className="num">Round</th><th scope="col">Submitted</th><th scope="col">Lines</th><th scope="col">Note</th></tr></thead>
              <tbody>{[...ver.data].reverse().map((v) => (
                <tr key={v.version}><th scope="row">v{v.version}</th><td className="num">{v.round}</td><td>{fmtDate(v.submittedAt)}</td>
                  <td>{v.lines.map((l: any) => `${names[l.lineId] ?? l.lineId.slice(-6)}: ${fmtMoney(l.unitPrice, v.currency)}${l.leadTimeDays != null ? `, ${l.leadTimeDays} days` : ""}`).join("; ")}</td>
                  <td>{v.note ?? ""}</td></tr>))}</tbody>
            </Table>)}
        </Card>
      </>)}
    </section>
  );
}

function QuoteForm({ r, onSent }: { r: any; onSent: () => void }) {
  const [vals, setVals] = useState<Record<string, { price: string; lead: string; note: string }>>({});
  const [note, setNote] = useState("");
  const [done, setDone] = useState("");
  const a = useAction(onSent);
  const open = r.status === "open";
  const set = (id: string, k: "price" | "lead" | "note", v: string) => setVals((s) => ({ ...s, [id]: { ...(s[id] ?? { price: "", lead: "", note: "" }), [k]: v } }));
  const submit = (e: React.FormEvent) => {
    e.preventDefault(); setDone("");
    const lines = r.parts.filter((p: any) => vals[p.partId]?.price !== undefined && vals[p.partId].price !== "").map((p: any) => {
      const v = vals[p.partId];
      return { lineId: p.partId, unitPrice: Number(v.price), ...(v.lead !== "" ? { leadTimeDays: Number(v.lead) } : {}), ...(v.note ? { note: v.note } : {}) };
    });
    a.run(async () => { const res = await api("/me/rfqs/" + r.id + "/quote", { body: { currency: r.currency, lines, ...(note ? { note } : {}) } }); setDone(`Quote saved as version ${res.version}. The buyer sees it as your current quote.`); });
  };
  const filled = r.parts.filter((p: any) => (vals[p.partId]?.price ?? "") !== "").length;
  return (
    <Card>
      <form onSubmit={submit}>
        <h3>Submit a quote</h3>
        <p className="hint">Enter a unit price for each part you can supply. Parts left empty are not quoted. {filled} of {r.parts.length} priced.</p>
        <Table caption="Quote lines">
          <thead><tr><th scope="col">Part</th><th scope="col" className="num">Qty</th><th scope="col">Unit price ({r.currency})</th><th scope="col">Lead time (days)</th><th scope="col">Line note</th></tr></thead>
          <tbody>{r.parts.map((p: any) => (
            <tr key={p.partId}><th scope="row">{partLabel(p)}</th><td className="num">{p.qty}</td>
              <td><input aria-label={`Unit price for part ${p.partId.slice(-6)}`} type="number" min="0" step="any" inputMode="decimal" value={vals[p.partId]?.price ?? ""} onChange={(e) => set(p.partId, "price", e.target.value)} /></td>
              <td><input aria-label={`Lead time days for part ${p.partId.slice(-6)}`} type="number" min="0" step="1" value={vals[p.partId]?.lead ?? ""} onChange={(e) => set(p.partId, "lead", e.target.value)} /></td>
              <td><input aria-label={`Note for part ${p.partId.slice(-6)}`} value={vals[p.partId]?.note ?? ""} onChange={(e) => set(p.partId, "note", e.target.value)} /></td></tr>))}</tbody>
        </Table>
        <div className="form-grid" style={{ marginTop: "var(--s4)" }}>
          <div className="field"><label htmlFor="qnote">Quote note</label><input id="qnote" value={note} onChange={(e) => setNote(e.target.value)} /></div>
        </div>
        <div className="actions">
          <button type="submit" disabled={a.busy}>{a.busy ? "Submitting..." : "Submit quote"}</button>
          {!open && <small>The RFQ is not open, so the server may reject this.</small>}
        </div>
        <ErrorMsg e={a.error} />
        {done && !a.error && <Ok text={done} />}
      </form>
    </Card>
  );
}
