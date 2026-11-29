import { fail, ok } from "@/lib/api-response";
import {
  authenticatedUser,
  checkSession,
  sessionFailureResponse,
} from "@/lib/auth";
import { readJsonBodySafe } from "@/lib/request-body";
import {
  redeemStorefrontOrderCard,
  responseForStorefrontOrder,
  StorefrontOrderError,
} from "@/lib/storefront-orders";
import { storefrontOrderRedeemSchema } from "@/lib/validators";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const sessionResult = await checkSession(request);
  const failure = sessionFailureResponse(sessionResult);
  if (failure) return failure;

  const body = await readJsonBodySafe(request);
  if (!body.ok) return body.response;
  const parsed = storefrontOrderRedeemSchema.safeParse(body.data);
  if (!parsed.success) {
    return fail("VALIDATION_ERROR", "充值卡密参数不合法", {
      status: 400,
      details: parsed.error.flatten(),
    });
  }

  const { id } = await context.params;
  const userId = authenticatedUser(sessionResult).id;
  try {
    const result = await redeemStorefrontOrderCard(
      id,
      userId,
      parsed.data.code,
    );
    return ok(
      {
        ...responseForStorefrontOrder(result.order),
        ...(result.balance === null ? {} : { balance: result.balance }),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    if (error instanceof StorefrontOrderError) {
      return fail(error.code, error.message, { status: error.status });
    }
    throw error;
  }
}
