/**
 * CheckoutSuccessPage: where Stripe sends the customer after paying.
 *
 * Landing here is NOT proof of payment (anyone can type this URL). The real
 * confirmation is the Stripe webhook, which updates the order's status on the
 * server. This page asks the API for the order every 2 seconds (up to ~30s)
 * and shows the real status.
 */
import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useCart } from "../cart/useCart";
import { getOrder } from "../lib/ordersApi";
import { useAuth } from "../auth/useAuth";


const POLL_INTERVAL_MS = 2000;
const MAX_ATTEMPTS = 15;

export default function CheckoutSuccessPage() {
  const [params] = useSearchParams();
  const orderId = params.get("order_id");
  const { clear } = useCart();   // <- wrong place
const { token } = useAuth();   // <- wrong place
 
  const [status, setStatus] = useState<string>("pending");
  const [timedOut, setTimedOut] = useState(false);

  // Empty the cart once (the ref stops React dev mode from running this twice).
  const cleared = useRef(false);
  useEffect(() => {
    if (cleared.current) return;
    cleared.current = true;
    clear();
  }, [clear]);

  // Poll the order until the webhook has changed its status.
  useEffect(() => {
    if (!orderId || !token) return;
    const id = orderId;
    const authToken = token;
    let cancelled = false;
    let attempts = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function poll() {
      try {
        const order = await getOrder(authToken, id); // <- token first
        if (cancelled) return;
        setStatus(order.status);
        if (order.status !== "pending") return; // paid or refunded: stop
      } catch {
        // Temporary error: just try again on the next tick.
      }
      attempts += 1;
      if (cancelled) return;
      if (attempts >= MAX_ATTEMPTS) {
        setTimedOut(true);
        return;
      }
      timer = setTimeout(poll, POLL_INTERVAL_MS);
    }

    poll();
    return () => {
      cancelled = true; // stop polling if the user leaves the page
      if (timer) clearTimeout(timer);
    };
  }, [orderId, token]);

  return (
    <div className="mx-auto max-w-lg p-6 text-center">
      {status === "paid" && (
        <>
          <h1 className="text-2xl font-bold">Payment confirmed. Thank you!</h1>
          <p className="mt-2 text-gray-700">Your order is paid and being prepared.</p>
        </>
      )}

      {status === "refunded" && (
        <>
          <h1 className="text-2xl font-bold">Sorry, we sold out</h1>
          <p className="mt-2 text-gray-700">
            An item in your order ran out of stock while you were paying. Your payment has been
            refunded automatically.
          </p>
        </>
      )}

      {status === "pending" && !timedOut && (
        <>
          <h1 className="text-2xl font-bold">Confirming your payment...</h1>
          <p className="mt-2 text-gray-700">This usually takes a few seconds.</p>
        </>
      )}

      {status === "pending" && timedOut && (
        <>
          <h1 className="text-2xl font-bold">Still confirming</h1>
          <p className="mt-2 text-gray-700">
            Your payment is taking longer than usual to confirm. Check your orders page in a minute.
          </p>
        </>
      )}

      <Link to="/orders" className="mt-4 inline-block rounded bg-black px-4 py-2 text-white">
        View my orders
      </Link>
    </div>
  );
}