import { randomBytes } from "node:crypto";

import type { StorefrontOrder } from "@prisma/client";

import { db } from "@/lib/db";
import { logger } from "@/lib/logger";
import {
  reconcileStorefrontBrowserOrder,
  storefrontQueryPasswordForOrder,
  type BrowserOrderDetail,
} from "@/lib/storefront-orders";
import {
  getStorefrontRuntime,
  STOREFRONT_RECONCILIATION_WINDOW_MS,
} from "@/lib/storefront-payment";

const RECONCILIATION_BATCH_SIZE = 20;
const PROVIDER_TIMEOUT_MS = 15_000;

class StorefrontProviderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StorefrontProviderError";
  }
}

type JSONRecord = Record<string, unknown>;

function asRecord(value: unknown): JSONRecord | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as JSONRecord)
    : null;
}

function parseProviderResponse(body: string): JSONRecord {
  try {
    const parsed: unknown = JSON.parse(body);
    const record = asRecord(parsed);
    if (!record) throw new Error();
    return record;
  } catch {
    throw new StorefrontProviderError("小铺返回格式无效");
  }
}

function parseOrderDetail(
  result: JSONRecord,
  tradeNo: string,
): BrowserOrderDetail {
  if (String(result.code) !== "1") {
    throw new StorefrontProviderError(
      String(result.msg || result.message || "小铺订单暂时无法查询"),
    );
  }
  const data = asRecord(result.data);
  if (!data) throw new StorefrontProviderError("小铺订单结果无效");

  const actualTradeNo = String(data.trade_no || "").trim();
  if (actualTradeNo !== tradeNo) {
    throw new StorefrontProviderError("小铺订单号与当前订单不匹配");
  }

  const goods = asRecord(data.goods) ?? {};
  const response = asRecord(data.response) ?? {};
  const rawCards = response.cards;
  const cards = Array.isArray(rawCards)
    ? rawCards
        .map((value: unknown) => String(value || "").trim())
        .filter(Boolean)
        .slice(0, 16)
    : typeof rawCards === "string" && rawCards.trim()
      ? [rawCards.trim().slice(0, 128)]
      : [];

  return {
    tradeNo: actualTradeNo,
    status: Number(data.status || 0),
    amount: Number(data.total_amount || 0),
    goodsKey: String(goods.goods_key || "").trim(),
    cards,
  };
}

async function queryStorefrontOrder(
  order: StorefrontOrder,
  baseUrl: string,
): Promise<BrowserOrderDetail> {
  if (!order.externalTradeNo) {
    throw new StorefrontProviderError("订单尚未绑定小铺交易号");
  }

  let response: Response;
  try {
    response = await fetch(`${baseUrl}/shopApi/Order/info`, {
      method: "POST",
      headers: {
        Accept: "application/json, text/plain, */*",
        "Content-Type": "application/json",
        Visitorid: randomBytes(8).toString("hex"),
      },
      body: JSON.stringify({
        trade_no: order.externalTradeNo,
        contact: order.contact,
        query_password: storefrontQueryPasswordForOrder(order),
        dump: 1,
      }),
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    });
  } catch {
    throw new StorefrontProviderError("小铺订单查询暂时失败");
  }

  const body = await response.text();
  if (!response.ok) {
    throw new StorefrontProviderError(`小铺订单查询失败（${response.status}）`);
  }
  return parseOrderDetail(parseProviderResponse(body), order.externalTradeNo);
}

export interface StorefrontReconciliationResult {
  enabled: boolean;
  inspected: number;
  completed: number;
  pending: number;
  errors: number;
}

export async function reconcileStorefrontOrders(): Promise<StorefrontReconciliationResult> {
  const runtime = getStorefrontRuntime();
  const empty = {
    enabled: runtime.enabled,
    inspected: 0,
    completed: 0,
    pending: 0,
    errors: 0,
  };
  if (!runtime.enabled) return empty;

  const orders = await db.storefrontOrder.findMany({
    where: {
      status: { in: ["PENDING", "PAID", "EXPIRED"] },
      externalTradeNo: { not: null },
      redemptionCodeId: null,
      createdAt: {
        gte: new Date(Date.now() - STOREFRONT_RECONCILIATION_WINDOW_MS),
      },
    },
    orderBy: { updatedAt: "asc" },
    take: RECONCILIATION_BATCH_SIZE,
  });

  const result = { ...empty };
  for (const order of orders) {
    result.inspected += 1;
    try {
      const detail = await queryStorefrontOrder(order, runtime.baseUrl);
      if (detail.status !== 1 || detail.cards.length === 0) {
        result.pending += 1;
        continue;
      }
      const completed = await reconcileStorefrontBrowserOrder(
        order.id,
        order.userId,
        detail,
      );
      if (completed.order.status === "COMPLETED") result.completed += 1;
      else result.pending += 1;
    } catch (error) {
      result.errors += 1;
      logger.warn(
        {
          orderId: order.id,
          error: error instanceof Error ? error.message : String(error),
        },
        "Storefront order reconciliation failed",
      );
    }
  }

  return result;
}
