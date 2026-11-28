import { createGateway, HamroPayProvider } from "nepali-payment-gateway";

const gateway = createGateway([
  new HamroPayProvider({
    merchantId: process.env.HAMRO_MERCHANT_ID!,
    clientId: process.env.HAMRO_CLIENT_ID!,
    clientApiKey: process.env.HAMRO_CLIENT_API_KEY!,
    clientSecret: process.env.HAMRO_CLIENT_SECRET!,
    webhookSecret: process.env.HAMRO_WEBHOOK_SECRET,
    failureUrl: "https://shop.example/payments/failed",
    environment: "sandbox"
  })
]);

const payment = await gateway.createPayment("hamropay", {
  amount: 12_550, // paisa (NPR 125.50)
  orderId: "order-1001", // Hamro Pay allows at most 25 characters
  websiteUrl: "https://shop.example",
  returnUrl: "https://shop.example/payments/return"
});

// Persist merchantReference, expected amount, and providerData with the order.
// Render checkout as an escaped POST form in your server-side template.
console.log(payment.checkout);

// On return, load the saved providerData and expected amount for the order.
export async function verifyHamroPayReturn(orderId: string, providerData: NonNullable<typeof payment.providerData>) {
  const verified = await gateway.verifyPayment("hamropay", orderId, providerData);
  return verified.status === "completed" && verified.amount === providerData.expectedAmount;
}
