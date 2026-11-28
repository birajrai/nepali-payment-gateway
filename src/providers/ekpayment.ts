import { createHmac, timingSafeEqual } from "node:crypto";
import { GatewayError, type CreatePaymentInput, type Payment, type PaymentProvider, type ProviderOptions } from "../index";
import { assertHttpsUrl, normalizeHttpsBaseUrl } from "../utils/url";

export type EkPaymentProviderCode = "esewa" | "khalti" | "connectips" | "fonepay" | "nepalpay" | "mock";

export interface EkPaymentOptions extends ProviderOptions {
  apiKey: string;
  baseUrl?: string;
}

export interface EkPaymentCreateOptions {
  idempotencyKey: string;
  allowedProviders?: EkPaymentProviderCode[];
  cancelUrl?: string;
  description?: string;
  expiresInSec?: number;
}

export interface EkPaymentWebhookVerifyOptions {
  toleranceSeconds?: number;
  now?: number;
}

export interface EkPaymentWebhookEvent {
  id: string;
  object: "event";
  type: string;
  mode?: "test" | "live";
  livemode?: boolean;
  createdAt?: string;
  data: { object: Record<string, unknown> };
}

interface SessionResponse {
  id: string;
  status: string;
  amountPaisa: number;
  currency: string;
  metadata?: Record<string, unknown> | null;
  checkoutUrl?: string;
  paymentId?: string | null;
  expiresAt?: string;
  [key: string]: unknown;
}

interface PaymentResponse {
  id: string;
  status: string;
  sessionId: string;
  amountPaisa: number;
  provider?: string | null;
  providerRef?: string | null;
  currency?: string;
  metadata?: Record<string, unknown> | null;
  [key: string]: unknown;
}

export class EkPaymentProvider implements PaymentProvider<EkPaymentCreateOptions> {
  readonly name = "ekpayment";
  readonly capabilities = ["createPayment", "verifyPayment", "getPayment", "callbacks"] as const;
  private readonly baseUrl: string;
  private readonly fetcher: typeof fetch;
  private readonly timeoutMs: number;

  constructor(private readonly options: EkPaymentOptions) {
    if (!options.apiKey?.trim()) throw new TypeError("EK Payment apiKey is required");
    this.baseUrl = normalizeHttpsBaseUrl(options.baseUrl ?? "https://payment-api.ekrasunya.com/api/v1", this.name);
    this.fetcher = (options.fetch ?? globalThis.fetch).bind(globalThis);
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  async createPayment(input: CreatePaymentInput, createOptions: EkPaymentCreateOptions): Promise<Payment> {
    validateCreateOptions(createOptions);
    if (!Number.isSafeInteger(input.amount) || input.amount < 1000 || input.amount > 100_000_000) {
      throw new GatewayError("EK Payment amount must be between 1000 and 100000000 paisa", "INVALID_AMOUNT", this.name);
    }
    assertHttpsUrl(input.returnUrl, this.name, "return URL");
    if (createOptions.cancelUrl) assertHttpsUrl(createOptions.cancelUrl, this.name, "cancel URL");
    if (createOptions.description !== undefined && createOptions.description.length > 200) {
      throw new GatewayError("EK Payment description must be at most 200 characters", "VALIDATION_ERROR", this.name);
    }
    if (input.customer?.name !== undefined && input.customer.name.length > 120) {
      throw new GatewayError("EK Payment customer name must be at most 120 characters", "VALIDATION_ERROR", this.name);
    }
    if (input.customer?.phone !== undefined && !/^\+[1-9]\d{1,14}$/.test(input.customer.phone)) {
      throw new GatewayError("EK Payment customer phone must use E.164 format", "VALIDATION_ERROR", this.name);
    }
    const body = {
      amountPaisa: input.amount,
      currency: input.currency ?? "NPR",
      returnUrl: input.returnUrl,
      ...(createOptions.cancelUrl ? { cancelUrl: createOptions.cancelUrl } : {}),
      description: createOptions.description ?? createOrderDescription(input, this.name),
      metadata: { orderId: input.orderId },
      ...(input.customer ? { customer: input.customer } : {}),
      ...(createOptions.allowedProviders ? { allowedProviders: createOptions.allowedProviders } : {}),
      ...(createOptions.expiresInSec !== undefined ? { expiresInSec: createOptions.expiresInSec } : {}),
    };
    const session = unwrapSession(await this.request("POST", "/checkout/sessions", body, createOptions.idempotencyKey));
    assertSessionMatches(session, input.orderId, input.amount);
    if (typeof session.checkoutUrl !== "string") throw new GatewayError("EK Payment response is missing checkoutUrl", "INVALID_PROVIDER_RESPONSE", this.name);
    assertHttpsUrl(session.checkoutUrl, this.name, "checkout URL");
    return sessionToPayment(session, input.orderId, input.amount);
  }

  verifyPayment(sessionId: string, providerData?: Payment["providerData"]): Promise<Payment> {
    return this.getPayment(sessionId, providerData);
  }

  async getPayment(sessionId: string, providerData?: Payment["providerData"]): Promise<Payment> {
    if (typeof sessionId !== "string" || !sessionId.trim()) throw new GatewayError("EK Payment session ID is required", "VALIDATION_ERROR", this.name);
    if (!providerData || providerData.sessionId !== sessionId || typeof providerData.orderId !== "string"
      || typeof providerData.amount !== "number" || !Number.isSafeInteger(providerData.amount)) {
      throw new GatewayError("EK Payment verification requires persisted sessionId, orderId, and amount from Payment.providerData", "MISSING_PROVIDER_DATA", this.name);
    }
    const session = unwrapSession(await this.request("GET", `/checkout/sessions/${encodeURIComponent(sessionId)}`));
    assertSessionMatches(session, providerData.orderId, providerData.amount);
    if (session.id !== sessionId) throw new GatewayError("EK Payment returned a different checkout session", "PAYMENT_MISMATCH", this.name);
    if (session.status !== "paid") return sessionToPayment(session, providerData.orderId, providerData.amount);
    if (typeof session.paymentId !== "string" || !session.paymentId) throw new GatewayError("EK Payment paid session is missing paymentId", "INVALID_PROVIDER_RESPONSE", this.name);

    const payment = unwrapPayment(await this.request("GET", `/payments/${encodeURIComponent(session.paymentId)}`));
    if (payment.id !== session.paymentId || payment.sessionId !== sessionId || payment.amountPaisa !== providerData.amount
      || (payment.currency !== undefined && payment.currency !== "NPR") || !metadataMatches(payment.metadata, providerData.orderId)) {
      throw new GatewayError("EK Payment transaction does not match the expected session, order, or amount", "PAYMENT_MISMATCH", this.name);
    }
    return paymentToNormalized(payment, providerData.orderId, providerData.amount);
  }

  async verifyWebhook(rawBody: string | Uint8Array, headers: Record<string, string | undefined>, secret: string, options: EkPaymentWebhookVerifyOptions = {}): Promise<EkPaymentWebhookEvent> {
    if (!secret.startsWith("whsec_") || secret.length <= "whsec_".length) throw new GatewayError("EK Payment webhook secret must be a non-empty whsec_ secret", "VALIDATION_ERROR", this.name);
    const signatureHeader = findHeader(headers, "x-ekpay-signature");
    const eventIdHeader = findHeader(headers, "x-ekpay-event-id");
    const parts = parseSignatureHeader(signatureHeader ?? "");
    if (!parts.timestamp || !/^\d{1,12}$/.test(parts.timestamp) || !parts.signature || !eventIdHeader?.trim()) {
      throw new GatewayError("EK Payment webhook headers are invalid", "INVALID_SIGNATURE", this.name);
    }
    const timestamp = Number(parts.timestamp);
    const now = options.now ?? Date.now() / 1000;
    const tolerance = options.toleranceSeconds ?? 300;
    if (!Number.isFinite(now) || !Number.isFinite(tolerance) || tolerance < 0 || Math.abs(now - timestamp) > tolerance) {
      throw new GatewayError("EK Payment webhook timestamp is outside the allowed tolerance", "INVALID_SIGNATURE", this.name);
    }
    const body = typeof rawBody === "string" ? new TextEncoder().encode(rawBody) : rawBody;
    if (!/^[\da-f]{64}$/i.test(parts.signature)) throw new GatewayError("EK Payment webhook signature is invalid", "INVALID_SIGNATURE", this.name);
    const expected = createHmac("sha256", secret).update(parts.timestamp).update(".").update(body).digest();
    const received = Buffer.from(parts.signature, "hex");
    if (received.length !== expected.length || !timingSafeEqual(received, expected)) throw new GatewayError("EK Payment webhook signature is invalid", "INVALID_SIGNATURE", this.name);
    let event: unknown;
    try { event = JSON.parse(new TextDecoder().decode(body)); }
    catch (cause) { throw new GatewayError("EK Payment webhook body is invalid JSON", "INVALID_PROVIDER_RESPONSE", this.name, { cause }); }
    if (!isRecord(event) || event.id !== eventIdHeader || event.object !== "event" || typeof event.type !== "string"
      || !isRecord(event.data) || !isRecord(event.data.object)) {
      throw new GatewayError("EK Payment webhook event is malformed or does not match its event ID header", "INVALID_PROVIDER_RESPONSE", this.name);
    }
    return event as unknown as EkPaymentWebhookEvent;
  }

  private async request(method: "GET" | "POST", path: string, body?: Record<string, unknown>, idempotencyKey?: string): Promise<unknown> {
    const headers: Record<string, string> = { Accept: "application/json", "X-API-Key": this.options.apiKey };
    if (body) headers["Content-Type"] = "application/json";
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
    let response: Response;
    try {
      response = await this.fetcher(`${this.baseUrl}${path}`, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}), redirect: "error", signal: AbortSignal.timeout(this.timeoutMs) });
    } catch (cause) { throw new GatewayError("EK Payment API request failed", "NETWORK_ERROR", this.name, { cause }); }
    let result: unknown;
    try { result = await response.json(); }
    catch (cause) { throw new GatewayError("EK Payment returned invalid JSON", "INVALID_PROVIDER_RESPONSE", this.name, { cause }); }
    if (!response.ok) {
      const code = isRecord(result) && typeof result.code === "string" ? result.code
        : isRecord(result) && isRecord(result.error) && typeof result.error.code === "string" ? result.error.code : `HTTP ${response.status}`;
      throw new GatewayError(`EK Payment API request failed (${code})`, "PROVIDER_API_ERROR", this.name);
    }
    return result;
  }
}

function validateCreateOptions(options: EkPaymentCreateOptions): void {
  if (!options || typeof options.idempotencyKey !== "string" || !options.idempotencyKey.trim() || options.idempotencyKey.length > 255) {
    throw new GatewayError("EK Payment idempotencyKey is required and must be 1-255 characters", "VALIDATION_ERROR", "ekpayment");
  }
  if (options.expiresInSec !== undefined && (!Number.isInteger(options.expiresInSec) || options.expiresInSec < 300 || options.expiresInSec > 86400)) {
    throw new GatewayError("EK Payment expiresInSec must be between 300 and 86400 seconds", "VALIDATION_ERROR", "ekpayment");
  }
  if (options.allowedProviders && (options.allowedProviders.length === 0 || options.allowedProviders.some((provider) => !["esewa", "khalti", "connectips", "fonepay", "nepalpay", "mock"].includes(provider)))) {
    throw new GatewayError("EK Payment allowedProviders contains an unsupported provider", "VALIDATION_ERROR", "ekpayment");
  }
}

function unwrapSession(value: unknown): SessionResponse {
  const candidate = unwrapData(value);
  if (!isRecord(candidate) || typeof candidate.id !== "string" || typeof candidate.status !== "string"
    || !Number.isSafeInteger(candidate.amountPaisa) || typeof candidate.currency !== "string") {
    throw new GatewayError("EK Payment returned a malformed checkout session", "INVALID_PROVIDER_RESPONSE", "ekpayment");
  }
  return candidate as SessionResponse;
}

function unwrapPayment(value: unknown): PaymentResponse {
  const candidate = unwrapData(value);
  if (!isRecord(candidate) || typeof candidate.id !== "string" || typeof candidate.status !== "string"
    || typeof candidate.sessionId !== "string" || !Number.isSafeInteger(candidate.amountPaisa)) {
    throw new GatewayError("EK Payment returned a malformed payment", "INVALID_PROVIDER_RESPONSE", "ekpayment");
  }
  return candidate as PaymentResponse;
}

function unwrapData(value: unknown): unknown { return isRecord(value) && "data" in value ? value.data : value; }

function assertSessionMatches(session: SessionResponse, orderId: string, amount: number): void {
  if (session.amountPaisa !== amount || session.currency !== "NPR" || !metadataMatches(session.metadata, orderId)) {
    throw new GatewayError("EK Payment checkout session does not match the expected order, amount, or currency", "PAYMENT_MISMATCH", "ekpayment");
  }
}

function metadataMatches(metadata: Record<string, unknown> | null | undefined, orderId: string): boolean {
  return metadata?.orderId === orderId;
}

function sessionToPayment(session: SessionResponse, orderId: string, amount: number): Payment {
  return {
    provider: "ekpayment", merchantReference: orderId, providerReference: session.id, amount, currency: "NPR",
    status: normalizeSessionStatus(session.status),
    ...(typeof session.checkoutUrl === "string" ? { checkout: { type: "redirect" as const, url: session.checkoutUrl } } : {}),
    providerData: { sessionId: session.id, orderId, amount, ...(typeof session.paymentId === "string" ? { paymentId: session.paymentId } : {}) },
    raw: session,
  };
}

function paymentToNormalized(payment: PaymentResponse, orderId: string, amount: number): Payment {
  return {
    provider: "ekpayment", merchantReference: orderId, providerReference: payment.sessionId, amount, currency: "NPR",
    status: normalizePaymentStatus(payment.status),
    providerData: {
      sessionId: payment.sessionId, paymentId: payment.id, orderId, amount,
      ...(typeof payment.provider === "string" ? { provider: payment.provider } : {}),
      ...(typeof payment.providerRef === "string" ? { providerReference: payment.providerRef } : {}),
    }, raw: payment,
  };
}

function normalizeSessionStatus(status: string): Payment["status"] {
  switch (status) {
    case "open": case "processing": return "pending";
    case "paid": return "completed";
    case "expired": return "expired";
    case "cancelled": return "cancelled";
    default: throw new GatewayError(`EK Payment returned unknown checkout session status: ${status}`, "INVALID_PROVIDER_RESPONSE", "ekpayment");
  }
}

function normalizePaymentStatus(status: string): Payment["status"] {
  switch (status) {
    case "pending": return "pending";
    case "succeeded": return "completed";
    case "failed": return "failed";
    case "refunded": return "refunded";
    case "partially_refunded": return "partially_refunded";
    default: throw new GatewayError(`EK Payment returned unknown payment status: ${status}`, "INVALID_PROVIDER_RESPONSE", "ekpayment");
  }
}

function parseSignatureHeader(header: string): { timestamp: string; signature: string } {
  const parts = new Map<string, string>();
  for (const part of header.split(",")) {
    const separator = part.indexOf("=");
    if (separator >= 0) parts.set(part.slice(0, separator).trim(), part.slice(separator + 1).trim());
  }
  return { timestamp: parts.get("t") ?? "", signature: parts.get("v1") ?? "" };
}

function findHeader(headers: Record<string, string | undefined>, name: string): string | undefined {
  const key = Object.keys(headers).find((header) => header.toLowerCase() === name);
  return key ? headers[key] : undefined;
}

function createOrderDescription(input: CreatePaymentInput, provider: string): string {
  return `${provider} payment ${input.orderId}`.slice(0, 200);
}

function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }
