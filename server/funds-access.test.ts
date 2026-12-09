import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Pool } from "pg";
import { approvePayment, fundsAccessGuard } from "./funds-access";

const access = {locked:true,requiresPayment:true,paymentRecorded:false,totalOwed:"12398.48",paymentAccountId:25,paymentAccountName:"Brokerage Account"};
async function request(body: unknown, rows = [access], allowDeposit = false, failure = false) {
  let status=200, nextCalled=false;
  const pool = { query: async () => { if (failure) throw new Error("Unavailable"); return {rows}; } } as unknown as Pool;
  const res = { status(code: number) {status=code;return this;},json() {} };
  await fundsAccessGuard(pool,allowDeposit)({isAuthenticated:()=>true,user:{id:7},body} as any,res as any,()=>{nextCalled=true;});
  return {status,nextCalled};
}
describe("Funds access policy",()=>{
  it("rejects outgoing transactions despite any self-reported paid flag",async()=>{
    assert.deepEqual(await request({fromAccountId:26,paid:true}),{status:423,nextCalled:false});
  });
  it("accepts only a pending incoming request, not a transfer from inheritance",async()=>{
    assert.deepEqual(await request({fromAccountId:-1},[access],true),{status:200,nextCalled:true});
    assert.deepEqual(await request({fromAccountId:26},[access],true),{status:423,nextCalled:false});
  });
  it("allows access after verified payment AND clearance of actual debt",async()=>{
    assert.deepEqual(await request({},[{...access,locked:false,paymentRecorded:true,totalOwed:"0.00"}]),{status:200,nextCalled:true});
    assert.deepEqual(await request({},[{...access,paymentRecorded:true,totalOwed:"100.00"}]),{status:423,nextCalled:false});
    assert.deepEqual(await request({},[{...access,totalOwed:"0.00"}]),{status:423,nextCalled:false});
  });
  it("fails closed on missing data and database failures",async()=>{
    assert.deepEqual(await request({},[]),{status:503,nextCalled:false});
    assert.deepEqual(await request({},[access],false,true),{status:503,nextCalled:false});
  });
  it("does not impose the new policy on other clients",async()=>{
    assert.deepEqual(await request({},[{...access,locked:false,requiresPayment:false}]),{status:200,nextCalled:true});
  });
  it("credits a verified incoming payment and records it atomically, exactly once",async()=>{
    let state="pending", credits=0, receipts=0;
    const client = {release(){},async query(sql: string) {
      if(sql.startsWith("SELECT * FROM transactions")) return {rows:[{id:99,status:state,from_account_id:null,to_account_id:25,amount:"12398.48",transaction_type:"transfer"}]};
      if(sql.includes("SELECT a.user_id")) return {rows:[{user_id:7,debt_clearance_required:true,debt_payment_account_id:25}]};
      if(sql.startsWith("UPDATE accounts")) credits++;
      if(sql.startsWith("UPDATE users")) receipts++;
      if(sql.startsWith("UPDATE transactions")) state="completed";
      return {rows:[]};
    }};
    const pool = {connect:async()=>client} as unknown as Pool;
    await approvePayment(pool,99);
    await assert.rejects(()=>approvePayment(pool,99),/Only pending/);
    assert.equal(credits,1); assert.equal(receipts,1);
  });

  it("converts cross-currency pending transfers (EUR -> USD) using live FX rate and records paired debit/credit legs", async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("EUR=X")) {
        return new Response(JSON.stringify({ chart: { result: [{ meta: { regularMarketPrice: 0.8 } }] } }), { status: 200 });
      }
      if (url.includes("open.er-api.com")) {
        return new Response(JSON.stringify({ result: "success", rates: { USD: 1, EUR: 0.8 } }), { status: 200 });
      }
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;

    try {
      const txnState: any = {
        id: 205,
        status: "pending",
        cash_debit_deferred: true,
        from_account_id: 101,
        to_account_id: 102,
        amount: "100.00",
        description: "Client FX transfer",
        transaction_type: "transfer",
        entry_origin: "client",
      };
      const balances: Record<number, number> = { 101: 500, 102: 200 };
      const recordedPostings: Array<{ tid: number; aid: number }> = [];
      let insertedCreditTxn: any = null;

      const client = {
        release() {},
        async query(sql: string, params: any[] = []) {
          const q = sql.trim();
          if (q.startsWith("SELECT * FROM transactions WHERE id=$1")) {
            return { rows: [{ ...txnState }] };
          }
          if (q.includes("WITH latest_notice AS")) {
            return {
              rows: [
                {
                  requiresPayment: false,
                  paymentRecorded: false,
                  locked: false,
                  debtRestrictionConfirmed: false,
                  totalOwed: "0.00",
                  paymentAccountId: null,
                  paymentAccountName: null,
                  latestNoticeId: null,
                  latestNoticeConfirmed: null,
                },
              ],
            };
          }
          if (q.includes("FROM accounts a") && q.includes("JOIN users u ON u.id = a.user_id")) {
            return {
              rows: [
                { id: 101, currency: "EUR", ownerDisplayCurrency: "EUR" },
                { id: 102, currency: "USD", ownerDisplayCurrency: "USD" },
              ],
            };
          }
          if (q.startsWith("SELECT user_id FROM accounts")) {
            return { rows: [{ user_id: 42 }] };
          }
          if (q.startsWith("SELECT a.user_id,u.debt_clearance_required")) {
            return { rows: [{ user_id: 42, debt_clearance_required: false, debt_payment_account_id: null }] };
          }
          if (q.startsWith("SELECT COALESCE(debt_clearance_required")) {
            return { rows: [{ debt_clearance_required: false, debt_payment_account_id: null, debt_payment_confirmed_at: null }] };
          }
          if (q.startsWith("UPDATE accounts SET balance=balance-$2::numeric")) {
            balances[params[0]] = Number((balances[params[0]] - Number(params[1])).toFixed(2));
            return { rows: [{ id: params[0] }] };
          }
          if (q.startsWith("UPDATE accounts SET balance=balance+$2::numeric")) {
            balances[params[0]] = Number((balances[params[0]] + Number(params[1])).toFixed(2));
            return { rows: [{ id: params[0] }] };
          }
          if (q.startsWith("UPDATE transactions")) {
            txnState.status = "completed";
            txnState.cash_debit_deferred = false;
            txnState.to_account_id = null;
            txnState.description = params[1];
            return { rows: [{ id: txnState.id }] };
          }
          if (q.startsWith("INSERT INTO transactions")) {
            insertedCreditTxn = { id: 206, toAccountId: params[0], amount: params[1], description: params[2] };
            return { rows: [{ id: 206 }] };
          }
          if (q.startsWith("SELECT record_cash_posting")) {
            recordedPostings.push({ tid: params[0], aid: params[1] });
            return { rows: [] };
          }
          return { rows: [] };
        },
      };

      const pool = { connect: async () => client } as unknown as Pool;
      const result = await approvePayment(pool, 205);

      assert.equal(balances[101], 400, "EUR source account must be debited by €100.00");
      assert.equal(balances[102], 325, "USD destination account must be credited by $125.00 at 1.2500 FX rate");
      assert.equal(result.creditTransactionId, 206);
      assert.equal(result.fxConversion?.fromCurrency, "EUR");
      assert.equal(result.fxConversion?.toCurrency, "USD");
      assert.equal(result.fxConversion?.creditAmount, "125.00");
      assert.equal(txnState.to_account_id, null);
      assert.match(txnState.description, /\(Debit\)$/);
      assert.match(insertedCreditTxn.description, /\(Credit\)$/);
      assert.deepEqual(recordedPostings, [
        { tid: 205, aid: 101 },
        { tid: 206, aid: 102 },
      ]);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
