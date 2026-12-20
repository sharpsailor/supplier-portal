import { useState } from "react";

type Supplier = { _id: string; name: string; state: string };

export function App() {
  const [email, setEmail] = useState("buyer@demo.test");
  const [password, setPassword] = useState("demo1234");
  const [who, setWho] = useState<{ name: string; role: string } | null>(null);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [error, setError] = useState("");

  async function login(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    const r = await fetch("/api/auth/login", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password }),
    });
    if (!r.ok) return setError("Wrong email or password");
    const { token, user } = await r.json();
    setWho(user);
    if (user.role !== "supplier") {
      const s = await fetch("/api/suppliers", { headers: { Authorization: `Bearer ${token}` } });
      setSuppliers(await s.json());
    }
  }

  return (
    <main style={{ font: "16px Arial", maxWidth: 560, margin: "40px auto" }}>
      <h1>Supplier Portal</h1>
      {!who ? (
        <form onSubmit={login}>
          <p><label>Email <input value={email} onChange={(e) => setEmail(e.target.value)} /></label></p>
          <p><label>Password <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} /></label></p>
          <button>Sign in</button> <span style={{ color: "crimson" }}>{error}</span>
        </form>
      ) : (
        <>
          <p>Signed in as {who.name} ({who.role})</p>
          {suppliers.length > 0 && (
            <ul>{suppliers.map((s) => <li key={s._id}>{s.name}: {s.state}</li>)}</ul>
          )}
        </>
      )}
    </main>
  );
}
