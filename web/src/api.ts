// The one fetch helper. Token lives in sessionStorage; any 401 clears it and returns to login.
export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}
export type User = { name: string; email: string; role: "buyer" | "manager" | "supplier" };

export const getToken = () => sessionStorage.getItem("token");
export const getUser = (): User | null => {
  try { return JSON.parse(sessionStorage.getItem("user") ?? "null"); } catch { return null; }
};
export const saveSession = (token: string, user: User) => {
  sessionStorage.setItem("token", token); sessionStorage.setItem("user", JSON.stringify(user));
};
export const clearSession = () => { sessionStorage.removeItem("token"); sessionStorage.removeItem("user"); };

let onUnauthorized: () => void = () => {};
export const setOnUnauthorized = (f: () => void) => { onUnauthorized = f; };

export async function api<T = any>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const token = getToken();
  const r = await fetch("/api" + path, {
    method: opts.method ?? (opts.body === undefined ? "GET" : "POST"),
    headers: { ...(opts.body === undefined ? {} : { "Content-Type": "application/json" }), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && path !== "/auth/login") { clearSession(); onUnauthorized(); }
  if (!r.ok) throw new ApiError(r.status, j.error ?? "ERROR", j.message ?? "");
  return j as T;
}
