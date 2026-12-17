import { request } from "./authApi";

export type OrderItem = {
  product_id: string;
  name: string;
  quantity: number;
  unit_price_cents: number;
};

export type Order = {
  id: string;
  status: "pending" | "paid" | "cancelled";
  total_cents: number;
  created_at: string;
  items: OrderItem[];
};

export const createOrder = (
  token: string,
  items: { productId: string; quantity: number }[],
) => request<Order>("/orders", { method: "POST", body: { items }, token });

// Fetches one of the logged-in user's orders (GET /orders/:id).
// If you already have a function for this from Day 6, reuse it instead.
export function getOrder(orderId: string) {
  return request<{ status: string }>(`/orders/${orderId}`);
}

export function startCheckout(token: string, orderId: string) {
  return request<{ url: string }>(`/checkout/${orderId}`, { method: "POST" , token});
}
