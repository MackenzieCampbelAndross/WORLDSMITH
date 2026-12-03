import { authenticateRequest, jsonNoStore } from "@/lib/server-auth";

export async function GET(request: Request) {
  const auth = await authenticateRequest(request);
  if (!auth.ok) return auth.response;

  return jsonNoStore({
    ok: true,
    userId: auth.ctx.userId,
    email: auth.ctx.email,
    role: auth.ctx.role,
    isStaff: auth.ctx.isStaff,
  });
}
