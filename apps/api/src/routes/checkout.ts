import { Router } from "express";
import { z } from "zod";
import { pool } from "../db/pool.js";
import { requireAuth } from "../middleware/auth.js";
import { stripe } from "../stripe/client.js";

export const checkoutRouter = Router();

const orderIdSchema = z.string().uuid();

checkoutRouter.post("/:orderId", requireAuth, async (req, res, next) => {
  try {
    const parsed = orderIdSchema.safeParse(req.params.orderId);
    if (!parsed.success) {
      return res.status(404).json({ error: "Order not found" });
    }
    const orderId = parsed.data;

    // Use the same way your other routes read the logged-in user's id.
    // Check apps/api/src/routes/orders.ts. It may be req.user!.id or similar.
    const userId = req.user!.id;

    // 1. The order must exist and belong to this user
    const orderResult = await pool.query(
      "select id, status from orders where id = $1 and user_id = $2",
      [orderId, userId],
    );
    const order = orderResult.rows[0];
    if (!order) {
      return res.status(404).json({ error: "Order not found" });
    }
    if (order.status !== "pending") {
      return res.status(409).json({ error: "Order is not awaiting payment" });
    }

    // 2. Build the Stripe line items from the SAVED order items
    const itemsResult = await pool.query(
      `select p.name, oi.quantity, oi.unit_price_cents
         from order_items oi
         join products p on p.id = oi.product_id
        where oi.order_id = $1`,
      [orderId],
    );
    if (itemsResult.rows.length === 0) {
      return res.status(409).json({ error: "Order has no items" });
    }

    const webUrl = process.env.WEB_URL ?? "http://localhost:5173";

    // 3. Create the hosted checkout page
    const session = await stripe.checkout.sessions.create(
      {
        mode: "payment",
        line_items: itemsResult.rows.map((row) => ({
          quantity: row.quantity,
          price_data: {
            currency: "cad",
            unit_amount: row.unit_price_cents,
            product_data: { name: row.name },
          },
        })),
        client_reference_id: orderId,
        metadata: { order_id: orderId },
        success_url: `${webUrl}/checkout/success?order_id=${orderId}`,
        cancel_url: `${webUrl}/checkout/cancel?order_id=${orderId}`,
      },
      { idempotencyKey: `checkout-${orderId}` },
    );

    // 4. Remember which Stripe session belongs to this order
    await pool.query("update orders set stripe_session_id = $1 where id = $2", [
      session.id,
      orderId,
    ]);

    return res.json({ url: session.url });
  } catch (err) {
    next(err);
  }
});