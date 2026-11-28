import { createGateway, PayBridgeNpProvider } from "nepali-payment-gateway";

const gateway = createGateway([
  new PayBridgeNpProvider({
    apiKey: process.env.PAYBRIDGENP_API_KEY!,
    webhookSecret: process.env.PAYBRIDGENP_WEBHOOK_SECRET,
  }),
]);

const payment = await gateway.createPayment("paybridgenp", {
  amount: 5_000, // paisa (NPR 50)
  orderId: "order-123",
  returnUrl: "https://shop.example/payment/return",
  websiteUrl: "https://shop.example/cart",
}, { idempotencyKey: "checkout-order-123" });

// Persist providerData with your order before redirecting to payment.checkout.url.
// Verify the session and associated payment on your server before fulfillment.
async function confirmPayment(providerData: NonNullable<typeof payment.providerData>) {
  const result = await gateway.verifyPayment("paybridgenp", String(providerData.sessionId), providerData);
  if (result.status !== "completed") throw new Error("PayBridgeNP payment is not confirmed");
  return result;
}

void confirmPayment;
