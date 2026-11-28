import { createHmac, timingSafeEqual } from "node:crypto";
import { GatewayError, type CreatePaymentInput, type Payment, type PaymentProvider, type ProviderOptions } from "../index";
import { assertHttpsUrl, normalizeHttpsBaseUrl } from "../utils/url";

export interface GatewayRootOptions extends ProviderOptions {
  apiKey: string;
  baseUrl?: string;
}

export interface GatewayRootCreateOptions {
  /** Required stable key, reused when retrying the same payment attempt. */
  idempotencyKey: string;
  /** Customer identifier in the merchant application. */
  customerRef: string;
  customerUsername?: string;
}

export interface GatewayRootWebhookHeaders {
  timestamp: string;
  signature: string;
  eventId: string;
}

export interface GatewayRootWebhookVerifyOptions {
  toleranceSeconds?: number;
  now?: number;
}

export interface GatewayRootWebhookEvent {
  event_id: string;
  type: string;
  occurred_at?: string;
  payment_id?: string;
  external_order_id?: string;
  amount_minor?: number;
  currency?: string;
  status?: string;
  [key: string]: unknown;
}

interface GatewayRootPaymentResponse {
  id: string;
  status: string;
  amount_minor: number;
  currency: string;
  external_order_id: string;
  customer_ref: string;
  provider?: string;
  method?: string;
  checkout_url?: string | null;
  qr_payload?: string | null;
  reference?: string | null;
  expires_at?: string | null;
  review_reason?: string | null;
  [key: string]: unknown;
}

export class GatewayRootProvider implements PaymentProvider<GatewayRootCreateOptions> {
  readonly name = "gatewayroot";
  readonly capabilities = ["createPayment", "verifyPayment", "getPayment", "callbacks"] as const;
  private readonly baseUrl: string;
  private readonly fetcher: typeof fetch;
  private readonly timeoutMs: number;

  constructor(private readonly options: GatewayRootOptions) {
    if (!options.apiKey?.trim()) throw new TypeError("GatewayRoot apiKey is required");
    this.baseUrl = normalizeHttpsBaseUrl(options.baseUrl ?? "https://gatewayroot.com", this.name);
    this.fetcher = (options.fetch ?? globalThis.fetch).bind(globalThis);
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  async createPayment(input: CreatePaymentInput, createOptions: GatewayRootCreateOptions): Promise<Payment> {
    validateCreateOptions(createOptions);
    assertHttpsUrl(input.returnUrl, this.name, "return URL");
    const body = {
      external_order_id: input.orderId,
      customer_ref: createOptions.customerRef,
      ...(createOptions.customerUsername ? { customer_username: createOptions.customerUsername } : {}),
      amount_minor: input.amount,
      currency: input.currency ?? "NPR",
      return_url: input.returnUrl,
    };
    const data = unwrapPayment(await this.request("POST", "/api/v1/payments", body, createOptions.idempotencyKey));
    assertMatches(data, input.orderId, createOptions.customerRef, input.amount);
    if (typeof data.checkout_url !== "string") throw new GatewayError("GatewayRoot response is missing checkout_url", "INVALID_PROVIDER_RESPONSE", this.name);
    assertHttpsUrl(data.checkout_url, this.name, "checkout URL");
    return toPayment(data);
  }

  verifyPayment(paymentId: string, providerData?: Payment["providerData"]): Promise<Payment> {
    return this.getPayment(paymentId, providerData);
  }

  async getPayment(paymentId: string, providerData?: Payment["providerData"]): Promise<Payment> {
    if (!paymentId.trim()) throw new GatewayError("GatewayRoot payment ID is required", "VALIDATION_ERROR", this.name);
    if (!providerData || providerData.paymentId !== paymentId || typeof providerData.orderId !== "string"
      || typeof providerData.customerRef !== "string" || typeof providerData.amount !== "number") {
      throw new GatewayError("GatewayRoot verification requires persisted paymentId, orderId, customerRef, and amount from Payment.providerData", "MISSING_PROVIDER_DATA", this.name);
    }
    const data = unwrapPayment(await this.request("GET", `/api/v1/payments/${encodeURIComponent(paymentId)}`));
    assertMatches(data, providerData.orderId, providerData.customerRef, providerData.amount);
    return toPayment(data);
  }

  async verifyWebhook(
    rawBody: string | Uint8Array,
    headers: GatewayRootWebhookHeaders,
    secret: string,
    options: GatewayRootWebhookVerifyOptions = {},
  ): Promise<GatewayRootWebhookEvent> {
    if (!secret.startsWith("whsec_") || secret.length <= 6) throw new GatewayError("GatewayRoot webhook secret must be a non-empty whsec_ secret", "VALIDATION_ERROR", this.name);
    if (!/^\d{1,12}$/.test(headers.timestamp) || !headers.eventId.trim()) throw new GatewayError("GatewayRoot webhook headers are invalid", "INVALID_SIGNATURE", this.name);
    const timestamp = Number(headers.timestamp);
    const now = options.now ?? Date.now() / 1000;
    const tolerance = options.toleranceSeconds ?? 300;
    if (!Number.isFinite(now) || !Number.isFinite(tolerance) || tolerance < 0 || Math.abs(now - timestamp) > tolerance) {
      throw new GatewayError("GatewayRoot webhook timestamp is outside the allowed tolerance", "INVALID_SIGNATURE", this.name);
    }
    const body = typeof rawBody === "string" ? new TextEncoder().encode(rawBody) : rawBody;
    if (!headers.signature.startsWith("v1=")) throw new GatewayError("GatewayRoot webhook signature is invalid", "INVALID_SIGNATURE", this.name);
    const suppliedHex = headers.signature.slice(3);
    if (!/^[\da-f]{64}$/i.test(suppliedHex)) throw new GatewayError("GatewayRoot webhook signature is invalid", "INVALID_SIGNATURE", this.name);
    const expected = createHmac("sha256", secret).update(headers.timestamp).update(".").update(body).digest();
    const supplied = Buffer.from(suppliedHex, "hex");
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw new GatewayError("GatewayRoot webhook signature is invalid", "INVALID_SIGNATURE", this.name);
    let event: unknown;
    try { event = JSON.parse(new TextDecoder().decode(body)); }
    catch (cause) { throw new GatewayError("GatewayRoot webhook body is invalid JSON", "INVALID_PROVIDER_RESPONSE", this.name, { cause }); }
    if (!isRecord(event) || typeof event.event_id !== "string" || event.event_id !== headers.eventId || typeof event.type !== "string") {
      throw new GatewayError("GatewayRoot webhook event is malformed or does not match its event ID header", "INVALID_PROVIDER_RESPONSE", this.name);
    }
    return event as GatewayRootWebhookEvent;
  }

  private async request(method: "GET" | "POST", path: string, body?: Record<string, unknown>, idempotencyKey?: string): Promise<unknown> {
    const headers: Record<string, string> = { Accept: "application/json", Authorization: `Bearer ${this.options.apiKey}` };
    if (body) headers["Content-Type"] = "application/json";
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
    let response: Response;
    try {
      response = await this.fetcher(`${this.baseUrl}${path}`, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}), redirect: "error", signal: AbortSignal.timeout(this.timeoutMs) });
    } catch (cause) { throw new GatewayError("GatewayRoot API request failed", "NETWORK_ERROR", this.name, { cause }); }
    let data: unknown;
    try { data = await response.json(); }
    catch (cause) { throw new GatewayError("GatewayRoot returned invalid JSON", "INVALID_PROVIDER_RESPONSE", this.name, { cause }); }
    if (!response.ok) {
      const code = isRecord(data) && isRecord(data.error) && typeof data.error.code === "string" ? data.error.code : `HTTP ${response.status}`;
      throw new GatewayError(`GatewayRoot API request failed (${code})`, "PROVIDER_API_ERROR", this.name);
    }
    return data;
  }
}

function validateCreateOptions(options: GatewayRootCreateOptions): void {
  if (!options || typeof options.idempotencyKey !== "string" || !options.idempotencyKey.trim() || options.idempotencyKey.length > 255) {
    throw new GatewayError("GatewayRoot idempotencyKey is required and must be 1-255 characters", "VALIDATION_ERROR", "gatewayroot");
  }
  if (typeof options.customerRef !== "string" || !options.customerRef.trim() || options.customerRef.length > 100) {
    throw new GatewayError("GatewayRoot customerRef is required and must be 1-100 characters", "VALIDATION_ERROR", "gatewayroot");
  }
  if (options.customerUsername !== undefined && (options.customerUsername.length < 1 || options.customerUsername.length > 100)) {
    throw new GatewayError("GatewayRoot customerUsername must be 1-100 characters", "VALIDATION_ERROR", "gatewayroot");
  }
}

function unwrapPayment(value: unknown): GatewayRootPaymentResponse {
  const candidate = isRecord(value) && isRecord(value.data) ? value.data : value;
  if (!isRecord(candidate) || typeof candidate.id !== "string" || !candidate.id || typeof candidate.status !== "string"
    || typeof candidate.amount_minor !== "number" || !Number.isSafeInteger(candidate.amount_minor)
    || typeof candidate.currency !== "string" || typeof candidate.external_order_id !== "string" || typeof candidate.customer_ref !== "string") {
    throw new GatewayError("GatewayRoot returned a malformed payment response", "INVALID_PROVIDER_RESPONSE", "gatewayroot");
  }
  return candidate as GatewayRootPaymentResponse;
}

function assertMatches(data: GatewayRootPaymentResponse, orderId: string, customerRef: string, amount: number): void {
  if (data.external_order_id !== orderId || data.customer_ref !== customerRef || data.amount_minor !== amount || data.currency !== "NPR") {
    throw new GatewayError("GatewayRoot payment does not match the expected order, customer, amount, or currency", "PAYMENT_MISMATCH", "gatewayroot");
  }
}

function toPayment(data: GatewayRootPaymentResponse): Payment {
  return {
    provider: "gatewayroot", merchantReference: data.external_order_id, providerReference: data.id,
    amount: data.amount_minor, currency: "NPR", status: normalizeStatus(data.status),
    ...(typeof data.checkout_url === "string" ? { checkout: { type: "redirect" as const, url: data.checkout_url } } : {}),
    providerData: {
      paymentId: data.id, orderId: data.external_order_id, customerRef: data.customer_ref, amount: data.amount_minor,
      ...(typeof data.provider === "string" ? { provider: data.provider } : {}),
      ...(typeof data.method === "string" ? { method: data.method } : {}),
      ...(typeof data.reference === "string" ? { reference: data.reference } : {}),
      ...(typeof data.qr_payload === "string" ? { qrPayload: data.qr_payload } : {}),
      ...(typeof data.expires_at === "string" ? { expiresAt: data.expires_at } : {}),
      ...(typeof data.review_reason === "string" ? { reviewReason: data.review_reason } : {}),
      providerStatus: data.status,
    }, raw: data,
  };
}

function normalizeStatus(status: string): Payment["status"] {
  switch (status) {
    case "created": case "pending": case "needs_review": return "pending";
    case "verified": return "completed";
    case "failed": return "failed";
    case "expired": return "expired";
    case "canceled": return "cancelled";
    case "refunded": return "refunded";
    case "reversed": return "reversed";
    default: throw new GatewayError(`GatewayRoot returned unknown payment status: ${status}`, "INVALID_PROVIDER_RESPONSE", "gatewayroot");
  }
}

function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }
