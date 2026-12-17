/**
 * webhooks.ts: receives events from Stripe.
 *
 * WHY THIS FILE EXISTS
 * The redirect to /checkout/success is NOT proof of payment (anyone can type
 * that URL). The only trustworthy proof is a message sent by Stripe directly
 * to this server, signed with a secret only Stripe and we know.
 *
 * WHAT HAPPENS WHEN A PAYMENT SUCCEEDS
 *   1. Verify the signature (reject forged requests).
 *   2. Skip the event if we've already processed it (Stripe retries).
 *   3. Lock the order row so two events can't change it at the same time.
 *   4. Check the amount Stripe charged matches our saved order items.
 *   5. Reduce stock with a guarded update that can never go below zero.
 *   6a. Enough stock  -> mark the order 'paid'.
 *   6b. Not enough    -> refund the payment and mark the order 'refunded'.
 *   Everything in 2-6 happens in ONE database transaction.
 *
 * IMPORTANT: this router must be mounted BEFORE express.json() in index.ts.
 * Signature verification needs the exact raw bytes Stripe sent; once
 * express.json() parses the body, those bytes are gone and verification fails.
 */
import express, { Router } from "express";
import type { Request, Response } from "express";
import type { PoolClient } from "pg";
import Stripe from "stripe";
import { z } from "zod";
import { pool } from "../db/pool.js";
import { stripe } from "../stripe/client.js";

export const webhooksRouter = Router();

// The signing secret (starts with whsec_). Stripe gives us one per endpoint.
// We refuse to start without it so we never accept unverified events.
const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
if (!webhookSecret) {
  throw new Error("STRIPE_WEBHOOK_SECRET is not set");
}

// The order id we put in the session metadata must be a valid UUID.
const orderIdSchema = z.string().uuid();

/**
 * Reduces stock for every item in an order.
 * Returns true if ALL items had enough stock, false if any did not.
 *
 * The WHERE clause "stock >= quantity" makes the update atomic: the database
 * checks and subtracts in one step, so two customers buying the last item at
 * the same moment cannot both succeed (one update will match 0 rows).
 *
 * Items are processed in a fixed order (by product_id) so two orders touching
 * the same products always lock rows in the same order, which prevents
 * deadlocks.
 */
async function reduceStock(client: PoolClient, orderId: string): Promise<boolean> {
  const items = await client.query(
    "select product_id, quantity from order_items where order_id = $1 order by product_id",
    [orderId],
  );

  for (const item of items.rows) {
    const result = await client.query(
      "update products set stock = stock - $1 where id = $2 and stock >= $1",
      [item.quantity, item.product_id],
    );
    if (result.rowCount === 0) {
      return false; // not enough stock for this product
    }
  }
  return true;
}

/**
 * Handles one "checkout.session.completed" event inside an open transaction.
 * Throws on unexpected problems, which makes the caller roll back and return
 * 500 so Stripe retries later.
 */
async function handleCheckoutCompleted(
  client: PoolClient,
  session: Stripe.Checkout.Session,
): Promise<void> {
  // Ignore sessions that aren't actually paid (can happen with delayed methods).
  if (session.payment_status !== "paid") {
    console.log(`Session ${session.id} not paid yet (${session.payment_status}), ignoring`);
    return;
  }

  // Which order is this payment for? We stored its id in metadata on Day 8.
  const parsedId = orderIdSchema.safeParse(session.metadata?.order_id);
  if (!parsedId.success) {
    console.error(`Session ${session.id} has no valid order_id in metadata`);
    return; // nothing we can do; acknowledge so Stripe stops retrying
  }
  const orderId = parsedId.data;

  // Lock the order row until the transaction ends (FOR UPDATE).
  const orderResult = await client.query(
    "select id, status from orders where id = $1 for update",
    [orderId],
  );
  const order = orderResult.rows[0];
  if (!order) {
    console.error(`Order ${orderId} not found for session ${session.id}`);
    return;
  }
  if (order.status !== "pending") {
    console.log(`Order ${orderId} is already ${order.status}, nothing to do`);
    return;
  }

  // Stripe's id for the money we received; needed if we must refund.
  const paymentIntentId =
    typeof session.payment_intent === "string" ? session.payment_intent : null;
  if (!paymentIntentId) {
    throw new Error(`Session ${session.id} has no payment_intent`);
  }

  // Safety check: the amount Stripe charged must equal our saved order total.
  const totalResult = await client.query(
    "select coalesce(sum(quantity * unit_price_cents), 0)::int as total from order_items where order_id = $1",
    [orderId],
  );
  const expectedTotal: number = totalResult.rows[0].total;
  const amountMatches =
    session.amount_total === expectedTotal && session.currency === "cad";

  // Try to reduce stock. A SAVEPOINT lets us undo just the stock changes
  // (not the whole transaction) if one item turns out to be sold out.
  let canFulfil = false;
  if (amountMatches) {
    await client.query("savepoint stock_reduction");
    canFulfil = await reduceStock(client, orderId);
    if (!canFulfil) {
      await client.query("rollback to savepoint stock_reduction");
    }
  }

  if (canFulfil) {
    await client.query(
      `update orders
          set status = 'paid',
              paid_at = now(),
              stripe_payment_intent_id = $2
        where id = $1`,
      [orderId, paymentIntentId],
    );
    console.log(`Order ${orderId} marked paid`);
    return;
  }

  // Either the amount didn't match or an item sold out: give the money back.
  // The idempotency key means a retried webhook can never refund twice.
  const reason = amountMatches ? "out of stock" : "amount mismatch";
  console.warn(`Refunding order ${orderId}: ${reason}`);
  await stripe.refunds.create(
    { payment_intent: paymentIntentId },
    { idempotencyKey: `refund-${orderId}` },
  );
  await client.query(
    `update orders
        set status = 'refunded',
            stripe_payment_intent_id = $2
      where id = $1`,
    [orderId, paymentIntentId],
  );
}

/**
 * POST /webhooks/stripe
 * express.raw() keeps the body as a Buffer (the exact bytes Stripe signed).
 */
webhooksRouter.post(
  "/stripe",
  express.raw({ type: "application/json" }),
  async (req: Request, res: Response) => {
    // 1. Verify the signature. If it fails, the request is not from Stripe.
    const signature = req.headers["stripe-signature"];
    if (typeof signature !== "string") {
      return res.status(400).json({ error: "Missing signature" });
    }

    let event: Stripe.Event;
    try {
      event = stripe.webhooks.constructEvent(req.body, signature, webhookSecret);
    } catch (err) {
      console.error(
        "Webhook signature verification failed:",
        err instanceof Error ? err.message : err,
        "| body is Buffer:",
        Buffer.isBuffer(req.body),
        "| secret starts with:",
        webhookSecret.slice(0, 8),
      );
      return res.status(400).json({ error: "Invalid signature" });
    }

    // 2. Process inside one transaction.
    const client = await pool.connect();
    try {
      await client.query("begin");

      // Record the event id. If it was already recorded, we've handled it:
      // acknowledge and stop (this is the idempotency guard).
      const inserted = await client.query(
        "insert into stripe_events (id, type) values ($1, $2) on conflict (id) do nothing returning id",
        [event.id, event.type],
      );
      if (inserted.rowCount === 0) {
        await client.query("commit");
        return res.json({ received: true, duplicate: true });
      }

      if (event.type === "checkout.session.completed") {
        await handleCheckoutCompleted(client, event.data.object as Stripe.Checkout.Session);
      }
      // Other event types are recorded but ignored.

      await client.query("commit");
      return res.json({ received: true });
    } catch (err) {
      // Roll back everything (including the recorded event id) so Stripe's
      // automatic retry will try again from scratch.
      await client.query("rollback").catch(() => undefined);
      console.error("Webhook processing failed:", err);
      return res.status(500).json({ error: "Webhook handler failed" });
    } finally {
      client.release(); // always give the connection back to the pool
    }
  },
);