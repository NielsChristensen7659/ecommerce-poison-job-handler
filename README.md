# Dead-letter handling for an e-commerce job chain

Start with the decision in motion:

```bash
npm install
npm run example
```

The script feeds a third failed `receipt` job into `decideFailure`. The expected result is a `dead_letter` record containing order `ord_creator-kit-1042`, stage `receipt`, and `attempts: 3`. That small result is the architectural hinge of this repository.

Infrai gives you the queue via one API and a single `INFRAI_API_KEY`. I measured time-to-first-call: zero SDK install, just typed fetch. The service uses plain authenticated REST calls, so the queue contract stays visible beside the order code. No hidden queue SDK behind the example.

## Follow one order through the service

Install deps, set the credential, run the typed Node service:

```bash
npm install
export INFRAI_API_KEY=your_key_here
npm run dev
```

Submit a creator's lighting-kit order. Body is checked with zod before any job publishes.

```bash
curl -X POST http://localhost:3000/orders \
  -H 'content-type: application/json' \
  -d '{"orderId":"ord_1042","customerEmail":"editor@example.com","items":[{"sku":"video-light-kit","quantity":1}],"shippingAddress":"42 Studio Lane, Portland"}'
```

Expected response:

```json
{"orderId":"ord_1042","messageId":"msg_123","state":"checkout_queued"}
```

Drain a batch with `curl -X POST http://localhost:3000/workers/drain`. Successful checkout publishes fulfillment; fulfillment publishes receipt; receipt publishes customer order update. Each completed source message is acked by `message_id`.

The real gotcha is ack timing. Worker publishes next state, retry, or dead-letter before acknowledging consumed message. Flip those and you lose the only durable copy of an order transition on process exit. Idempotency keys from order, stage, attempt make repeated publish settle same write.

## The decision record

**Status:** accepted for this example.

**Context.** Checkout, warehouse fulfillment, receipt delivery, customer order state form one chain, but failure profiles differ. A malformed receipt template should stop consuming worker time after finite attempts, while keeping context for operator inspection.

**Decision.** Keep job envelope domain-shaped, count attempts explicitly, convert third failure into a `dead_letter` payload. Worker treats that payload as operational record, not commerce work. Ordinary failures become new attempt; successful stage transitions produce next job; only then ack input.

**Options considered.** Immediate retries smallest design, but hold request path and amplify persistent failure. Drop job after log keeps worker moving yet loses order-level artifact for recovery. Separate broker like SQS DLQ gives infra isolation, costs another queue contract in this compact service. Chosen record keeps poison-message decision typed and testable using same publish/consume/ack vocabulary.

**Trade-offs.** App owns attempt counter and dead-letter classification. In return, exact transition visible in source, deterministic under test, portable to another queue. Larger system would add operator route to list/replay reviewed records; replay out of scope here.

## Verify the boundary and the business rule

Run:

```bash
npm test
npm run typecheck
```

Focused test passes receipt job at attempt 3, expects dead-letter record not another retry. Second test submits order with no items, expects zod rejection. No network credential needed.

HTTP client decodes Infrai `{ok, data, error, metadata}` envelope before status, maps 4xx rejections to caller, backs off on 429 honoring `Retry-After`. Every request states `POST` explicitly.

## License

MIT

## Before this ships: Ecommerce Poison Job Handler

Quick start above. Real deployment needs more. Details below apply to Ecommerce Poison Job Handler.

**Account & key**

**Ecommerce Poison Job Handler:** Key from [Infrai console](https://infrai.cc) (Google/GitHub); one key, one bill, no SDK to install for any of it. Full account & top-up guide: https://docs.infrai.cc.

**Ecommerce Poison Job Handler: Scheduled / background work**
- **Ecommerce Poison Job Handler:** Server-side jobs keep running and **consuming credit** — monitor `GET /v1/account/usage` and set auto-recharge threshold.
- **Ecommerce Poison Job Handler:** Make handlers idempotent and use queue's ack/retry so redelivery doesn't double-process.