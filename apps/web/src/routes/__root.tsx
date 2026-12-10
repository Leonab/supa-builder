import { createRootRoute, HeadContent, Scripts } from "@tanstack/react-router";
import type { ReactNode } from "react";
import favicon from "../favicon.png?url";
import stylesheet from "../styles.css?url";

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "suparex" },
    ],
    links: [
      { rel: "icon", href: favicon, type: "image/png" },
      { rel: "stylesheet", href: stylesheet },
    ],
  }),
  shellComponent: RootDocument,
});

function RootDocument({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body className="min-h-screen bg-stone-100 text-stone-900 antialiased">
        {children}
        <Scripts />
      </body>
    </html>
  );
}
