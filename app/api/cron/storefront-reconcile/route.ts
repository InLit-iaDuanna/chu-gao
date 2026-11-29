import { fail, ok } from "@/lib/api-response";
import { audit } from "@/lib/audit";
import {
  adminFailureResponse,
  authenticatedUser,
  checkSession,
} from "@/lib/auth";
import { reconcileStorefrontOrders } from "@/lib/storefront-reconciliation";

export const dynamic = "force-dynamic";

async function runReconciliation(request: Request): Promise<Response> {
  if (!process.env.DATABASE_URL) {
    return fail("SERVICE_UNAVAILABLE", "充值服务未配置数据库", { status: 503 });
  }

  const cronSecret = process.env.CRON_SECRET;
  const authHeader = request.headers.get("authorization") ?? "";
  const bearerOk = Boolean(cronSecret) && authHeader === `Bearer ${cronSecret}`;

  if (bearerOk) {
    return ok(await reconcileStorefrontOrders(), {
      headers: { "Cache-Control": "no-store" },
    });
  }

  const origin = request.headers.get("origin");
  if (!origin || origin !== new URL(request.url).origin) {
    return fail("FORBIDDEN", "核对请求来源不合法", { status: 403 });
  }

  const sessionResult = await checkSession(request);
  const failure = adminFailureResponse(sessionResult);
  if (failure) return failure;
  if (sessionResult.status !== "authenticated") {
    return fail("UNAUTHORIZED", "缺少授权", { status: 401 });
  }

  const result = await reconcileStorefrontOrders();
  await audit({
    actorId: authenticatedUser(sessionResult).id,
    action: "admin.storefront.reconcile",
    target: "storefront-orders",
    diff: result,
    request,
  });
  return ok(result, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  return runReconciliation(request);
}
