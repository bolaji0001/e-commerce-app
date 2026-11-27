import { useEffect, useRef } from "react";
import { Link } from "react-router-dom";
import { useCart } from "../cart/useCart";

export default function CheckoutSuccessPage() {
  const { clear } = useCart();
  const cleared = useRef(false);

  useEffect(() => {
    if (cleared.current) return;
    cleared.current = true;
    clear();
  }, [clear]);

  return (
    <div className="mx-auto max-w-lg p-6 text-center">
      <h1 className="text-2xl font-bold">Thank you!</h1>
      <p className="mt-2 text-gray-700">
        Your payment is being confirmed. Your order will show as paid shortly.
      </p>
      <Link to="/orders" className="mt-4 inline-block rounded bg-black px-4 py-2 text-white">
        View my orders
      </Link>
    </div>
  );
}