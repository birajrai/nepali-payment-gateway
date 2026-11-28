import { createPrivateKey, createPublicKey, createSign, createVerify, type KeyObject } from "node:crypto";
import { GatewayError, type CreatePaymentInput, type Payment, type PaymentProvider, type ProviderOptions } from "../index";
import { normalizeHttpsBaseUrl } from "../utils/url";

export interface NepalPayQrOptions extends ProviderOptions {
  merchantId: string; acquirerId: string; merchantName: string; merchantCategoryCode: string; username: string; password: string;
  privateKey: string | Buffer; privateKeyPassphrase?: string; callbackPublicKey: string | Buffer; merchantCity: string; storeLabel: string;
  baseUrl: string; reportBaseUrl?: string; oauthClientId?: string; oauthClientSecret?: string; oauthUsername?: string; oauthPassword?: string; countryCode?: string; postalCode?: string; userId?: string;
}
export interface NepalPayQrCreateOptions { billNumber?: string; mobileNumber?: string; referenceLabel?: string; terminalLabel?: string; purposeOfTransaction?: string; additionalConsumerDataRequest?: string; qrImage?: boolean; }
export interface NepalPayQrCallback { merchantBillNo: string; merchantId: string; merchantName: string; paymentRef: string; channel: string; payerMobile: string; sessionNo: string; status: "SUCCESS" | "PENDING" | "FAILED"; txnDate: string; txnAmount: number | string; chargeAmt: number | string; validationTraceId: string; statusDesc: string; signature: string; }
interface QrResponse { responseCode?: string; responseStatus?: string; responseMessage?: string; data?: { validationTraceId?: string; qrString?: string; qrImage?: string }; }
interface ReportRecord { tranType?: string; instructionId?: string; merchantBillNo?: string; merchantId?: string; merchantName?: string; acquirerId?: string; amount?: number | string; debitStatus?: string; creditStatus?: string; nQrTxnId?: string; }
interface OAuthResponse { access_token?: string; refresh_token?: string; expires_in?: number; }
const decimal = (paisa: number): string => `${Math.floor(paisa / 100)}.${String(paisa % 100).padStart(2, "0")}`;

export class NepalPayQrProvider implements PaymentProvider<NepalPayQrCreateOptions> {
  readonly name = "nepalpay-qr";
  readonly capabilities = ["createPayment", "verifyPayment", "getPayment", "callbacks"] as const;
  private readonly baseUrl: string; private readonly reportBaseUrl: string; private readonly fetcher: typeof fetch; private readonly timeoutMs: number; private readonly key: ReturnType<typeof createPrivateKey>; private readonly callbackKey: KeyObject;
  private refreshToken?: string; private accessToken?: string; private accessTokenExpiresAt = 0; private tokenRequest?: Promise<string>;
  constructor(private readonly options: NepalPayQrOptions) {
    for (const field of ["merchantId", "acquirerId", "merchantName", "merchantCategoryCode", "username", "password", "privateKey", "callbackPublicKey", "merchantCity", "storeLabel"] as const) if (!options[field]) throw new TypeError(`NEPALPAY QR requires ${field}`);
    this.baseUrl = normalizeHttpsBaseUrl(options.baseUrl, this.name);
    this.reportBaseUrl = normalizeHttpsBaseUrl(options.reportBaseUrl ?? options.baseUrl, this.name);
    this.fetcher = (options.fetch ?? globalThis.fetch).bind(globalThis); this.timeoutMs = options.timeoutMs ?? 15_000;
    try { this.key = createPrivateKey({ key: options.privateKey, passphrase: options.privateKeyPassphrase }); } catch (cause) { throw new GatewayError("Invalid NEPALPAY QR private key", "INVALID_PRIVATE_KEY", this.name, { cause }); }
    try { this.callbackKey = options.callbackPublicKey instanceof Object && "type" in options.callbackPublicKey && options.callbackPublicKey.type === "public" ? options.callbackPublicKey as unknown as KeyObject : createPublicKey(options.callbackPublicKey); } catch (cause) { throw new GatewayError("Invalid NEPALPAY QR callback public key", "INVALID_PUBLIC_KEY", this.name, { cause }); }
  }

  async createPayment(input: CreatePaymentInput, createOptions: NepalPayQrCreateOptions = {}): Promise<Payment> {
    if (input.amount > 999_999_999_999) throw new GatewayError("NEPALPAY QR amount exceeds the documented transactionAmount field", "INVALID_AMOUNT", this.name);
    if (!/^\d{4}$/.test(this.options.merchantCategoryCode)) throw new GatewayError("NEPALPAY QR merchantCategoryCode must contain exactly four digits", "INVALID_CONFIGURATION", this.name);
    const billNumber = createOptions.billNumber ?? input.orderId;
    if (!billNumber || billNumber.length > 25) throw new GatewayError("NEPALPAY QR billNumber must be 1 to 25 characters", "INVALID_REFERENCE", this.name);
    const transactionAmount = decimal(input.amount);
    const tokenSource = [this.options.acquirerId, this.options.merchantId, this.options.merchantCategoryCode, "524", transactionAmount, billNumber, this.options.userId ?? ""].join(", ");
    const body = {
      pointOfInitialization: 12, merchantName: this.options.merchantName, merchantCategoryCode: Number(this.options.merchantCategoryCode),
      transactionCurrency: 524, transactionAmount, merchantCountry: this.options.countryCode ?? "NP", merchantCity: this.options.merchantCity,
      merchantPostalCode: this.options.postalCode ?? "", billNumber, storeLabel: this.options.storeLabel, mobileNo: createOptions.mobileNumber ?? null,
      referenceLabel: createOptions.referenceLabel ?? "", terminalLabel: createOptions.terminalLabel ?? "", purposeOfTransaction: createOptions.purposeOfTransaction ?? "",
      additionalConsumerDataRequest: createOptions.additionalConsumerDataRequest ?? null, qrImage: createOptions.qrImage ?? false, acquirerId: this.options.acquirerId, merchantId: this.options.merchantId,
      token: this.sign(tokenSource),
    };
    const data = await this.request<QrResponse>("/qr/generateQR", body);
    if (data.responseCode !== "000" || data.responseStatus !== "SUCCESS" || !data.data?.validationTraceId || (!data.data.qrString && !data.data.qrImage)) throw new GatewayError("NEPALPAY QR generation returned an unsuccessful or incomplete response", "PROVIDER_API_ERROR", this.name);
    const checkout = data.data.qrString ? { type: "qr" as const, format: "text" as const, data: data.data.qrString } : { type: "qr" as const, format: "image/png" as const, data: data.data.qrImage! };
    return { provider: this.name, merchantReference: input.orderId, providerReference: data.data.validationTraceId, amount: input.amount, currency: "NPR", status: "pending", checkout, providerData: { expectedAmount: input.amount, validationTraceId: data.data.validationTraceId, billNumber }, raw: data };
  }

  async verifyPayment(reference: string, providerData?: Record<string, string | number | boolean | null>): Promise<Payment> {
    if (!providerData || typeof providerData.expectedAmount !== "number" || typeof providerData.validationTraceId !== "string") throw new GatewayError("NEPALPAY QR verification requires persisted expectedAmount and validationTraceId", "MISSING_PROVIDER_DATA", this.name);
    const expectedAmount = providerData.expectedAmount;
    if (!Number.isSafeInteger(expectedAmount) || expectedAmount <= 0) throw new GatewayError("Persisted expectedAmount must be positive integer paisa", "MISSING_PROVIDER_DATA", this.name);
    const accessToken = await this.getReportAccessToken();
    const data = await this.request<{ responseCode?: string; responseBody?: ReportRecord[] }>("/nQR/v1/merchanttxnreport", { validationTraceId: providerData.validationTraceId, merchantId: this.options.merchantId, acquirerId: this.options.acquirerId }, accessToken, this.reportBaseUrl);
    if (data.responseCode !== "200" || !Array.isArray(data.responseBody)) throw new GatewayError("NEPALPAY QR transaction report response is invalid", "INVALID_PROVIDER_RESPONSE", this.name);
    const final = data.responseBody.filter(record => record.tranType === "PMT" && ["000", "DEFER", "999"].includes(record.creditStatus ?? "") && record.debitStatus === "000");
    if (final.length > 1) throw new GatewayError("NEPALPAY QR returned multiple final payment attempts for this QR; reconcile manually", "AMBIGUOUS_PAYMENT", this.name);
    const match = final[0];
    if (!match) return { provider: this.name, merchantReference: reference, amount: expectedAmount, currency: "NPR", status: "pending", providerData, raw: data };
    const expectedBill = typeof providerData.billNumber === "string" ? providerData.billNumber : reference;
    if (match.merchantBillNo !== expectedBill || (match.merchantId && match.merchantId !== this.options.merchantId) || (match.merchantName && match.merchantName !== this.options.merchantName) || (match.acquirerId && match.acquirerId !== this.options.acquirerId) || !Number.isFinite(Number(match.amount)) || Math.round(Number(match.amount) * 100) !== expectedAmount) throw new GatewayError("NEPALPAY QR report does not match persisted merchant, bill, or amount", "PAYMENT_MISMATCH", this.name);
    return { provider: this.name, merchantReference: reference, providerReference: match.nQrTxnId ?? providerData.validationTraceId, amount: expectedAmount, currency: "NPR", status: "completed", providerData, raw: match };
  }
  getPayment(reference: string, providerData?: Record<string, string | number | boolean | null>): Promise<Payment> { return this.verifyPayment(reference, providerData); }

  verifyCallback(callback: NepalPayQrCallback, context: { expectedAmount: number; validationTraceId: string; billNumber: string }): Payment {
    if (!callback.payerMobile || callback.merchantId !== this.options.merchantId) throw new GatewayError("NEPALPAY QR callback merchant or payer data is invalid", "PAYMENT_MISMATCH", this.name);
    if (!Number.isSafeInteger(context.expectedAmount) || context.expectedAmount <= 0 || !context.validationTraceId || !context.billNumber) throw new GatewayError("NEPALPAY QR callback verification requires persisted amount, trace ID, and bill number", "MISSING_PROVIDER_DATA", this.name);
    const verify = createVerify("RSA-SHA256"); verify.update([callback.merchantBillNo, callback.merchantId, callback.merchantName, callback.paymentRef, callback.channel, callback.payerMobile, callback.sessionNo].join(",")); verify.end();
    if (!verify.verify(this.callbackKey, callback.signature, "base64")) throw new GatewayError("NEPALPAY QR callback signature is invalid", "INVALID_SIGNATURE", this.name);
    if (callback.merchantName !== this.options.merchantName || callback.merchantBillNo !== context.billNumber) throw new GatewayError("NEPALPAY QR callback merchant or bill number does not match", "PAYMENT_MISMATCH", this.name);
    if (callback.validationTraceId !== context.validationTraceId || !Number.isFinite(Number(callback.txnAmount)) || Math.round(Number(callback.txnAmount) * 100) !== context.expectedAmount) throw new GatewayError("NEPALPAY QR callback does not match the persisted QR or amount", "PAYMENT_MISMATCH", this.name);
    if (callback.status !== "SUCCESS") throw new GatewayError(`NEPALPAY QR callback is ${callback.status.toLowerCase()}`, callback.status === "PENDING" ? "PAYMENT_PENDING" : "PAYMENT_FAILED", this.name);
    return { provider: this.name, merchantReference: callback.merchantBillNo, providerReference: callback.paymentRef, amount: context.expectedAmount, currency: "NPR", status: "completed", providerData: { expectedAmount: context.expectedAmount, validationTraceId: context.validationTraceId, billNumber: callback.merchantBillNo }, raw: callback };
  }

  signCallbackResponse(input: { txnDate: string; status: "SUCCESS" | "PENDING" | "FAILED"; message: string; merchantBillNo: string; paymentRef: string }): { txnDate: string; status: string; message: string; merchantBillNo: string; paymentRef: string; signature: string } {
    return { ...input, signature: this.sign([input.txnDate, input.status, input.message, input.merchantBillNo, input.paymentRef].join(",")) };
  }

  private async getReportAccessToken(): Promise<string> {
    const { oauthClientId, oauthClientSecret, oauthUsername, oauthPassword } = this.options;
    if (!oauthClientId || !oauthClientSecret || !oauthUsername || !oauthPassword) throw new GatewayError("NEPALPAY QR reporting requires NPI OAuth client and user credentials from the acquirer", "MISSING_CREDENTIALS", this.name);
    if (this.accessToken && Date.now() < this.accessTokenExpiresAt - 5_000) return this.accessToken;
    if (!this.tokenRequest) this.tokenRequest = this.refreshReportToken(oauthClientId, oauthClientSecret, oauthUsername, oauthPassword).finally(() => { this.tokenRequest = undefined; });
    return this.tokenRequest;
  }

  private async refreshReportToken(clientId: string, clientSecret: string, username: string, password: string): Promise<string> {
    if (!this.refreshToken) {
      const initial = await this.requestOAuthToken(clientId, clientSecret, new URLSearchParams({ username, password, grant_type: "password" }));
      if (!initial.refresh_token) throw new GatewayError("NPI OAuth response omitted refresh_token", "INVALID_PROVIDER_RESPONSE", this.name);
      this.refreshToken = initial.refresh_token;
    }
    let refreshed: OAuthResponse;
    try { refreshed = await this.requestOAuthToken(clientId, clientSecret, new URLSearchParams({ grant_type: "refresh_token", refresh_token: this.refreshToken })); }
    catch (error) {
      this.refreshToken = undefined;
      const initial = await this.requestOAuthToken(clientId, clientSecret, new URLSearchParams({ username, password, grant_type: "password" }));
      if (!initial.refresh_token) throw new GatewayError("NPI OAuth response omitted refresh_token", "INVALID_PROVIDER_RESPONSE", this.name);
      this.refreshToken = initial.refresh_token;
      refreshed = await this.requestOAuthToken(clientId, clientSecret, new URLSearchParams({ grant_type: "refresh_token", refresh_token: this.refreshToken }));
    }
    if (!refreshed.access_token || !Number.isFinite(refreshed.expires_in) || refreshed.expires_in! <= 0) throw new GatewayError("NPI OAuth response omitted a valid access token", "INVALID_PROVIDER_RESPONSE", this.name);
    this.accessToken = refreshed.access_token;
    if (refreshed.refresh_token) this.refreshToken = refreshed.refresh_token;
    this.accessTokenExpiresAt = Date.now() + refreshed.expires_in! * 1000;
    return this.accessToken;
  }

  private async requestOAuthToken(clientId: string, clientSecret: string, form: URLSearchParams): Promise<OAuthResponse> {
    let response: Response;
    try { response = await this.fetcher(`${this.reportBaseUrl}/oauth/token`, { method: "POST", headers: { Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`, "Content-Type": "application/x-www-form-urlencoded" }, body: form, redirect: "error", signal: AbortSignal.timeout(this.timeoutMs) }); }
    catch (cause) { throw new GatewayError("NPI OAuth token request failed", "NETWORK_ERROR", this.name, { cause }); }
    let data: OAuthResponse; try { data = await response.json() as OAuthResponse; } catch (cause) { throw new GatewayError("NPI OAuth returned invalid JSON", "INVALID_PROVIDER_RESPONSE", this.name, { cause }); }
    if (!response.ok) throw new GatewayError(`NPI OAuth token request failed (${response.status})`, "PROVIDER_API_ERROR", this.name);
    return data;
  }

  private sign(message: string): string { const signer = createSign("RSA-SHA256"); signer.update(message); signer.end(); return signer.sign(this.key, "base64"); }
  private async request<T>(path: string, body: unknown, bearerToken?: string, baseUrl = this.baseUrl): Promise<T> {
    let response: Response;
    try { response = await this.fetcher(`${baseUrl}${path}`, { method: "POST", headers: { Authorization: bearerToken ? `Bearer ${bearerToken}` : `Basic ${Buffer.from(`${this.options.username}:${this.options.password}`).toString("base64")}`, "Content-Type": "application/json" }, body: JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(this.timeoutMs) }); }
    catch (cause) { throw new GatewayError("NEPALPAY QR request failed", "NETWORK_ERROR", this.name, { cause }); }
    let data: T; try { data = await response.json() as T; } catch (cause) { throw new GatewayError("NEPALPAY QR returned invalid JSON", "INVALID_PROVIDER_RESPONSE", this.name, { cause }); }
    if (!response.ok) throw new GatewayError(`NEPALPAY QR request failed (${response.status})`, "PROVIDER_API_ERROR", this.name);
    return data;
  }
}
