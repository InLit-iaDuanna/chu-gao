import { Prisma } from "@prisma/client";

export type StorefrontTestRow = Record<string, unknown>;

export interface StorefrontTestState {
  orders: StorefrontTestRow[];
  codes: StorefrontTestRow[];
  redemptions: StorefrontTestRow[];
  users: StorefrontTestRow[];
  logs: StorefrontTestRow[];
  nextId: number;
}

export function createStorefrontTestState(): StorefrontTestState {
  return {
    orders: [],
    codes: [],
    redemptions: [],
    users: [],
    logs: [],
    nextId: 1,
  };
}

const TABLES = ["orders", "codes", "redemptions", "users", "logs"] as const;

function time(value: unknown): number {
  return value instanceof Date ? value.getTime() : Number(value);
}

function matches(row: StorefrontTestRow, where: StorefrontTestRow): boolean {
  return Object.entries(where).every(([key, condition]) => {
    if (key === "OR")
      return (condition as StorefrontTestRow[]).some((branch) =>
        matches(row, branch),
      );
    const value = row[key];
    if (condition === null) return value === null || value === undefined;
    if (
      typeof condition === "object" &&
      !(condition instanceof Date) &&
      !Prisma.Decimal.isDecimal(condition)
    ) {
      const operations = condition as StorefrontTestRow;
      if ("in" in operations && !(operations.in as unknown[]).includes(value))
        return false;
      if ("not" in operations && operations.not === null && value == null)
        return false;
      if (
        value == null &&
        ("gt" in operations || "gte" in operations || "lte" in operations)
      )
        return false;
      if ("gt" in operations && !(time(value) > time(operations.gt)))
        return false;
      if ("gte" in operations && !(time(value) >= time(operations.gte)))
        return false;
      if ("lte" in operations && !(time(value) <= time(operations.lte)))
        return false;
      return true;
    }
    if (condition instanceof Date) return time(value) === condition.getTime();
    return String(value) === String(condition);
  });
}

function apply(row: StorefrontTestRow, data: StorefrontTestRow) {
  for (const [key, value] of Object.entries(data)) {
    const increment =
      value && typeof value === "object" && "increment" in value
        ? Number((value as StorefrontTestRow).increment)
        : null;
    row[key] = increment === null ? value : Number(row[key]) + increment;
  }
  return row;
}

function comparable(value: unknown): number | string {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number") return value;
  if (value == null) return 0;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : String(value);
}

function compare(left: unknown, right: unknown): number {
  const first = comparable(left);
  const second = comparable(right);
  return first < second ? -1 : first > second ? 1 : 0;
}

function table(
  rows: () => StorefrontTestRow[],
  nextId: () => string,
  defaults: () => StorefrontTestRow = () => ({}),
) {
  return {
    findFirst: async ({ where }: { where: StorefrontTestRow }) =>
      rows().find((row) => matches(row, where)) ?? null,
    findMany: async ({
      where,
      orderBy,
      take,
    }: {
      where?: StorefrontTestRow;
      orderBy?: StorefrontTestRow;
      take?: number;
    } = {}) => {
      const found = where
        ? rows().filter((row) => matches(row, where))
        : [...rows()];
      const [field, direction] = Object.entries(orderBy ?? {})[0] ?? [];
      const sorted = field
        ? [...found].sort((left, right) => {
            const delta = compare(left[field], right[field]);
            return direction === "desc" ? -delta : delta;
          })
        : found;
      return typeof take === "number" ? sorted.slice(0, take) : sorted;
    },
    findUnique: async ({ where }: { where: StorefrontTestRow }) =>
      rows().find((row) => matches(row, where)) ?? null,
    findUniqueOrThrow: async ({ where }: { where: StorefrontTestRow }) => {
      const row = rows().find((item) => matches(item, where));
      if (!row) throw new Error("not found");
      return row;
    },
    count: async ({ where }: { where: StorefrontTestRow }) =>
      rows().filter((row) => matches(row, where)).length,
    update: async ({
      where,
      data,
    }: {
      where: StorefrontTestRow;
      data: StorefrontTestRow;
    }) => {
      const row = rows().find((item) => matches(item, where));
      if (!row) throw new Error("not found");
      return apply(row, data);
    },
    updateMany: async ({
      where,
      data,
    }: {
      where: StorefrontTestRow;
      data: StorefrontTestRow;
    }) => {
      const hits = rows().filter((row) => matches(row, where));
      hits.forEach((row) => apply(row, data));
      return { count: hits.length };
    },
    create: async ({ data }: { data: StorefrontTestRow }) => {
      const row = { id: nextId(), ...defaults(), ...data };
      rows().push(row);
      return row;
    },
  };
}

/**
 * Minimal in-memory stand-in for the Prisma calls the storefront order flow
 * makes. A failed transaction restores the previous rows, like a rollback.
 */
export function storefrontTestDb(state: StorefrontTestState) {
  const nextId = () => `row-${state.nextId++}`;
  const client = {
    $queryRaw: async () => [],
    storefrontOrder: table(
      () => state.orders,
      nextId,
      () => ({
        status: "PENDING",
        payUrl: null,
        externalTradeNo: null,
        redemptionCodeId: null,
        paidAt: null,
        completedAt: null,
        lastErrorCode: null,
        createdAt: new Date(),
      }),
    ),
    creditRedemptionCode: table(() => state.codes, nextId),
    creditRedemption: table(() => state.redemptions, nextId),
    user: table(() => state.users, nextId),
    usageLog: table(() => state.logs, nextId),
  };
  return {
    ...client,
    $transaction: async (operation: (tx: typeof client) => unknown) => {
      const snapshot = TABLES.map((name) =>
        state[name].map((row) => ({ ...row })),
      );
      try {
        return await operation(client);
      } catch (error) {
        TABLES.forEach((name, index) => {
          state[name] = snapshot[index];
        });
        throw error;
      }
    },
  };
}
