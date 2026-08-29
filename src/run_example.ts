import { decideFailure, type CommerceJob, type OrderRequest } from "./checkout_queue.js";

const order: OrderRequest = {
  orderId: "ord_creator-kit-1042",
  customerEmail: "editor@example.com",
  items: [{ sku: "video-light-kit", quantity: 1 }],
  shippingAddress: "42 Studio Lane, Portland",
};

const finalReceiptAttempt: CommerceJob = {
  kind: "commerce_job",
  stage: "receipt",
  order,
  attempt: 3,
};

console.log(JSON.stringify(decideFailure(finalReceiptAttempt, "Receipt provider rejected the template"), null, 2));
