import { createGateway, PaymentsnpProvider } from "nepali-payment-gateway";

const gateway = createGateway([
  new PaymentsnpProvider({ apiKey: process.env.PAYMENTSNP_API_KEY! }),
]);

const payment = await gateway.createPayment("paymentsnp", {
  amount: 150_000, // NPR 1,500.00 in paisa
  orderId: "order-1001", // also used as the idempotency key
  returnUrl: "https://shop.example/orders/1001",
  websiteUrl: "https://shop.example/cart",
});

// Persist payment.providerData with the order before redirecting.
if (payment.checkout?.type === "redirect") {
  console.log("Redirect customer to:", payment.checkout.url);
}

// In the return handler, load the session ID from persisted providerData.
export async function verifyPaymentsnpReturn(sessionId: string, orderId: string, amount: number) {
  const verified = await gateway.verifyPayment("paymentsnp", sessionId, { orderId, amount });
  return verified.status === "completed" && verified.amount === amount;
}

// In a webhook handler, pass the exact raw request bytes before JSON parsing.
export async function verifyPaymentsnpWebhook(rawBody: Uint8Array, signature: string, secret: string) {
  return gateway.getProvider("paymentsnp").verifyWebhook(rawBody, signature, secret);
}
