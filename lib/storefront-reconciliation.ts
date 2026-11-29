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
const RECONCILIATION_CONCURRENCY = 4;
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
    // A non-JSON body is the shop's browser challenge page.
    throw new StorefrontProviderError("小铺需要浏览器验证");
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
        Origin: baseUrl,
        Referer: `${baseUrl}/item/${encodeURIComponent(order.productId)}`,
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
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

type StorefrontInspection = "completed" | "pending" | "error";

/**
 * An unpaid order keeps its `updatedAt`, so ordering by it would select the
 * same oldest batch on every run and newer payments would never be inspected.
 * Touching the row after each check rotates it to the back of the queue.
 * `updatedAt` is also `@updatedAt` in the schema; it is written explicitly so
 * the rotation is clear and does not depend on another field changing.
 */
async function postponeStorefrontOrder(orderId: string) {
  try {
    await db.storefrontOrder.update({
      where: { id: orderId },
      data: { updatedAt: new Date() },
    });
  } catch (error) {
    logger.warn(
      {
        orderId,
        error: error instanceof Error ? error.message : String(error),
      },
      "Storefront order rotation failed",
    );
  }
}

async function inspectStorefrontOrder(
  order: StorefrontOrder,
  baseUrl: string,
): Promise<StorefrontInspection> {
  try {
    const detail = await queryStorefrontOrder(order, baseUrl);
    if (detail.status !== 1 || detail.cards.length === 0) {
      await postponeStorefrontOrder(order.id);
      return "pending";
    }
    const reconciled = await reconcileStorefrontBrowserOrder(
      order.id,
      order.userId,
      detail,
    );
    if (reconciled.order.status === "COMPLETED") return "completed";
    await postponeStorefrontOrder(order.id);
    return "pending";
  } catch (error) {
    await postponeStorefrontOrder(order.id);
    // The shop could not be asked this time (challenge page, timeout, query
    // refused): the order simply stays pending for the next run.
    if (error instanceof StorefrontProviderError) return "pending";
    logger.warn(
      {
        orderId: order.id,
        error: error instanceof Error ? error.message : String(error),
      },
      "Storefront order reconciliation failed",
    );
    return "error";
  }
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
  for (
    let index = 0;
    index < orders.length;
    index += RECONCILIATION_CONCURRENCY
  ) {
    const batch = orders.slice(index, index + RECONCILIATION_CONCURRENCY);
    const outcomes = await Promise.all(
      batch.map((order) => inspectStorefrontOrder(order, runtime.baseUrl)),
    );
    for (const outcome of outcomes) {
      result.inspected += 1;
      if (outcome === "completed") result.completed += 1;
      else if (outcome === "pending") result.pending += 1;
      else result.errors += 1;
    }
  }

  return result;
}
