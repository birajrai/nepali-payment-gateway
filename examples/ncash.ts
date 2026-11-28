import { createGateway, NcashProvider } from "nepali-payment-gateway";

const gateway = createGateway([
  new NcashProvider({
    apiKey: process.env.NCASH_CHECKOUT_API_KEY!,
    productName: "Order payment",
    // UAT is the default. Set baseUrl to the production API host from N-Cash onboarding.
  }),
]);

const payment = await gateway.createPayment("ncash", {
  amount: 5_000, // paisa (NPR 50)
  orderId: "order-123",
  returnUrl: "https://shop.example/payment/return",
  customer: { name: "Ram Bahadur", email: "ram@example.com" },
});

// Persist payment.providerData with the local order before sending the customer to checkout.
// Use payment.checkout.url as the browser redirect target; avoid logging the URL.

// In the server-side return handler, verify using the stored process ID and providerData.
async function confirmPayment(processId: string, providerData: NonNullable<typeof payment.providerData>) {
  const verified = await gateway.verifyPayment("ncash", processId, providerData);
  if (verified.status !== "completed") throw new Error("N-Cash payment is not confirmed");
  return verified;
}

void confirmPayment;
