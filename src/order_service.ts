import { createServer, type ServerResponse } from "node:http";
import { InfraiError, drainCommerceQueue, orderRequestSchema, submitOrder } from "./checkout_queue.js";

function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

async function requestBody(request: AsyncIterable<Uint8Array>): Promise<unknown> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of request) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

const server = createServer(async (request, response) => {
  try {
    if (request.method === "POST" && request.url === "/orders") {
      const parsed = orderRequestSchema.safeParse(await requestBody(request));
      if (!parsed.success) {
        json(response, 400, { error: "Invalid order", issues: parsed.error.flatten().fieldErrors });
        return;
      }
      const messageId = await submitOrder(parsed.data);
      json(response, 202, { orderId: parsed.data.orderId, messageId, state: "checkout_queued" });
      return;
    }
    if (request.method === "POST" && request.url === "/workers/drain") {
      json(response, 200, await drainCommerceQueue());
      return;
    }
    json(response, 404, { error: "Route not found" });
  } catch (error) {
    if (error instanceof InfraiError && error.status >= 400 && error.status < 500) {
      json(response, error.status, { error: error.code, message: error.message });
      return;
    }
    console.error(error);
    json(response, 500, { error: "Service request failed" });
  }
});

const port = Number(process.env.PORT ?? 3000);
server.listen(port, () => console.log(`order service listening on http://localhost:${port}`));
