import { createFileRoute, Link } from "@tanstack/react-router";
import { TerminalPane } from "../components/TerminalPane";

export const Route = createFileRoute("/terminal")({
  component: TerminalPage,
});

function TerminalPage() {
  return (
    <main className="flex h-screen flex-col bg-stone-950 text-stone-200">
      <header className="flex items-center justify-between border-stone-800 border-b px-4 py-3">
        <h1 className="font-semibold text-sm tracking-wide">
          suparex <span className="text-stone-500">/ terminal playground</span>
        </h1>
        <Link to="/" className="text-stone-500 text-xs hover:text-stone-300">
          back to home
        </Link>
      </header>
      <div className="flex min-h-0 flex-1 gap-3 p-3">
        <TerminalPane label="pane A" />
        <TerminalPane label="pane B" />
      </div>
    </main>
  );
}
