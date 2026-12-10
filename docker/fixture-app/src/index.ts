import { createCounter } from "./counter";

const counter = createCounter();

const server = Bun.serve({
  port: 4000,
  fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/count") {
      return Response.json({ count: counter.get() });
    }
    if (url.pathname === "/increment" && request.method === "POST") {
      return Response.json({ count: counter.increment() });
    }
    return new Response("fixture-app: GET /count, POST /increment\n");
  },
});

console.log(`fixture-app listening on http://localhost:${server.port}`);
