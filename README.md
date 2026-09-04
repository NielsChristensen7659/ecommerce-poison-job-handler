# Dead-letter handling for an e-commerce job chain

Start with the decision in motion:

```bash
npm install
npm run example
```

The script feeds a third failed `receipt` job into `decideFailure`. The expected result is a `dead_letter` record containing order `ord_creator-kit-1042`, stage `receipt`, and `attempts: 3`. That small result is the architectural hinge of this repository.

Infrai supplies the queue through one API and a single `INFRAI_API_KEY`; the service uses plain authenticated REST calls, so the queue contract stays visible beside the order code. There is no queue SDK hidden behind the example.

## Follow one order through the service

Install dependencies, provide the credential, and start the typed Node service:

```bash
npm install
export INFRAI_API_KEY=your_key_here
npm run dev
```

Submit a creator's lighting-kit order. The body is checked with zod before any job is published.

```bash
curl -X POST http://localhost:3000/orders \
  -H 'content-type: application/json' \
  -d '{"orderId":"ord_1042","customerEmail":"editor@example.com","items":[{"sku":"video-light-kit","quantity":1}],"shippingAddress":"42 Studio Lane, Portland"}'
```

Expected response:

```json
{"orderId":"ord_1042","messageId":"msg_123","state":"checkout_queued"}
```

Drain a batch with `curl -X POST http://localhost:3000/workers/drain`. A successful checkout publishes fulfillment; fulfillment publishes receipt; receipt publishes the customer order update. Each completed source message is acknowledged by `message_id`.

The one real gotcha is acknowledgement timing. The worker publishes the next state, retry, or dead-letter record before acknowledging the message it consumed. Reversing those two operations can erase the only durable copy of an order transition when the process exits between calls. Idempotency keys derived from the order, stage, and attempt make a repeated publish settle on the same write.

## The decision record

**Status:** accepted for this example.

**Context.** Checkout, warehouse fulfillment, receipt delivery, and the customer-facing order state form one chain, but they do not share the same failure profile. A malformed receipt template should stop consuming worker time after a finite number of attempts, while preserving enough context for an operator to inspect the order.

**Decision.** Keep the job envelope domain-shaped, count attempts explicitly, and convert the third failure into a `dead_letter` payload. The worker recognizes that payload as an operational record instead of running it as commerce work. Ordinary failures become a new attempt; successful stage transitions produce the next job; only then is the input acknowledged.

**Options considered.** Immediate retries were the smallest design, but they hold the request path and amplify a persistent failure. Dropping a job after logging it keeps the worker moving but loses the order-level artifact needed for recovery. A separate broker patterned after an SQS DLQ offers infrastructure-level isolation, at the cost of another queue contract in this compact service. The chosen record keeps the poison-message decision typed and testable while using the same publish, consume, and acknowledge vocabulary as the rest of the workflow.

**Trade-offs.** The application owns the attempt counter and dead-letter classification. In return, the exact transition is visible in source, deterministic under test, and portable to another queue. A larger system would usually add an operator route that lists and replays reviewed records; replay is intentionally outside this focused example.

## Verify the boundary and the business rule

Run:

```bash
npm test
npm run typecheck
```

The focused test passes a receipt job at attempt 3 and expects a dead-letter record, rather than another retry. A second test submits an order with no items and expects zod validation to reject it. Neither test needs a network credential.

The HTTP client decodes the Infrai `{ok, data, error, metadata}` envelope before interpreting status, maps ordinary 4xx rejections back to the caller, and backs off on 429 while honoring `Retry-After`. Every request states `POST` explicitly.

## License

MIT

## Before this ships: Ecommerce Poison Job Handler

Quick start is above. For a real deployment you'll also need: The details below apply to Ecommerce Poison Job Handler.

**Account & key**

**Ecommerce Poison Job Handler:** Your key comes from the [Infrai console](https://infrai.cc) (Google/GitHub); one key, one bill, no SDK to install for any of it. Full account & top-up guide: https://docs.infrai.cc.

**Ecommerce Poison Job Handler: Scheduled / background work**
- **Ecommerce Poison Job Handler:** Server-side jobs keep running and **consuming credit** — monitor `GET /v1/account/usage` and set an auto-recharge threshold.
- **Ecommerce Poison Job Handler:** Make handlers idempotent and use the queue's ack/retry so a redelivery doesn't double-process.
