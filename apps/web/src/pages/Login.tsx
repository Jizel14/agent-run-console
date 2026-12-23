import { useState, type FormEvent } from "react";
import { Problem } from "../components";
import { ApiError, session } from "../lib/api";

export function Login({ onDone }: { onDone: () => void }) {
  const [token, setToken] = useState("");
  const [problem, setProblem] = useState("");

  async function submit(e: FormEvent) {
    e.preventDefault();
    setProblem("");
    try {
      await session(token);
      onDone();
    } catch (err) {
      const status = err instanceof ApiError ? err.status : 0;
      setProblem(status === 401 ? "That token is not right." : status === 429 ? "Too many attempts. Wait a minute." : "The server did not answer.");
    }
  }

  return (
    <main className="login">
      <h1>Agent Run Console</h1>
      <p>Sign in with the user token from your configuration.</p>
      <form onSubmit={submit}>
        <label htmlFor="token">User token</label>
        <input id="token" type="password" autoComplete="current-password" required value={token} onChange={(e) => setToken(e.target.value)} />
        <button className="primary" type="submit">
          Sign in
        </button>
      </form>
      <Problem message={problem} />
    </main>
  );
}
