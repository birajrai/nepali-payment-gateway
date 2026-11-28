import { describe, expect, test } from "bun:test";
import { KhaltiProvider } from "../src/providers/khalti";
const requests: Array<{ url: string; init: RequestInit }> = [];
let lookup: Record<string, unknown> = {};
const mockFetch: typeof fetch = async (input, init) => { const url=String(input); requests.push({url, init: init!}); return new Response(JSON.stringify(url.endsWith("initiate/") ? {pidx:"px-1",payment_url:"https://pay.test"} : lookup), {status:200, headers:{"content-type":"application/json"}}); };
describe("Khalti adapter", () => {
 test("rejects insecure custom API endpoints", () => { expect(() => new KhaltiProvider({ secretKey:"s", baseUrl:"http://khalti.test/api/v2" })).toThrow("HTTPS"); });
 test("rejects an insecure checkout redirect returned by the API", async () => { const insecureFetch: typeof fetch = async () => new Response(JSON.stringify({pidx:"px-1",payment_url:"http://evil.test/pay"}),{status:200}); const p=new KhaltiProvider({secretKey:"s",fetch:insecureFetch}); await expect(p.createPayment({amount:1000,orderId:"o",returnUrl:"https://shop.test/r",websiteUrl:"https://shop.test"})).rejects.toThrow("insecure checkout URL"); });
 test("initiates redirect checkout with documented body and auth", async () => { requests.length=0; const p=new KhaltiProvider({secretKey:"secret",fetch:mockFetch}); const payment=await p.createPayment({amount:1000,orderId:"order-1",returnUrl:"https://shop.test/return",websiteUrl:"https://shop.test"}); expect(payment.providerReference).toBe("px-1"); expect(payment.checkout).toEqual({type:"redirect",url:"https://pay.test"}); expect(requests[0]!.init.redirect).toBe("error"); expect(requests[0]!.init.headers).toMatchObject({Authorization:"Key secret"}); expect(JSON.parse(String(requests[0]!.init.body))).toMatchObject({amount:1000,purchase_order_id:"order-1"}); });
 test("requires provider minimum and website URL", async () => { const p=new KhaltiProvider({secretKey:"s",fetch:mockFetch}); await expect(p.createPayment({amount:999,orderId:"o",returnUrl:"https://shop.test"})).rejects.toThrow("at least 1000"); await expect(p.createPayment({amount:1000,orderId:"o",returnUrl:"https://shop.test"})).rejects.toThrow("websiteUrl"); });
 test("looks up payment and normalizes completed status", async () => { lookup={pidx:"px-1",total_amount:1000,status:"Completed",transaction_id:"tx-1",refunded:false}; const p=new KhaltiProvider({secretKey:"s",fetch:mockFetch}); const result=await p.verifyPayment("px-1"); expect(result.status).toBe("completed"); expect(result.providerReference).toBe("tx-1"); });
});
 test("submits documented partial refund using transaction ID", async () => { requests.length=0; lookup={detail:"Transaction refund successful."}; const p=new KhaltiProvider({secretKey:"s",fetch:mockFetch}); const result=await p.refund("tx-1",{amount:500,mobile:"9800000000"}); expect(result.status).toBe("refunded"); expect(requests[0]!.url).toContain("merchant-transaction/tx-1/refund/"); expect(JSON.parse(String(requests[0]!.init.body))).toEqual({amount:500,mobile:"9800000000"}); });
 test("lists banks and can initiate a bank-specific checkout", async () => { requests.length=0; const original=mockFetch; const bankFetch:typeof fetch=async(input,init)=>{const u=String(input);requests.push({url:u,init:init!});if(u.includes("/api/v5/bank/"))return new Response(JSON.stringify({records:[{idx:"bank-1",name:"Example Bank",short_name:"EX"}]}),{status:200});return new Response(JSON.stringify({pidx:"px-bank",payment_url:"https://pay.test/bank"}),{status:200});}; const p=new KhaltiProvider({secretKey:"s",fetch:bankFetch}); expect(await p.getBanks("mobilecheckout")).toHaveLength(1); expect(requests[0]!.url).toContain("payment_type=mobilecheckout"); await p.createBankPayment({amount:1000,orderId:"o",returnUrl:"https://shop.test/r",websiteUrl:"https://shop.test"},{bank:"bank-1",mode:"MOBILE_BANKING"}); expect(JSON.parse(String(requests[1]!.init.body))).toMatchObject({bank:"bank-1",modes:["MOBILE_BANKING"]}); });

 test("lists merchant transactions and follows only same-endpoint pagination links", async () => {
  requests.length = 0;
  const page = { total_pages: 2, total_records: 1, next: "https://dev.khalti.com/api/v2/merchant-transaction/?page=2", previous: null, record_range: [1, 1], current_page: 1, records: [{ idx: "tx-1", type: { idx: "type-1", name: "Wallet payment" }, state: { idx: "state-1", name: "Completed" }, amount: 1000, fee_amount: 30, refunded: false, created_on: "2026-11-28T12:00:00+05:45" }] };
  const pageFetch: typeof fetch = async (input, init) => { requests.push({ url: String(input), init: init! }); return new Response(JSON.stringify(page), { status: 200 }); };
  const p = new KhaltiProvider({ secretKey: "s", fetch: pageFetch });
  expect((await p.listTransactions()).records[0]!.idx).toBe("tx-1");
  expect(requests[0]!.url).toBe("https://dev.khalti.com/api/v2/merchant-transaction/");
  expect(requests[0]!.init.method).toBe("GET");
  expect(requests[0]!.init.headers).toMatchObject({ Authorization: "Key s" });
  await p.listTransactions(page.next);
  expect(requests[1]!.url).toBe(page.next);
  await expect(p.listTransactions("https://evil.test/api/v2/merchant-transaction/?page=2")).rejects.toThrow("pagination URL");
  expect(requests).toHaveLength(2);
 });
