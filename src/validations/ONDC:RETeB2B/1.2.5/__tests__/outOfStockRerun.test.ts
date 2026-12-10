import assert from "node:assert/strict";
import * as domainValidatorModule from "../../../shared/domainValidator";
import * as redisUtilsModule from "../../../../utils/redisUtils";
import select from "../select";
import onSelect from "../OnSelect";

// The Out_of_Stock(Error_code) flow's cross-leg checks read what earlier legs saved.
// Saved data outlives a report (1h TTL) and the workbench lets a report be generated
// again for the same transaction, so a leg must never read a previous run's copy of a
// different leg. These tests drive the real select/on_select validators and save-specs
// against an in-memory store keyed exactly like src/utils/redisUtils.ts, and replay
// report generations over it.

const domainValidator: any = domainValidatorModule;
const redisUtils: any = redisUtilsModule;

const FLOW = "Out_of_Stock(Error_code)";
const SESSION = "TEST_SESSION";
const TXN = "txn-oos-1";

const context = (action: string) => ({
  domain: "ONDC:RETeB2B",
  core_version: "1.2.5",
  action,
  transaction_id: TXN,
  message_id: `${action}-msg`,
});

const selectOf = (count: number) => ({
  context: context("select"),
  message: { order: { provider: { id: "P1" }, items: [{ id: "I1", quantity: { count } }] } },
});

// The seller can supply 4 of the 10 requested.
const rejection = {
  context: context("on_select"),
  error: { type: "DOMAIN-ERROR", code: "40002", message: JSON.stringify([{ item_id: "I1", error: "40002" }]) },
  message: {
    order: {
      provider: { id: "P1" },
      items: [{ id: "I1", quantity: { count: 4 } }],
      quote: {
        price: { currency: "INR", value: "400.00" },
        breakup: [
          {
            "@ondc/org/item_id": "I1",
            "@ondc/org/title_type": "item",
            "@ondc/org/item_quantity": { count: 4 },
            item: { quantity: { available: { count: "4" } } },
          },
        ],
      },
    },
  },
};

const retryAccepted = {
  context: context("on_select"),
  message: { order: { provider: { id: "P1" }, items: [{ id: "I1", quantity: { count: 4 } }] } },
};

type Leg = { actionId: string; payload: any };
const SELECT0: Leg = { actionId: "select0", payload: selectOf(10) };
const REJECTION: Leg = { actionId: "on_select_out_of_stock", payload: rejection };
const RETRY: Leg = { actionId: "select", payload: selectOf(4) };
const RETRY_ON_SELECT: Leg = { actionId: "on_select", payload: retryAccepted };
const FULL_RUN = [SELECT0, REJECTION, RETRY, RETRY_ON_SELECT];

const REJECTION_OK = "every out-of-stock item is quoted below the requested quantity (I1: 4 of 10)";
const RETRY_OK = "previously out-of-stock item(s) respected";
const mentionsPreviousOnSelect = (m: string) => m.includes("previous on_select");

// One report generation: each leg validated in order, as validationModule does.
async function generateReport(store: Map<string, string>, legs: Leg[]) {
  const keyOf = (flowId: string, txnId: string, key: string) =>
    key === "on_search" || key === "search" ? `${SESSION}:${flowId}:${key}` : `${SESSION}:${flowId}:${txnId}:${key}`;
  const original = {
    save: redisUtils.saveFlowData,
    fetch: redisUtils.fetchFlowData,
    select: domainValidator.DomainValidators.retEB2BSelect,
    onSelect: domainValidator.DomainValidators.retEB2BOnSelect,
  };
  redisUtils.saveFlowData = async (_s: string, flowId: string, txnId: string, key: string, value: any) => {
    store.set(keyOf(flowId, txnId, key), JSON.stringify(value));
  };
  redisUtils.fetchFlowData = async (_s: string, flowId: string, txnId: string, key: string) => {
    const raw = store.get(keyOf(flowId, txnId, key));
    return raw ? JSON.parse(raw) : null;
  };
  const empty = async () => ({ response: {}, passed: [], failed: [] });
  domainValidator.DomainValidators.retEB2BSelect = empty;
  domainValidator.DomainValidators.retEB2BOnSelect = empty;
  try {
    const results: Record<string, { passed: string[]; failed: string[] }> = {};
    for (const leg of legs) {
      const element: any = { jsonRequest: leg.payload, action: leg.payload.context.action, action_id: leg.actionId };
      const validate: any = leg.payload.context.action === "select" ? select : onSelect;
      results[leg.actionId] = await validate(element, SESSION, FLOW, leg.actionId);
    }
    return results;
  } finally {
    redisUtils.saveFlowData = original.save;
    redisUtils.fetchFlowData = original.fetch;
    domainValidator.DomainValidators.retEB2BSelect = original.select;
    domainValidator.DomainValidators.retEB2BOnSelect = original.onSelect;
  }
}

describe("RETeB2B Out_of_Stock(Error_code): regenerating a report", () => {
  it("checks the rejection and the retry on a first report", async () => {
    const run = await generateReport(new Map(), FULL_RUN);
    assert.ok(run.on_select_out_of_stock.passed.includes(`on_select: ${REJECTION_OK}`));
    assert.ok(run.select.passed.some((m) => m.includes(RETRY_OK)));
    assert.ok(!run.select0.failed.some(mentionsPreviousOnSelect));
  });

  it("still fails a retry that ignores the rejection", async () => {
    const blindRetry: Leg = { actionId: "select", payload: selectOf(10) };
    const run = await generateReport(new Map(), [SELECT0, REJECTION, blindRetry]);
    assert.ok(run.select.failed.some((m) => m.includes("only 4 available")));
  });

  it("gives the same result when the same full report is generated again", async () => {
    const store = new Map<string, string>();
    const first = await generateReport(store, FULL_RUN);
    const second = await generateReport(store, FULL_RUN);
    assert.deepEqual(second, first);
  });

  it("does not check select0 against a rejection saved by an earlier, partial report", async () => {
    const store = new Map<string, string>();
    await generateReport(store, [SELECT0, REJECTION]); // report generated mid-flow
    const full = await generateReport(store, FULL_RUN); // flow finished, report regenerated
    assert.deepEqual(full.select0.failed.filter(mentionsPreviousOnSelect), []);
    assert.ok(full.select.passed.some((m) => m.includes(RETRY_OK)));
  });

  it("checks the rejection against select0 even when select0 was not saved this time", async () => {
    const store = new Map<string, string>();
    await generateReport(store, FULL_RUN);
    // select0 skipped, as when it fails the common context check before its validator runs
    const rerun = await generateReport(store, [REJECTION, RETRY, RETRY_ON_SELECT]);
    assert.ok(!rerun.on_select_out_of_stock.failed.some((m) => m.includes("of the 4 requested")));
    assert.ok(rerun.on_select_out_of_stock.passed.includes(`on_select: ${REJECTION_OK}`));
  });
});
