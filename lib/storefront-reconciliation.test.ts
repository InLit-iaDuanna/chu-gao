import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  orders: [] as Record<string, unknown>[],
  codes: [] as Record<string, unknown>[],
  redemptions: [] as Record<string, unknown>[],
  users: [] as Record<string, unknown>[],
  logs: [] as Record<string, unknown>[],
  nextId: 1,
}));

vi.mock("@/lib/db", async () => {
  const { storefrontTestDb } = await import("@/lib/storefront-test-support");
  return { db: storefrontTestDb(state) };
});

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import {
  encryptStorefrontQueryPassword,
  hashStorefrontQueryPassword,
} from "@/lib/storefront-payment";
import { reconcileStorefrontOrders } from "@/lib/storefront-reconciliation";

const USER = "user-000001";
const CARD = `CG-${"B2".repeat(24)}`;
const MINUTE = 60_000;
const MAX_CONCURRENCY = 4;

interface Reply {
  status: number;
  amount?: number;
  cards: string[];
  httpStatus?: number;
}

const replies = new Map<string, Reply>();
const queried: string[] = [];
let inFlight = 0;
let peakInFlight = 0;

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  } as Response;
}

function installFetch() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      const tradeNo = String(
        JSON.parse(String(init?.body ?? "{}")).trade_no ?? "",
      );
      queried.push(tradeNo);
      inFlight += 1;
      peakInFlight = Math.max(peakInFlight, inFlight);
      try {
        // Yield so parallel inspections really overlap.
        await new Promise((resolve) => setTimeout(resolve, 2));
      } finally {
        inFlight -= 1;
      }
      const reply = replies.get(tradeNo) ?? { status: 0, amount: 0, cards: [] };
      if (reply.httpStatus)
        return jsonResponse({ msg: "provider error" }, reply.httpStatus);
      return jsonResponse({
        code: "1",
        data: {
          trade_no: tradeNo,
          status: reply.status,
          ...(reply.amount === undefined ? {} : { total_amount: reply.amount }),
          goods: { goods_key: "goods100" },
          response: { cards: reply.cards },
        },
      });
    }),
  );
}

function addOrder(overrides: Record<string, unknown> = {}) {
  const order: Record<string, unknown> = {
    id: `order-${state.nextId++}`,
    userId: USER,
    productId: "goods100",
    credits: 100,
    amount: 1,
    contact: USER,
    queryPasswordHash: hashStorefrontQueryPassword("query-secret"),
    queryPasswordEncrypted: encryptStorefrontQueryPassword("query-secret"),
    payUrl: null,
    externalTradeNo: null,
    status: "PENDING",
    expiresAt: new Date(Date.now() + 30 * MINUTE),
    paidAt: null,
    completedAt: null,
    redemptionCodeId: null,
    lastErrorCode: null,
    createdAt: new Date(Date.now() - 10 * MINUTE),
    updatedAt: new Date(Date.now() - 60 * MINUTE),
    ...overrides,
  };
  state.orders.push(order);
  return order;
}

function addCard() {
  state.codes.push({
    id: "code-1",
    code: CARD,
    credits: 100,
    maxUses: 1,
    usedCount: 0,
    perUserLimit: 1,
    note: "chugao-storefront-20261109:100",
    expiresAt: null,
    revokedAt: null,
  });
}

beforeEach(() => {
  state.orders = [];
  state.codes = [];
  state.redemptions = [];
  state.logs = [];
  state.users = [{ id: USER, status: "ACTIVE", credits: 5 }];
  state.nextId = 1;
  replies.clear();
  queried.length = 0;
  inFlight = 0;
  peakInFlight = 0;
  installFetch();
  vi.stubEnv("CHUGAO_STOREFRONT_ENABLED", "1");
  vi.stubEnv("CHUGAO_STOREFRONT_SHOP_URL", "https://wzyp.cn/shop/abc123");
  vi.stubEnv("CHUGAO_STOREFRONT_GOODS_100", "goods100");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("reconciling unpaid orders", () => {
  it("rotates checked orders so newer payments are reached", async () => {
    const start = Date.now() - 120 * MINUTE;
    const orders = Array.from({ length: 21 }, (_, index) =>
      addOrder({
        externalTradeNo: `T${index + 1}`,
        updatedAt: new Date(start + index * MINUTE),
      }),
    );

    const first = await reconcileStorefrontOrders();
    expect(first).toMatchObject({
      enabled: true,
      inspected: 20,
      completed: 0,
      pending: 20,
      errors: 0,
    });
    expect(queried).toHaveLength(20);
    expect(queried).not.toContain("T21");
    // The oldest order is still unpaid, but it was pushed to the back.
    expect(orders[0].status).toBe("PENDING");
    expect((orders[0].updatedAt as Date).getTime()).toBeGreaterThan(
      start + 20 * MINUTE,
    );

    queried.length = 0;
    const second = await reconcileStorefrontOrders();
    expect(second.inspected).toBe(20);
    expect(second.pending).toBe(20);
    expect(queried).toContain("T21");
  });

  it("treats a missing amount on an unpaid order as pending", async () => {
    const order = addOrder({ externalTradeNo: "T-empty" });
    replies.set("T-empty", { status: 0, cards: [] });

    const result = await reconcileStorefrontOrders();
    expect(result).toMatchObject({ pending: 1, errors: 0, completed: 0 });
    expect(order.status).toBe("PENDING");
  });

  it("rotates an order whose query failed", async () => {
    const broken = addOrder({
      externalTradeNo: "T-broken",
      updatedAt: new Date(Date.now() - 60 * MINUTE),
    });
    addOrder({
      externalTradeNo: "T-ok",
      updatedAt: new Date(Date.now() - 50 * MINUTE),
    });
    replies.set("T-broken", {
      status: 0,
      amount: 0,
      cards: [],
      httpStatus: 502,
    });

    const result = await reconcileStorefrontOrders();
    // A shop that cannot be asked right now keeps the order pending.
    expect(result).toMatchObject({ inspected: 2, errors: 0, pending: 2 });
    expect((broken.updatedAt as Date).getTime()).toBeGreaterThan(
      Date.now() - MINUTE,
    );
  });

  it("checks orders in small parallel batches", async () => {
    for (let index = 0; index < 20; index += 1)
      addOrder({
        externalTradeNo: `T${index}`,
        updatedAt: new Date(Date.now() - (20 - index) * MINUTE),
      });

    const result = await reconcileStorefrontOrders();
    expect(result.inspected).toBe(20);
    expect(peakInFlight).toBeGreaterThan(1);
    expect(peakInFlight).toBeLessThanOrEqual(MAX_CONCURRENCY);
  });
});

describe("reconciling paid orders", () => {
  it("credits a paid order once", async () => {
    const order = addOrder({ externalTradeNo: "T-paid" });
    addCard();
    replies.set("T-paid", { status: 1, amount: 1, cards: [CARD] });

    const result = await reconcileStorefrontOrders();
    expect(result).toMatchObject({ completed: 1, pending: 0, errors: 0 });
    expect(order.status).toBe("COMPLETED");
    expect(state.users[0].credits).toBe(105);
    expect(state.logs).toHaveLength(1);
    expect(state.codes[0].usedCount).toBe(1);
  });

  it("does not credit a paid order with a missing amount", async () => {
    addOrder({ externalTradeNo: "T-cheap" });
    addCard();
    replies.set("T-cheap", { status: 1, amount: 0, cards: [CARD] });

    const result = await reconcileStorefrontOrders();
    expect(result).toMatchObject({ completed: 0, errors: 1 });
    expect(state.users[0].credits).toBe(5);
    expect(state.codes[0].usedCount).toBe(0);
  });
});
