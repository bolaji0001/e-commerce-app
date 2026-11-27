import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { startCheckout } from "../lib/ordersApi";
import { useAuth } from "../auth/useAuth";

export default function CheckoutCancelPage() {
  const {token} = useAuth();
  const [params] = useSearchParams();
  const orderId = params.get("order_id");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function retry() {
    if (!orderId || !token) return;
    setLoading(true);
    setError(null);
    try {
     
      const { url } = await startCheckout(token!, orderId);
      window.location.assign(url);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not restart checkout");
      setLoading(false);
    }
  }

  return (
    <div className="mx-auto max-w-lg p-6 text-center">
      <h1 className="text-2xl font-bold">Payment cancelled</h1>
      <p className="mt-2 text-gray-700">
        Your order was saved but not paid. Your cart is unchanged.
      </p>
      {error && <p className="mt-2 text-red-600">{error}</p>}
      <div className="mt-4 flex justify-center gap-3">
        {orderId && (
          <button
            onClick={retry}
            disabled={loading}
            className="rounded bg-black px-4 py-2 text-white disabled:opacity-50"
          >
            {loading ? "Redirecting..." : "Try payment again"}
          </button>
        )}
        <Link to="/cart" className="rounded border px-4 py-2">
          Back to cart
        </Link>
      </div>
    </div>
  );
}