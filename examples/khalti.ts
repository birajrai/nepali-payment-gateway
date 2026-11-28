import { createGateway, KhaltiProvider } from "nepali-payment-gateway";

const secretKey = process.env.KHALTI_SECRET_KEY;
if (!secretKey) throw new Error("Set KHALTI_SECRET_KEY in the server environment");

const gateway = createGateway([
  new KhaltiProvider({ secretKey, environment: "sandbox" })
]);

const payment = await gateway.createPayment("khalti", {
  amount: 1_000, // paisa (NPR 10)
  orderId: "order-123",
  websiteUrl: "https://shop.example",
  returnUrl: "https://shop.example/payments/return"
});

// Store the order ID and pidx with the order. Redirect the customer to checkout.url.
console.log({ orderId: payment.merchantReference, pidx: payment.providerReference, checkout: payment.checkout });

// In your return handler, load the stored pidx for this order and verify it.
export async function verifyKhaltiReturn(pidx: string) {
  const verified = await gateway.verifyPayment("khalti", pidx);
  // Also compare the verified amount and merchant order against your stored order.
  return { status: verified.status, amount: verified.amount };
}
