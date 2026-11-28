import { createGateway, ApinepalProvider } from "nepali-payment-gateway";

const gateway = createGateway([
  new ApinepalProvider({
    apiKey: process.env.APINEPAL_SECRET_KEY!,
    // Choose the request field confirmed for your APINepal project; the public examples conflict.
    amountFormat: "npr",
    webhookUrl: "https://shop.example/webhooks/apinepal",
  }),
]);

const payment = await gateway.createPayment("apinepal", {
  amount: 25_000, // paisa (NPR 250)
  orderId: "order-123",
  returnUrl: "https://shop.example/payment/return",
  customer: { name: "Ram Sharma", email: "ram@example.com" },
}, { idempotencyKey: "order-123-attempt-1" });

// Persist providerData with the local order before redirecting the customer.
// Only a server-side lookup or a verified webhook can confirm payment.

async function confirmPayment(paymentId: string, storedProviderData: NonNullable<typeof payment.providerData>) {
  const verified = await gateway.verifyPayment("apinepal", paymentId, storedProviderData);
  if (verified.status !== "completed") throw new Error("APINepal payment is not confirmed");
  return verified;
}

async function verifyApinepalWebhook(rawBody: Uint8Array, signatureHeader: string) {
  return gateway.getProvider("apinepal").verifyWebhook(
    rawBody,
    signatureHeader,
    process.env.APINEPAL_WEBHOOK_SECRET!,
  );
}

void confirmPayment;
void verifyApinepalWebhook;
