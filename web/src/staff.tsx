import { useState } from "react";
import { api } from "./api";
import { Card, Empty, ErrorMsg, Loading, Ok, PageHead, RfqPill, SupPill, Table, dueCue, fmtDate, fmtMoney, nameOr, rfqWord, supWord, useAction, useLoad, useServerClock, type Go } from "./ui";

const STATUSES = ["draft", "bid_pending", "bid_approved", "open", "closed", "awarding", "awarded", "cancelled"];

export function RfqList({ go }: { go: Go }) {
  const [status, setStatus] = useState("");
  const { data, error } = useLoad(() => api<any[]>("/rfqs" + (status ? `?status=${status}` : "")), [status]);
  return (
    <section>
      <PageHead title="RFQs" sub="Requests for quotation, soonest deadline first. Open one to build the bid list, send it and compare quotes." />
      <div className="field filter"><label htmlFor="status">Status</label>
        <select id="status" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All</option>{STATUSES.map((s) => <option key={s} value={s}>{rfqWord(s)}</option>)}</select></div>
      <ErrorMsg e={error} />
      {!data && !error && <Loading what="Loading RFQs" />}
      {data && data.length === 0 && <Empty title={status ? "No RFQs with this status" : "No RFQs yet"} hint={status ? "Try another status filter." : "RFQs will be listed here once they are created."} />}
      {data && data.length > 0 && (
        <Card>
          <Table caption="RFQs, soonest deadline first">
            <thead><tr><th scope="col">RFQ</th><th scope="col">Status</th><th scope="col">Deadline</th><th scope="col" className="num">Round</th><th scope="col" className="num">Bid list</th><th scope="col" className="num">Quotes in</th><th scope="col">Approved by</th></tr></thead>
            <tbody>{data.map((r) => {
              const cue = r.status === "open" ? dueCue(r.deadlineAt) : null; // cosmetic only, client clock
              const soon = !!cue?.soon && cue.text !== "Deadline passed";
              return (
                <tr key={r.id} className={soon ? "soon" : ""}>
                  <th scope="row"><button className="link" onClick={() => go({ n: "rfq", id: r.id })}>{r.number}</button></th>
                  <td><RfqPill s={r.status} /></td>
                  <td>{fmtDate(r.deadlineAt, r.tz)}{cue && <><br /><span className={"cue" + (soon ? " soon" : "")}>{cue.text}{soon ? " (within 24 hours)" : ""}</span></>}</td>
                  <td className="num">{r.round}</td><td className="num">{r.bidListCount}</td><td className="num">{r.quotesReceived}</td>
                  <td>{r.approvedBy ? nameOr(r.approvedByName, r.approvedBy) : "-"}</td>
                </tr>);
            })}</tbody>
          </Table>
        </Card>
      )}
    </section>
  );
}

export function RfqDetail({ id, go }: { id: string; go: Go }) {
  const q = useLoad(() => api<any>(`/rfqs/${id}`), [id]);
  const r = q.data;
  const [confirm, setConfirm] = useState(false);
  const act = useAction(() => { setConfirm(false); return q.reload(); });
  const post = (path: string, okMsg: string, body?: unknown) => act.run(() => api(`/rfqs/${id}/${path}`, { body: body ?? {} }), okMsg);
  const bl = r?.approvals?.bidList;
  const cue = r?.status === "open" ? dueCue(r.deadlineAt) : null;
  return (
    <section>
      <PageHead title={r ? `RFQ ${r.number}` : "RFQ"} sub="Parts, bid list, approval and quotes for this request."
        back={<p><button className="link" onClick={() => go({ n: "rfqs" })}>Back to RFQs</button></p>} />
      <ErrorMsg e={q.error} />
      {!r && !q.error && <Loading what="Loading RFQ" />}
      {r && (<>
        <Card>
          <dl className="facts">
            <div><dt>Status</dt><dd><RfqPill s={r.status} /></dd></div>
            <div><dt>Deadline</dt><dd>{fmtDate(r.deadlineAt, r.tz)}{cue && <> <span className={"cue" + (cue.soon ? " soon" : "")}>{cue.text}</span></>}</dd></div>
            <div><dt>Round</dt><dd>{r.round}</dd></div>
            <div><dt>Currency</dt><dd>{r.currency}</dd></div>
            <div><dt>Bid list approved by</dt><dd>{bl ? `${nameOr(r.approvedByName, bl.by)} on ${fmtDate(bl.at)}` : "Not yet"}</dd></div>
          </dl>
        </Card>

        <Card title="Actions">
          <div className="actions">
            {!confirm && <button disabled={!r.canSend || act.busy} onClick={() => setConfirm(true)}>Send RFQ</button>}
            {confirm && (<>
              <span>Send this RFQ to {r.bidList.length} supplier(s)?</span>
              <button disabled={act.busy} onClick={() => post("send", `RFQ ${r.number} sent to ${r.bidList.length} supplier(s). Suppliers can now quote until the deadline.`)}>{act.busy ? "Sending..." : "Confirm send"}</button>
              <button className="btn-secondary" disabled={act.busy} onClick={() => setConfirm(false)}>Cancel</button>
            </>)}
            {["bid_pending", "bid_approved"].includes(r.status) && <button className="btn-danger" disabled={act.busy} onClick={() => post("cancel-approval", "Approval cancelled. The RFQ is back to draft.")}>Cancel approval</button>}
            {!r.canSend && !confirm && <small>Send is available once the bid list is approved.</small>}
          </div>
          <ErrorMsg e={act.error} /><Ok text={act.ok} />
        </Card>

        <Card title="Parts">
          <Table caption="Parts">
            <thead><tr><th scope="col">Part</th><th scope="col">Name</th><th scope="col" className="num">Qty</th></tr></thead>
            <tbody>{r.parts.map((p: any) => <tr key={p.partId}><th scope="row">{p.number}</th><td>{p.name}</td><td className="num">{p.qty}</td></tr>)}</tbody>
          </Table>
        </Card>

        <Card title="Bid list">
          {r.bidList.length === 0 ? <Empty title="No suppliers on the bid list yet" hint={["draft", "bid_pending"].includes(r.status) ? "Add approved suppliers below." : undefined} /> : (
            <Table caption="Bid list">
              <thead><tr><th scope="col">Supplier</th><th scope="col">Supplier state</th><th scope="col">Invited</th><th scope="col">Reminder sent</th><th scope="col">Closed</th></tr></thead>
              <tbody>{r.bidList.map((b: any) => (
                <tr key={b.supplierId}><th scope="row">{b.name}</th><td><SupPill s={b.state} /></td><td>{fmtDate(b.invitedAt)}</td>
                  <td>{b.reminderSentAt ? fmtDate(b.reminderSentAt) : "-"}</td><td>{b.closedAt ? fmtDate(b.closedAt) : "-"}</td></tr>))}</tbody>
            </Table>)}
        </Card>

        {["draft", "bid_pending"].includes(r.status) && <BidBuilder r={r} onChange={q.reload} />}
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
    <Card title="Build the bid list">
      <ErrorMsg e={sups.error} />
      {!sups.data && !sups.error && <Loading what="Loading suppliers" />}
      {sups.data && (
        <div className="cards">{sups.data.map((s) => {
          const blocked = s.state === "candidate" || s.state === "blocked", added = on.has(s._id);
          return (
            <div className="row-card" key={s._id}>
              <div className="meta"><strong>{s.name}</strong><SupPill s={s.state} /></div>
              <div className="act">
                {added ? <small>Already on the bid list</small> : blocked && <small>Not allowed: a {supWord(s.state).toLowerCase()} supplier cannot be invited</small>}
                <button className="btn-secondary" disabled={blocked || added || act.busy} onClick={() => act.run(() => api(`/rfqs/${r.id}/bidlist`, { body: { supplierId: s._id } }), `${s.name} added to the bid list.`)}>
                  {added ? "On bid list" : blocked ? `Not allowed: ${supWord(s.state)}` : "Add to bid list"}</button>
              </div>
            </div>);
        })}</div>)}
      <div className="actions" style={{ marginTop: "var(--s4)" }}>
        <button disabled={act.busy || r.status !== "draft"} onClick={() => act.run(() => api(`/rfqs/${r.id}/request-approval`, { body: {} }), "Approval requested. A manager must approve the bid list before you can send.")}>Request bid list approval</button>
        {r.status !== "draft" && <small>Approval is already requested.</small>}
      </div>
      <ErrorMsg e={act.error} /><Ok text={act.ok} />
    </Card>
  );
}

function Compare({ id }: { id: string }) {
  const { data: c, error } = useLoad(() => api<any>(`/rfqs/${id}/compare`), [id]);
  const partial = c ? c.suppliers.filter((s: any) => s.status !== "none" && s.lines.length < c.lines.length) : [];
  return (
    <Card title="Compare quotes">
      <ErrorMsg e={error} />
      {!c && !error && <Loading what="Loading comparison" />}
      {c && (<>
        <p className="hint">Lowest unit price per line is tagged. If suppliers tie, all of them are tagged; nobody is picked automatically.</p>
        {partial.length > 0 && <p role="status" className="notice">Partial quotes: {partial.map((s: any) => `${s.name} priced ${s.lines.length} of ${c.lines.length} lines`).join("; ")}. Their total covers only the lines they quoted, so it is not comparable to a full quote.</p>}
        <div className="table-wrap" tabIndex={0} role="region" aria-label="Quote comparison">
          <table className="compare">
            <thead><tr><th scope="col">Part (qty)</th>{c.suppliers.map((s: any) => <th scope="col" key={s.supplierId}>{s.name}<br /><small>{s.status === "none" ? "No quote" : `${s.status}, v${s.currentVersion}`}</small></th>)}</tr></thead>
            <tbody>
              {c.lines.map((l: any) => (
                <tr key={l.lineId}><th scope="row">{l.partNumber} ({l.qty})</th>
                  {c.suppliers.map((s: any) => {
                    const x = s.lines.find((y: any) => y.lineId === l.lineId);
                    const low = x && (c.lowestPerLine[l.lineId] ?? []).includes(s.supplierId);
                    return <td key={s.supplierId} className={low ? "low num" : x ? "num" : "noq num"}>{x ? <>{fmtMoney(x.unitPrice, c.currency)}{x.leadTimeDays != null && <small> / {x.leadTimeDays} days</small>}{low && <span className="tag">Lowest</span>}</> : "No quote"}</td>;
                  })}</tr>))}
            </tbody>
            <tfoot><tr><th scope="row">Total</th>{c.suppliers.map((s: any) => <td className="num" key={s.supplierId}>{s.status === "none" ? "No quote" : fmtMoney(s.total, c.currency)}</td>)}</tr></tfoot>
          </table>
        </div>
      </>)}
    </Card>
  );
}

function Negotiate({ r, onDone }: { r: any; onDone: () => unknown }) {
  const [picked, setPicked] = useState<string[]>([]);
  const clock = useServerClock();
  const [deadline, setDeadline] = useState("");
  const dl = deadline || clock.def;
  const act = useAction(onDone);
  const toggle = (id: string) => setPicked((p) => p.includes(id) ? p.filter((x) => x !== id) : [...p, id]);
  const why = picked.length === 0 ? "Pick at least one supplier." : !dl ? "Choose a new deadline." : !clock.isFuture(dl) ? clock.msg : "";
  return (
    <Card>
      <form onSubmit={(e) => { e.preventDefault(); act.run(() => api(`/rfqs/${r.id}/negotiate`, { body: { supplierIds: picked, deadlineAt: new Date(dl).toISOString() } }), "Negotiation round started. The selected suppliers were invited to requote."); }}>
        <h3>Negotiate another round</h3>
        <p className="hint">Invite some or all suppliers to requote before a new deadline.</p>
        <fieldset><legend>Suppliers to invite</legend>
          {r.bidList.map((b: any) => <label key={b.supplierId} className="check"><input type="checkbox" checked={picked.includes(b.supplierId)} onChange={() => toggle(b.supplierId)} /> {b.name}</label>)}
        </fieldset>
        <div className="form-grid"><div className="field"><label htmlFor="nd">New deadline</label><input id="nd" type="datetime-local" required min={clock.min} value={dl} onChange={(e) => setDeadline(e.target.value)} aria-describedby="nd-hint" /><small id="nd-hint" className="hint">{clock.msg}</small></div></div>
        <div className="actions">
          <button type="submit" disabled={act.busy || !!why}>{act.busy ? "Starting..." : "Start negotiation round"}</button>
          {why && <small>{why}</small>}
        </div>
        <ErrorMsg e={act.error} /><Ok text={act.ok} />
      </form>
    </Card>
  );
}
