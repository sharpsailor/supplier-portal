import { api } from "./api";
import { Card, Empty, ErrorMsg, Loading, Ok, PageHead, RfqPill, SupPill, Table, fmtDate, nameOr, supWord, useAction, useLoad, type Go } from "./ui";

export function Approvals({ go }: { go: Go }) {
  // The list has no canApprove flag, so read each pending RFQ's detail. The queue is small.
  const q = useLoad(async () => {
    const list = await api<any[]>("/rfqs?status=bid_pending");
    return Promise.all(list.map((r) => api<any>(`/rfqs/${r.id}`)));
  }, []);
  const act = useAction(q.reload);
  return (
    <section>
      <PageHead title="Approval queue" sub="Bid lists waiting for a manager. You cannot approve a bid list you requested yourself." />
      <ErrorMsg e={q.error} />
      {!q.data && !q.error && <Loading what="Loading approvals" />}
      {q.data && q.data.length === 0 && <Empty title="Nothing is waiting for approval" hint="New requests from buyers will appear here." />}
      {q.data && q.data.length > 0 && (
        <Card>
          <Table caption="RFQs waiting for bid list approval">
            <thead><tr><th scope="col">RFQ</th><th scope="col">Status</th><th scope="col">Deadline</th><th scope="col">Suppliers on bid list</th><th scope="col">Action</th></tr></thead>
            <tbody>{q.data.map((r) => (
              <tr key={r.id}>
                <th scope="row"><button className="link" onClick={() => go({ n: "rfq", id: r.id })}>{r.number}</button></th>
                <td><RfqPill s={r.status} /></td>
                <td>{fmtDate(r.deadlineAt, r.tz)}</td><td>{r.bidList.map((b: any) => b.name).join(", ")}</td>
                <td><button disabled={!r.canApprove || act.busy} onClick={() => act.run(() => api(`/rfqs/${r.id}/approve-bidlist`, { body: {} }), `Bid list for ${r.number} approved. The buyer can now send the RFQ.`)}>Approve bid list</button>
                  {!r.canApprove && <small> You cannot approve this one.</small>}</td>
              </tr>))}</tbody>
          </Table>
        </Card>)}
      <ErrorMsg e={act.error} /><Ok text={act.ok} />
    </section>
  );
}

export function Suppliers() {
  const q = useLoad(() => api<any[]>("/suppliers"), []);
  const act = useAction(q.reload);
  return (
    <section>
      <PageHead title="Suppliers" sub="Move suppliers through the approval states. Only candidates that are approved can be put on a bid list." />
      <ErrorMsg e={q.error} />
      {!q.data && !q.error && <Loading what="Loading suppliers" />}
      {q.data && q.data.length === 0 && <Empty title="No suppliers yet" />}
      {q.data && q.data.length > 0 && (
        <Card>
          <Table caption="Suppliers">
            <thead><tr><th scope="col">Supplier</th><th scope="col">State</th><th scope="col">Moves</th></tr></thead>
            <tbody>{q.data.map((s) => (
              <tr key={s._id}><th scope="row">{s.name}</th><td><SupPill s={s.state} /></td>
                <td>{s.moves.length === 0 ? <small>No moves available</small> : <div className="actions">{s.moves.map((m: string) => (
                  <button key={m} className={m === "blocked" ? "btn-danger" : "btn-secondary"} disabled={act.busy} onClick={() => act.run(() => api(`/suppliers/${s._id}/transition`, { body: { to: m } }), `${s.name} moved to ${supWord(m)}.`)}>Move to {supWord(m)}</button>))}</div>}</td></tr>))}</tbody>
          </Table>
        </Card>)}
      <ErrorMsg e={act.error} /><Ok text={act.ok} />
    </section>
  );
}

const ACTIONS: Record<string, string> = {
  "rfq.create": "Created RFQ", "rfq.bidlist.add": "Added a supplier to the bid list", "rfq.bidlist.submit": "Requested bid list approval",
  "rfq.bidlist.approve": "Approved the bid list", "rfq.bidlist.cancel": "Cancelled the bid list approval", "rfq.send": "Sent the RFQ to suppliers",
  "rfq.reminder": "Sent deadline reminders", "rfq.close": "Closed the RFQ at its deadline", "rfq.negotiate": "Started a negotiation round",
  "quote.submit": "Submitted a quote", "supplier.state.change": "Changed supplier state", "clock.advance": "Advanced the demo clock",
};
const actionText = (a: any) => {
  const t = ACTIONS[a.action] ?? a.action;
  return a.action === "supplier.state.change" && a.before?.state && a.after?.state ? `${t} from ${supWord(a.before.state)} to ${supWord(a.after.state)}` : t;
};
const whatText = (a: any) => a.entityLabel ?? (a.entity ? `${a.entity.type[0].toUpperCase()}${a.entity.type.slice(1)} ${String(a.entity.id ?? "").slice(-6)}` : "");
const simulated = (a: any) => a.action === "clock.advance" || a.actor?.id === "scheduler";

export function Audit() {
  const q = useLoad(() => api<any[]>("/audit"), []);
  return (
    <section>
      <PageHead title="Audit log" sub="The latest 100 recorded actions, newest first." />
      <ErrorMsg e={q.error} />
      {!q.data && !q.error && <Loading what="Loading audit log" />}
      {q.data && q.data.length === 0 && <Empty title="No audit entries yet" />}
      {q.data && q.data.length > 0 && (
        <Card>
          <Table caption="Audit log">
            <thead><tr><th scope="col">When</th><th scope="col">Who</th><th scope="col">Action</th><th scope="col">What</th></tr></thead>
            <tbody>{q.data.map((a) => (
              <tr key={a._id ?? a.seq}><td>{fmtDate(a.at ?? a.createdAt)}{simulated(a) && <small> (simulated time)</small>}</td>
                <td>{a.actor?.id === "scheduler" ? "Scheduler" : a.actorName ? <>{a.actorName}{a.actor?.role && <small> ({a.actor.role})</small>}</> : `Unknown user (${a.actor?.role ?? "no role"})`}</td>
                <td>{actionText(a)}</td>
                <td>{whatText(a)}<details><summary><small>Details</small></summary><small>Action: {a.action}<br />Entity: {a.entity?.type} {a.entity?.id}</small></details></td></tr>))}</tbody>
          </Table>
        </Card>)}
    </section>
  );
}
