export type Currency = "NPR";
export type PaymentStatus = "created" | "pending" | "completed" | "failed" | "cancelled" | "expired" | "refunded" | "partially_refunded" | "reversed";
export type Capability = "createPayment" | "verifyPayment" | "getPayment" | "refund" | "recurring" | "payout" | "reconciliation" | "callbacks";
export type CheckoutAction = { type: "redirect"; url: string } | { type: "form"; method: "GET" | "POST"; url: string; fields: Record<string, string> } | { type: "html"; html: string } | { type: "qr"; format: "text" | "image/png"; data: string };
export interface CreatePaymentInput { amount: number; currency?: Currency; orderId: string; returnUrl: string; websiteUrl?: string; customer?: { name?: string; email?: string; phone?: string } }
export interface Payment { provider: string; merchantReference: string; providerReference?: string; amount: number; currency: Currency; status: PaymentStatus; checkout?: CheckoutAction; /** Serializable provider state. Persist and pass to verifyPayment when required by the provider. */ providerData?: Record<string, string | number | boolean | null>; raw?: unknown }
export interface ProviderOptions { fetch?: typeof fetch; timeoutMs?: number }
export interface RefundOptions { amount?: number; mobile?: string; }
export interface PaymentProvider<TCreateOptions = unknown> { readonly name: string; readonly capabilities: readonly Capability[]; createPayment(input: CreatePaymentInput, options?: TCreateOptions): Promise<Payment>; verifyPayment(reference: string, providerData?: Record<string, string | number | boolean | null>): Promise<Payment>; getPayment?(reference: string, providerData?: Record<string, string | number | boolean | null>): Promise<Payment>; refund?(reference: string, options?: RefundOptions): Promise<Payment>; }
export class GatewayError extends Error { constructor(message: string, readonly code: string, readonly provider?: string, options?: ErrorOptions) { super(message, options); this.name = new.target.name; } }
export class UnsupportedOperationError extends GatewayError { constructor(provider: string, operation: string) { super(`Provider "${provider}" does not support ${operation}`, "UNSUPPORTED_OPERATION", provider); } }
export class ProviderNotFoundError extends GatewayError { constructor(provider: string) { super(`Unknown payment provider: ${provider}`, "PROVIDER_NOT_FOUND", provider); } }
export class ValidationError extends GatewayError { constructor(message: string) { super(message, "VALIDATION_ERROR"); } }
export type ProviderMap = Record<string, PaymentProvider<any>>;
export class NepaliPaymentGateway<P extends ProviderMap = ProviderMap> {
 private providers = new Map<string, PaymentProvider<any>>();
 get providerNames(): string[] { return [...this.providers.keys()]; }
 getProvider<K extends keyof P & string>(name: K): P[K] { const p=this.providers.get(name); if (!p) throw new ProviderNotFoundError(name); return p as P[K]; }
 register<T extends PaymentProvider<any>>(provider: T): NepaliPaymentGateway<P & Record<T["name"], T>> { if (this.providers.has(provider.name)) throw new GatewayError(`Provider already registered: ${provider.name}`, "DUPLICATE_PROVIDER", provider.name); this.providers.set(provider.name, provider); return this as unknown as NepaliPaymentGateway<P & Record<T["name"], T>>; }
 createPayment<K extends keyof P & string>(name: K, input: CreatePaymentInput, options?: Parameters<P[K]["createPayment"]>[1]): Promise<Payment>;
 createPayment(name: string, input: CreatePaymentInput, options?: unknown): Promise<Payment> { validateInput(input); return this.getProvider(name).createPayment(input, options); }
 verifyPayment(name: string, reference: string, providerData?: Payment["providerData"]): Promise<Payment> { return this.getProvider(name).verifyPayment(reference, providerData); }
 getPayment(name: string, reference: string, providerData?: Payment["providerData"]): Promise<Payment> { const p=this.getProvider(name); if (!p.getPayment) throw new UnsupportedOperationError(name, "getPayment"); return p.getPayment(reference, providerData); }
 refund(name: string, reference: string, options: RefundOptions = {}): Promise<Payment> { const p=this.getProvider(name); if (!p.refund) throw new UnsupportedOperationError(name, "refund"); return p.refund(reference, options); }
}
function validateInput(input: CreatePaymentInput): void { if (!Number.isSafeInteger(input.amount) || input.amount <= 0) throw new ValidationError("amount must be a positive integer number of paisa"); if (!input.orderId.trim()) throw new ValidationError("orderId is required"); validateMerchantUrl(input.returnUrl, "returnUrl"); if (input.websiteUrl !== undefined) validateMerchantUrl(input.websiteUrl, "websiteUrl"); }
function validateMerchantUrl(value: string, field: string): void { try { const u=new URL(value); const secure=u.protocol === "https:" || (u.protocol === "http:" && u.hostname === "localhost"); if (!secure || u.username || u.password) throw new Error(); } catch { throw new ValidationError(`${field} must be a valid HTTPS URL (HTTP localhost is allowed for development) without embedded credentials`); } }
export function createGateway<const T extends readonly PaymentProvider<any>[]>(providers: T = [] as unknown as T): NepaliPaymentGateway<{ [K in T[number] as K["name"]]: K }> { const gateway=new NepaliPaymentGateway<{ [K in T[number] as K["name"]]: K }>(); for (const p of providers) gateway.register(p); return gateway; }
export { KhaltiProvider, type KhaltiOptions, type KhaltiTransactionPage, type KhaltiTransactionRecord, type KhaltiBank, type KhaltiBankingMode } from "./providers/khalti";
export { EsewaProvider, type EsewaOptions, type EsewaCallback } from "./providers/esewa";
export { EsewaIntentProvider, type EsewaIntentOptions } from "./providers/esewa";
export { ConnectIpsProvider, type ConnectIpsOptions } from "./providers/connectips";
export { NepalPayQrProvider, type NepalPayQrOptions, type NepalPayQrCallback, type NepalPayQrCreateOptions } from "./providers/nepalpay-qr";
export { CellpayUpgProvider, type CellpayUpgOptions, type CellpaySignatureMode } from "./providers/cellpay-upg";
export { HamroPayProvider, type HamroPayOptions, type HamroPayWebhook, type HamroPayProduct, type HamroPayCommissionConfig } from "./providers/hamropay";
export { PaymentsnpProvider, type PaymentsnpOptions, type PaymentsnpWebhookEvent, type PaymentsnpWebhookVerifyOptions } from "./providers/paymentsnp";
export { NcashProvider, type NcashOptions } from "./providers/ncash";
export { ApinepalProvider, type ApinepalOptions, type ApinepalCreateOptions, type ApinepalWebhookEvent, type ApinepalWebhookVerifyOptions } from "./providers/apinepal";
export { GatewayRootProvider, type GatewayRootOptions, type GatewayRootCreateOptions, type GatewayRootClaimOptions, type GatewayRootWebhookEvent, type GatewayRootWebhookHeaders, type GatewayRootWebhookVerifyOptions } from "./providers/gatewayroot";
export { EkPaymentProvider, type EkPaymentOptions, type EkPaymentCreateOptions, type EkPaymentProviderCode, type EkPaymentWebhookEvent, type EkPaymentWebhookVerifyOptions } from "./providers/ekpayment";
export { PayBridgeNpProvider, type PayBridgeNpOptions, type PayBridgeNpCreateOptions, type PayBridgeNpWebhookEvent, type PayBridgeNpWebhookVerifyOptions } from "./providers/paybridgenp";
