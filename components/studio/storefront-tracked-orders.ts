/**
 * Expired orders that are bound to a shop order may still be paid for. The
 * main order slot only remembers one id, so those ids are kept in their own
 * short list and checked again on the next visit instead of being forgotten.
 */
export const TRACKED_ORDERS_KEY = "chugao.storefront.recoverable";
export const TRACKED_ORDERS_LIMIT = 5;

const ORDER_ID = /^[A-Za-z0-9_-]{1,64}$/;

export function parseTrackedOrderIds(raw: string | null): string[] {
  try {
    const parsed: unknown = JSON.parse(raw ?? "[]");
    if (!Array.isArray(parsed)) return [];
    const ids: string[] = [];
    for (const value of parsed) {
      if (typeof value !== "string" || !ORDER_ID.test(value)) continue;
      if (!ids.includes(value)) ids.push(value);
      if (ids.length >= TRACKED_ORDERS_LIMIT) break;
    }
    return ids;
  } catch {
    return [];
  }
}

/** Appends an id as the most recent one, keeping the last five. */
export function addTrackedOrder(ids: string[], orderId: string): string[] {
  if (!ORDER_ID.test(orderId)) return ids;
  return [...ids.filter((id) => id !== orderId), orderId].slice(
    -TRACKED_ORDERS_LIMIT,
  );
}

export function removeTrackedOrder(ids: string[], orderId: string): string[] {
  return ids.filter((id) => id !== orderId);
}
