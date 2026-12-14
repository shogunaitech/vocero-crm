import { mockGuard } from "@/lib/dev-guard";
import { estadoTelegramMock, reiniciarTelegramMock } from "@/server/dev/telegram-mock-state";

export const dynamic = "force-dynamic";

/**
 * 084 — Mock de la Bot API de Telegram. El CRM lo usa con
 * `TELEGRAM_API_BASE_URL=http://localhost:<puerto>/api/dev/telegram-mock`:
 *
 *   POST /bot<token>/sendMessage → anota el aviso y responde `{ ok: true }`
 *   POST /bot<token>/getMe       → `{ ok: true, result: { username } }`
 *
 * Y el guion lo maneja por:
 *
 *   GET    /enviados → lo que se mandó
 *   DELETE /enviados → borra eso y quita el fallo
 *   POST   /fallar   → `{ status: 500 }` hace fallar todo; `{ status: null }` lo quita
 *
 * Tras el gate de los mocks: 404 en producción.
 */

type Contexto = { params: Promise<{ ruta: string[] }> };

function botApi(status: number, cuerpo: Record<string, unknown>): Response {
  return Response.json(cuerpo, { status });
}

export async function POST(req: Request, ctx: Contexto) {
  const off = mockGuard();
  if (off) return off;
  const { ruta } = await ctx.params;
  const e = estadoTelegramMock();

  if (ruta.length === 1 && ruta[0] === "fallar") {
    const body = (await req.json().catch(() => ({}))) as { status?: number | null };
    e.fallar = typeof body.status === "number" ? body.status : null;
    return Response.json({ fallar: e.fallar });
  }

  const [bot, metodo] = ruta;
  if (ruta.length !== 2 || !bot?.startsWith("bot") || bot.length < 5) {
    return botApi(404, { ok: false, error_code: 404, description: "Not Found" });
  }
  if (e.fallar !== null) {
    return botApi(e.fallar, { ok: false, error_code: e.fallar, description: `mock: falla con ${e.fallar}` });
  }
  if (metodo === "getMe") {
    return botApi(200, { ok: true, result: { id: 1, is_bot: true, username: "vocero_mock_bot" } });
  }
  if (metodo !== "sendMessage") {
    return botApi(404, { ok: false, error_code: 404, description: "Not Found: method not found" });
  }
  const body = (await req.json().catch(() => ({}))) as { chat_id?: unknown; text?: unknown };
  if (body.chat_id === undefined || typeof body.text !== "string" || !body.text) {
    return botApi(400, { ok: false, error_code: 400, description: "Bad Request: message text is empty" });
  }
  e.enviados.push({
    n: ++e.n,
    metodo,
    chatId: String(body.chat_id),
    texto: body.text,
    at: new Date().toISOString(),
  });
  return botApi(200, { ok: true, result: { message_id: e.n } });
}

export async function GET(_req: Request, ctx: Contexto) {
  const off = mockGuard();
  if (off) return off;
  const { ruta } = await ctx.params;
  if (ruta.join("/") !== "enviados") return new Response(null, { status: 404 });
  const e = estadoTelegramMock();
  return Response.json({ enviados: e.enviados, fallar: e.fallar });
}

export async function DELETE(_req: Request, ctx: Contexto) {
  const off = mockGuard();
  if (off) return off;
  const { ruta } = await ctx.params;
  if (ruta.join("/") !== "enviados") return new Response(null, { status: 404 });
  reiniciarTelegramMock();
  return Response.json({ cleared: true });
}
