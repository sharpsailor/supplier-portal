import { api } from "./api";
import { ErrorMsg, fmtDate, rfqWord, supWord, useAction, useLoad, type Go } from "./ui";

export function Approvals({ go }: { go: Go }) {
  // The list has no canApprove flag, so read each pending RFQ's detail. The queue is small.
  const q = useLoad(async () => {
    const list = await api<any[]>("/rfqs?status=bid_pending");
    return Promise.all(list.map((r) => api<any>(`/rfqs/${r.id}`)));
  }, []);
  const act = useAction(q.reload);
  return (
    <section>
      <h2>Approval queue</h2>
      <ErrorMsg e={q.error} />
      {q.data && q.data.length === 0 && <p>Nothing is waiting for approval.</p>}
      {q.data && q.data.length > 0 && (
        <table>
          <thead><tr><th scope="col">RFQ</th><th scope="col">Deadline</th><th scope="col">Suppliers on bid list</th><th scope="col">Action</th></tr></thead>
          <tbody>{q.data.map((r) => (
            <tr key={r.id}>
              <th scope="row"><button className="link" onClick={() => go({ n: "rfq", id: r.id })}>{r.number}</button></th>
              <td>{fmtDate(r.deadlineAt, r.tz)}</td><td>{r.bidList.map((b: any) => b.name).join(", ")}</td>
              <td><button disabled={!r.canApprove || act.busy} onClick={() => act.run(() => api(`/rfqs/${r.id}/approve-bidlist`, { body: {} }))}>Approve bid list</button>
                {!r.canApprove && <small> You cannot approve this one.</small>}</td>
            </tr>))}</tbody>
        </table>)}
      <ErrorMsg e={act.error} />
    </section>
  );
}

export function Suppliers() {
  const q = useLoad(() => api<any[]>("/suppliers"), []);
  const act = useAction(q.reload);
  return (
    <section>
      <h2>Suppliers</h2>
      <ErrorMsg e={q.error} />
      {q.data && (
        <table>
          <thead><tr><th scope="col">Supplier</th><th scope="col">State</th><th scope="col">Moves</th></tr></thead>
          <tbody>{q.data.map((s) => (
            <tr key={s._id}><th scope="row">{s.name}</th><td>{supWord(s.state)}</td>
              <td>{s.moves.length === 0 ? "None available" : s.moves.map((m: string) => (
                <button key={m} disabled={act.busy} onClick={() => act.run(() => api(`/suppliers/${s._id}/transition`, { body: { to: m } }))}>Move to {supWord(m)}</button>))}</td></tr>))}</tbody>
        </table>)}
      <ErrorMsg e={act.error} />
    </section>
  );
}

export function Audit() {
  const q = useLoad(() => api<any[]>("/audit"), []);
  return (
    <section>
      <h2>Audit log (latest 100)</h2>
      <ErrorMsg e={q.error} />
      {q.data && (
        <table>
          <thead><tr><th scope="col">When</th><th scope="col">Who</th><th scope="col">Action</th><th scope="col">What</th></tr></thead>
          <tbody>{q.data.map((a) => (
            <tr key={a._id ?? a.seq}><td>{fmtDate(a.at ?? a.createdAt)}</td><td>{a.actor?.role ?? ""} {a.actor?.id ?? ""}</td><td>{a.action}</td><td>{a.entity?.type} {a.entity?.id}</td></tr>))}</tbody>
        </table>)}
    </section>
  );
}
