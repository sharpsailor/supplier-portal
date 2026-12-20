import { useState } from "react";
import { api } from "./api";
import { ErrorMsg, fmtDate, fmtMoney, rfqWord, supWord, useAction, useLoad, type Go } from "./ui";

const STATUSES = ["draft", "bid_pending", "bid_approved", "open", "closed", "awarding", "awarded", "cancelled"];
const DAY = 24 * 3600 * 1000;

export function RfqList({ go }: { go: Go }) {
  const [status, setStatus] = useState("");
  const { data, error } = useLoad(() => api<any[]>("/rfqs" + (status ? `?status=${status}` : "")), [status]);
  const nowMs = Date.now();
  return (
    <section>
      <h2>RFQs</h2>
      <p><label>Status <select value={status} onChange={(e) => setStatus(e.target.value)}>
        <option value="">All</option>{STATUSES.map((s) => <option key={s} value={s}>{rfqWord(s)}</option>)}</select></label></p>
      <ErrorMsg e={error} />
      {data && data.length === 0 && <p>No RFQs found.</p>}
      {data && data.length > 0 && (
        <table>
          <caption className="sr">RFQs, soonest deadline first</caption>
          <thead><tr><th scope="col">RFQ</th><th scope="col">Status</th><th scope="col">Deadline</th><th scope="col">Round</th><th scope="col">Bid list</th><th scope="col">Quotes in</th><th scope="col">Approved by</th></tr></thead>
          <tbody>{data.map((r) => {
            const t = r.deadlineAt ? new Date(r.deadlineAt).getTime() : null;
            const soon = t != null && t > nowMs && t - nowMs <= DAY && r.status === "open"; // cosmetic only, client clock
            return (
              <tr key={r.id} className={soon ? "soon" : ""}>
                <th scope="row"><button className="link" onClick={() => go({ n: "rfq", id: r.id })}>{r.number}</button></th>
                <td>{rfqWord(r.status)}</td>
                <td>{fmtDate(r.deadlineAt, r.tz)}{soon && <strong> (due within 24 hours)</strong>}</td>
                <td>{r.round}</td><td>{r.bidListCount}</td><td>{r.quotesReceived}</td><td>{r.approvedBy ?? "-"}</td>
              </tr>);
          })}</tbody>
        </table>
      )}
    </section>
  );
}

export function RfqDetail({ id, go }: { id: string; go: Go }) {
  const q = useLoad(() => api<any>(`/rfqs/${id}`), [id]);
  const r = q.data;
  const [confirm, setConfirm] = useState(false);
  const act = useAction(() => { setConfirm(false); return q.reload(); });
  const post = (path: string, body?: unknown) => act.run(() => api(`/rfqs/${id}/${path}`, { body: body ?? {} }));
  return (
    <section>
      <p><button className="link" onClick={() => go({ n: "rfqs" })}>Back to RFQs</button></p>
      <ErrorMsg e={q.error} />
      {r && (<>
        <h2>RFQ {r.number}</h2>
        <p>Status: {rfqWord(r.status)}. Currency {r.currency}. Deadline: {fmtDate(r.deadlineAt, r.tz)}. Round {r.round}.
          {" "}Bid list approved by: {r.approvals.bidList ? `${r.approvals.bidList.by} on ${fmtDate(r.approvals.bidList.at)}` : "not yet"}.</p>
        <h3>Parts</h3>
        <table>
          <thead><tr><th scope="col">Part</th><th scope="col">Name</th><th scope="col">Qty</th></tr></thead>
          <tbody>{r.parts.map((p: any) => <tr key={p.partId}><th scope="row">{p.number}</th><td>{p.name}</td><td>{p.qty}</td></tr>)}</tbody>
        </table>
        <h3>Bid list</h3>
        {r.bidList.length === 0 ? <p>No suppliers on the bid list yet.</p> : (
          <table>
            <thead><tr><th scope="col">Supplier</th><th scope="col">Supplier state</th><th scope="col">Invited</th><th scope="col">Reminder sent</th><th scope="col">Closed</th></tr></thead>
            <tbody>{r.bidList.map((b: any) => (
              <tr key={b.supplierId}><th scope="row">{b.name}</th><td>{supWord(b.state)}</td><td>{fmtDate(b.invitedAt)}</td>
                <td>{b.reminderSentAt ? fmtDate(b.reminderSentAt) : "-"}</td><td>{b.closedAt ? fmtDate(b.closedAt) : "-"}</td></tr>))}</tbody>
          </table>)}

        {["draft", "bid_pending"].includes(r.status) && <BidBuilder r={r} onChange={q.reload} />}

        <h3>Actions</h3>
        <div className="actions">
          {!confirm && <button disabled={!r.canSend || act.busy} onClick={() => setConfirm(true)}>Send RFQ</button>}
          {confirm && (<>
            <span>Send this RFQ to {r.bidList.length} supplier(s)?</span>
            <button disabled={act.busy} onClick={() => post("send")}>Confirm send</button>
            <button onClick={() => setConfirm(false)}>Cancel</button>
          </>)}
          {["bid_pending", "bid_approved"].includes(r.status) && <button disabled={act.busy} onClick={() => post("cancel-approval")}>Cancel approval</button>}
        </div>
        {!r.canSend && !confirm && <p className="hint">Send is available once the bid list is approved.</p>}
        <ErrorMsg e={act.error} />

        {["closed", "awarding", "awarded"].includes(r.status) && <Compare id={id} />}
        {r.status === "closed" && <Negotiate r={r} onDone={q.reload} />}
      </>)}
    </section>
  );
}

function BidBuilder({ r, onChange }: { r: any; onChange: () => unknown }) {
  const sups = useLoad(() => api<any[]>("/suppliers"), []);
  const act = useAction(onChange);
  const on = new Set(r.bidList.map((b: any) => b.supplierId));
  return (
    <div>
      <h3>Build the bid list</h3>
      <ErrorMsg e={sups.error} />
      {sups.data && (
        <table>
          <thead><tr><th scope="col">Supplier</th><th scope="col">State</th><th scope="col">Add</th></tr></thead>
          <tbody>{sups.data.map((s) => {
            const blocked = s.state === "candidate" || s.state === "blocked", added = on.has(s._id);
            return (<tr key={s._id}><th scope="row">{s.name}</th><td>{supWord(s.state)}</td>
              <td><button disabled={blocked || added || act.busy} onClick={() => act.run(() => api(`/rfqs/${r.id}/bidlist`, { body: { supplierId: s._id } }))}>
                {added ? "On bid list" : blocked ? `Not allowed: ${supWord(s.state)}` : "Add to bid list"}</button></td></tr>);
          })}</tbody>
        </table>)}
      <p><button disabled={act.busy || r.status !== "draft"} onClick={() => act.run(() => api(`/rfqs/${r.id}/request-approval`, { body: {} }))}>Request bid list approval</button></p>
      <ErrorMsg e={act.error} />
    </div>
  );
}

function Compare({ id }: { id: string }) {
  const { data: c, error } = useLoad(() => api<any>(`/rfqs/${id}/compare`), [id]);
  return (
    <div>
      <h3>Compare quotes</h3>
      <ErrorMsg e={error} />
      {c && (<>
        <p>Lowest unit price per line is marked. If suppliers tie, all of them are marked; nobody is picked automatically.</p>
        <table className="compare">
          <thead><tr><th scope="col">Part (qty)</th>{c.suppliers.map((s: any) => <th scope="col" key={s.supplierId}>{s.name}<br /><small>{s.status === "none" ? "No quote" : `${s.status}, v${s.currentVersion}`}</small></th>)}</tr></thead>
          <tbody>
            {c.lines.map((l: any) => (
              <tr key={l.lineId}><th scope="row">{l.partNumber} ({l.qty})</th>
                {c.suppliers.map((s: any) => {
                  const x = s.lines.find((y: any) => y.lineId === l.lineId);
                  const low = x && (c.lowestPerLine[l.lineId] ?? []).includes(s.supplierId);
                  return <td key={s.supplierId} className={low ? "low" : ""}>{x ? <>{fmtMoney(x.unitPrice, c.currency)}{x.leadTimeDays != null && <small> / {x.leadTimeDays} days</small>}{low && <strong> (lowest)</strong>}</> : "-"}</td>;
                })}</tr>))}
            <tr><th scope="row">Total</th>{c.suppliers.map((s: any) => <td key={s.supplierId}>{fmtMoney(s.total, c.currency)}</td>)}</tr>
          </tbody>
        </table>
      </>)}
    </div>
  );
}

function Negotiate({ r, onDone }: { r: any; onDone: () => unknown }) {
  const [picked, setPicked] = useState<string[]>([]);
  const [deadline, setDeadline] = useState("");
  const act = useAction(onDone);
  const toggle = (id: string) => setPicked((p) => p.includes(id) ? p.filter((x) => x !== id) : [...p, id]);
  return (
    <form onSubmit={(e) => { e.preventDefault(); act.run(() => api(`/rfqs/${r.id}/negotiate`, { body: { supplierIds: picked, deadlineAt: new Date(deadline).toISOString() } })); }}>
      <h3>Negotiate another round</h3>
      <fieldset><legend>Suppliers to invite</legend>
        {r.bidList.map((b: any) => <label key={b.supplierId} className="check"><input type="checkbox" checked={picked.includes(b.supplierId)} onChange={() => toggle(b.supplierId)} /> {b.name}</label>)}
      </fieldset>
      <p><label>New deadline <input type="datetime-local" required value={deadline} onChange={(e) => setDeadline(e.target.value)} /></label></p>
      <button type="submit" disabled={act.busy || picked.length === 0 || !deadline}>Start negotiation round</button>
      <ErrorMsg e={act.error} />
    </form>
  );
}
