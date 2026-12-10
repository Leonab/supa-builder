import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { signIn } from "../lib/auth";

export const Route = createFileRoute("/login")({
  component: LoginPage,
});

function LoginPage() {
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setPending(true);
    const result = await signIn({
      data: {
        email: String(form.get("email") ?? ""),
        password: String(form.get("password") ?? ""),
      },
    });
    setPending(false);
    if (result.error) {
      setError(result.error);
    } else {
      void navigate({ to: "/workspace" });
    }
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-stone-950 px-6 text-stone-200">
      <div className="w-full max-w-sm">
        <h1 className="font-semibold text-2xl tracking-tight">suparex</h1>
        <p className="mt-1 text-sm text-stone-500">Sign in to your workspace</p>

        <form onSubmit={onSubmit} className="mt-8 flex flex-col gap-3">
          <label className="flex flex-col gap-1.5 text-xs text-stone-400">
            Email
            <input
              name="email"
              type="email"
              required
              autoComplete="email"
              className="rounded-md border border-stone-700 bg-stone-900 px-3 py-2 text-sm text-stone-100 outline-none focus:border-teal-600"
            />
          </label>
          <label className="flex flex-col gap-1.5 text-xs text-stone-400">
            Password
            <input
              name="password"
              type="password"
              required
              autoComplete="current-password"
              className="rounded-md border border-stone-700 bg-stone-900 px-3 py-2 text-sm text-stone-100 outline-none focus:border-teal-600"
            />
          </label>
          {error && <p className="text-rose-400 text-xs">{error}</p>}
          <button
            type="submit"
            disabled={pending}
            className="mt-2 rounded-md bg-teal-600 px-3 py-2 font-medium text-sm text-white hover:bg-teal-500 disabled:opacity-50"
          >
            {pending ? "Signing in…" : "Sign in"}
          </button>
        </form>
      </div>
    </main>
  );
}
