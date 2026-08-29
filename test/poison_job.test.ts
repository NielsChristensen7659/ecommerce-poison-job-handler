import assert from "node:assert/strict";
import test from "node:test";
import { decideFailure, orderRequestSchema, type CommerceJob } from "../src/checkout_queue.js";

const job: CommerceJob = {
  kind: "commerce_job",
  stage: "receipt",
  attempt: 3,
  order: {
    orderId: "ord_1042",
    customerEmail: "creator@example.com",
    items: [{ sku: "camera-rig", quantity: 1 }],
    shippingAddress: "18 Editing Bay Road",
  },
};

test("the third failed receipt becomes a dead-letter record", () => {
  assert.deepEqual(decideFailure(job, "Template render failed"), {
    action: "dead_letter",
    record: {
      kind: "dead_letter",
      failedStage: "receipt",
      orderId: "ord_1042",
      attempts: 3,
      reason: "Template render failed",
    },
  });
});

test("the order boundary rejects an empty item list", () => {
  assert.equal(orderRequestSchema.safeParse({ ...job.order, items: [] }).success, false);
});
