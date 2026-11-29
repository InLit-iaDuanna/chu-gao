import { describe, expect, it } from "vitest";

import {
  addTrackedOrder,
  parseTrackedOrderIds,
  removeTrackedOrder,
} from "./storefront-tracked-orders";

describe("tracked recoverable storefront orders", () => {
  it("reads a stored list and drops invalid entries", () => {
    expect(parseTrackedOrderIds(null)).toEqual([]);
    expect(parseTrackedOrderIds("not json")).toEqual([]);
    expect(parseTrackedOrderIds('{"id":"order-1"}')).toEqual([]);
    expect(
      parseTrackedOrderIds('["order-1",42,"bad id","order-1","order-2"]'),
    ).toEqual(["order-1", "order-2"]);
  });

  it("keeps at most the five most recent ids", () => {
    let ids: string[] = [];
    for (let index = 1; index <= 7; index += 1)
      ids = addTrackedOrder(ids, `order-${index}`);
    expect(ids).toEqual([
      "order-3",
      "order-4",
      "order-5",
      "order-6",
      "order-7",
    ]);
    expect(parseTrackedOrderIds(JSON.stringify(ids))).toEqual(ids);
  });

  it("moves an already tracked id to the newest position", () => {
    expect(addTrackedOrder(["order-1", "order-2"], "order-1")).toEqual([
      "order-2",
      "order-1",
    ]);
  });

  it("removes an id once the order can no longer be recovered", () => {
    expect(removeTrackedOrder(["order-1", "order-2"], "order-1")).toEqual([
      "order-2",
    ]);
  });
});
