import { z } from "zod";

const API_BASE = "https://api.infrai.cc";
const QUEUE = "commerce-jobs";
const MAX_ATTEMPTS = 3;

const stageSchema = z.enum([
  "checkout",
  "fulfillment",
  "receipt",
  "customer_order_update",
]);

export const orderRequestSchema = z.object({
  orderId: z.string().min(1),
  customerEmail: z.string().email(),
  items: z.array(z.object({ sku: z.string().min(1), quantity: z.number().int().positive() })).min(1),
  shippingAddress: z.string().min(5),
});

export type OrderRequest = z.infer<typeof orderRequestSchema>;
export type Stage = z.infer<typeof stageSchema>;

export type CommerceJob = {
  kind: "commerce_job";
  stage: Stage;
  order: OrderRequest;
  attempt: number;
};

export type DeadLetter = {
  kind: "dead_letter";
  failedStage: Stage;
  orderId: string;
  attempts: number;
  reason: string;
};

const commerceJobSchema = z.object({
  kind: z.literal("commerce_job"),
  stage: stageSchema,
  order: orderRequestSchema,
  attempt: z.number().int().positive(),
});

const deadLetterSchema = z.object({
  kind: z.literal("dead_letter"),
  failedStage: stageSchema,
  orderId: z.string().min(1),
  attempts: z.number().int().positive(),
  reason: z.string().min(1),
});

const queuePayloadSchema = z.discriminatedUnion("kind", [commerceJobSchema, deadLetterSchema]);

type Envelope<T> = {
  ok: boolean;
  data?: T;
  error?: { code?: string; message?: string; hint?: string };
  metadata?: unknown;
};

type QueueMessage = { message_id: string; payload: unknown };

export class InfraiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details: Envelope<unknown>["error"];

  constructor(
    code: string,
    status: number,
    details: Envelope<unknown>["error"],
  ) {
    super(details?.message ?? details?.hint ?? code);
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

function apiKey(): string {
  const key = process.env.INFRAI_API_KEY;
  if (!key) throw new Error("Set INFRAI_API_KEY before calling the queue.");
  return key;
}

function retryDelay(response: Response, attempt: number): number {
  const retryAfter = response.headers.get("retry-after");
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds)) return seconds * 1_000;
    const at = Date.parse(retryAfter);
    if (Number.isFinite(at)) return Math.max(0, at - Date.now());
  }
  return 250 * 2 ** attempt;
}

const sleep = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function call<T>(path: string, body: Record<string, unknown>, idempotencyKey?: string): Promise<T> {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const response = await fetch(`${API_BASE}${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey()}`,
        "Content-Type": "application/json",
        ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
      },
      body: JSON.stringify(body),
    });

    const envelope = (await response.json()) as Envelope<T>;
    if (!envelope.ok) {
      if (response.status === 429 && attempt < 3) {
        await sleep(retryDelay(response, attempt));
        continue;
      }
      throw new InfraiError(envelope.error?.code ?? "INFRAI_REQUEST_REJECTED", response.status, envelope.error);
    }
    if (!response.ok || envelope.data === undefined) {
      throw new Error(`Queue transport failed with HTTP ${response.status}`);
    }
    return envelope.data;
  }
  throw new Error("Queue retry budget exhausted.");
}

// A small namespace keeps the copyable call sites close to the REST contract.
export const infrai = {
  queue: {
    publish: (payload: CommerceJob | DeadLetter, idempotencyKey: string) =>
      call<{ message_id: string }>("/v1/queue/publish", { queue: QUEUE, payload }, idempotencyKey),
    consume: (maxMessages: number, visibilityTimeout: number) =>
      call<{ items: QueueMessage[] }>("/v1/queue/consume", {
        queue: QUEUE,
        max_messages: maxMessages,
        visibility_timeout: visibilityTimeout,
      }),
    ack: (messageId: string) =>
      call<Record<string, unknown>>(
        "/v1/queue/ack",
        { queue: QUEUE, message_id: messageId },
        `ack:${messageId}`,
      ),
  },
};

export type FailureDecision =
  | { action: "retry"; job: CommerceJob }
  | { action: "dead_letter"; record: DeadLetter };

export function decideFailure(job: CommerceJob, reason: string): FailureDecision {
  if (job.attempt < MAX_ATTEMPTS) {
    return { action: "retry", job: { ...job, attempt: job.attempt + 1 } };
  }
  return {
    action: "dead_letter",
    record: {
      kind: "dead_letter",
      failedStage: job.stage,
      orderId: job.order.orderId,
      attempts: job.attempt,
      reason,
    },
  };
}

function nextJob(job: CommerceJob): CommerceJob | undefined {
  const next: Partial<Record<Stage, Stage>> = {
    checkout: "fulfillment",
    fulfillment: "receipt",
    receipt: "customer_order_update",
  };
  const stage = next[job.stage];
  return stage ? { ...job, stage, attempt: 1 } : undefined;
}

async function perform(job: CommerceJob): Promise<void> {
  console.log(`${job.stage}: ${job.order.orderId}`);
}

export async function submitOrder(order: OrderRequest): Promise<string> {
  const job: CommerceJob = { kind: "commerce_job", stage: "checkout", order, attempt: 1 };
  const result = await infrai.queue.publish(job, `order:${order.orderId}:checkout:1`);
  return result.message_id;
}

export async function drainCommerceQueue(): Promise<{ completed: number; retried: number; deadLettered: number }> {
  const { items } = await infrai.queue.consume(10, 30);
  const result = { completed: 0, retried: 0, deadLettered: 0 };

  for (const message of items) {
    const parsed = queuePayloadSchema.safeParse(message.payload);
    if (!parsed.success) continue;
    if (parsed.data.kind === "dead_letter") {
      console.log(`dead letter retained for order ${parsed.data.orderId}`);
      await infrai.queue.ack(message.message_id);
      result.deadLettered += 1;
      continue;
    }

    // The schema has validated the discriminated branch; retain the queue's
    // required CommerceJob contract even when callers compile without strict
    // null-checking (which makes Zod-inferred fields appear optional).
    const job = parsed.data as CommerceJob;
    try {
      await perform(job);
      const next = nextJob(job);
      if (next) {
        await infrai.queue.publish(next, `order:${job.order.orderId}:${next.stage}:1`);
      }
      result.completed += 1;
    } catch (error) {
      const decision = decideFailure(job, error instanceof Error ? error.message : "Job failed");
      const payload = decision.action === "retry" ? decision.job : decision.record;
      const suffix = decision.action === "retry" ? `${job.stage}:${payload.kind === "commerce_job" ? payload.attempt : job.attempt}` : `dead-letter:${job.stage}`;
      await infrai.queue.publish(payload, `order:${job.order.orderId}:${suffix}`);
      decision.action === "retry" ? (result.retried += 1) : (result.deadLettered += 1);
    }
    await infrai.queue.ack(message.message_id);
  }
  return result;
}
