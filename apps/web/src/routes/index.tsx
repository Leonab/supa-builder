import { createFileRoute, Link } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";

const endpoint = "/api/hello";

const getApiResponse = createServerFn({ method: "GET" }).handler(async () => {
  try {
    const api = process.env.API_INTERNAL_URL ?? "http://127.0.0.1:3001";
    const response = await fetch(`${api}${endpoint}`, {
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) return null;

    const payload: unknown = await response.json();
    return JSON.stringify(payload, null, 2);
  } catch {
    return null;
  }
});

export const Route = createFileRoute("/")({
  loader: () => getApiResponse(),
  component: HomePage,
});

function HomePage() {
  const response = Route.useLoaderData();

  return (
    <main className="mx-auto w-full max-w-3xl px-5 py-16 sm:px-10 sm:py-24">
      <header>
        <h1 className="text-5xl font-bold tracking-tight sm:text-7xl">
          suparex
        </h1>
        <p className="mt-3 text-base text-stone-600 sm:text-lg">
          TypeScript playground
        </p>
        <nav className="mt-4 flex gap-4 text-sm">
          <Link
            to="/workspace"
            className="font-medium text-teal-800 hover:text-teal-600"
          >
            workspace →
          </Link>
          <Link to="/terminal" className="text-stone-500 hover:text-stone-800">
            terminal playground →
          </Link>
        </nav>
      </header>

      <figure className="mt-10 overflow-hidden rounded-xl border border-stone-300 bg-white sm:mt-12">
        <figcaption className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-stone-200 px-5 py-4 sm:px-7">
          <h2 className="font-semibold">API response</h2>
          <code className="text-sm text-stone-700">
            <span className="font-semibold text-teal-800">GET</span> {endpoint}
          </code>
        </figcaption>
        {response === null ? (
          <p className="px-5 py-6 text-stone-700 sm:px-7">
            Couldn’t load the API response. Make sure the backend is running,
            then reload this page.
          </p>
        ) : (
          <pre className="bg-teal-950 px-5 py-6 text-sm leading-7 wrap-anywhere whitespace-pre-wrap text-teal-50 sm:px-7">
            <code>{response}</code>
          </pre>
        )}
      </figure>
    </main>
  );
}
