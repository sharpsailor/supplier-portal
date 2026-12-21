import { useEffect, useState } from "react";
import { api, clearSession, getToken, getUser, saveSession, setOnUnauthorized } from "./api";
import { ErrorMsg, errText, type Go, type Screen } from "./ui";
import { Invitations, InvitationDetail } from "./supplier";
import { RfqList, RfqDetail, RfqNew } from "./staff";
import { Approvals, Suppliers, Audit } from "./manager";
import "./styles.css";

const homeFor = (role?: string): Screen => role === "supplier" ? { n: "invites" } : role === "manager" ? { n: "approvals" } : { n: "rfqs" };

export function App() {
  const [screen, setScreen] = useState<Screen>(() => getToken() && getUser() ? homeFor(getUser()!.role) : { n: "login" });
  const [notice, setNotice] = useState("");
  useEffect(() => setOnUnauthorized(() => { setNotice("Your session expired. Please sign in again."); setScreen({ n: "login" }); }), []);
  const user = getUser();
  const go: Go = setScreen;

  if (screen.n === "login" || !user) return <Login notice={notice} onDone={(role) => { setNotice(""); setScreen(homeFor(role)); }} />;
  const staff = user.role !== "supplier";
  const logout = () => { clearSession(); setNotice(""); setScreen({ n: "login" }); };
  const tab = (s: Screen, label: string) => <button key={label} onClick={() => go(s)} aria-current={screen.n === s.n || (s.n === "rfqs" && screen.n === "rfqNew") ? "page" : undefined}>{label}</button>;

  return (
    <>
      <header className="topbar"><div className="topbar-in">
        <span className="brand">Supplier Portal</span>
        <nav aria-label="Main">
          {user.role === "supplier" && tab({ n: "invites" }, "My invitations")}
          {staff && tab({ n: "rfqs" }, "RFQs")}
          {user.role === "manager" && tab({ n: "approvals" }, "Approvals")}
          {user.role === "manager" && tab({ n: "suppliers" }, "Suppliers")}
          {user.role === "manager" && tab({ n: "audit" }, "Audit")}
        </nav>
        <span className="who">{user.name} <span className="role">{user.role}</span> <button className="btn-ghost" onClick={logout}>Sign out</button></span>
      </div></header>
      <main>
        {/* Screens render from the logged-in role; the server still enforces every route. */}
        {user.role === "supplier" && screen.n === "invites" && <Invitations go={go} />}
        {user.role === "supplier" && screen.n === "invite" && <InvitationDetail id={screen.id} go={go} />}
        {staff && screen.n === "rfqs" && <RfqList go={go} />}
        {user.role === "buyer" && screen.n === "rfqNew" && <RfqNew go={go} />}
        {staff && screen.n === "rfq" && <RfqDetail id={screen.id} go={go} />}
        {user.role === "manager" && screen.n === "approvals" && <Approvals go={go} />}
        {user.role === "manager" && screen.n === "suppliers" && <Suppliers />}
        {user.role === "manager" && screen.n === "audit" && <Audit />}
      </main>
    </>
  );
}

function Login({ notice, onDone }: { notice: string; onDone: (role: string) => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setError(""); setBusy(true);
    try {
      const { token, user } = await api("/auth/login", { body: { email, password } });
      saveSession(token, user); onDone(user.role);
    } catch (err) { setError(errText(err)); } finally { setBusy(false); }
  }
  return (
    <main className="login-wrap">
      <div className="login-card">
        <h1>Supplier Portal</h1>
        <p className="sub">Sign in to manage RFQs and quotes.</p>
        {notice && <p role="status" className="notice">{notice}</p>}
        <form onSubmit={submit}>
          <div className="field"><label htmlFor="email">Email</label><input id="email" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} /></div>
          <div className="field"><label htmlFor="password">Password</label><input id="password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></div>
          <button type="submit" disabled={busy}>{busy ? "Signing in..." : "Sign in"}</button>
          <ErrorMsg e={error} />
        </form>
      </div>
    </main>
  );
}
