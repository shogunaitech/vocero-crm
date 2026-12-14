import { mockGuard } from "@/lib/dev-guard";
import { barridoAvisos, fijarArranque, reiniciarAvisos } from "@/server/avisos/barrido";

export const dynamic = "force-dynamic";

/**
 * 084 — Corre UN barrido de los avisos por Telegram y devuelve qué hizo.
 *
 * Para que el self-test lo conduzca sin esperar al intervalo (con
 * `AVISOS_TELEGRAM_MS=0`):
 *   - `?olvidar=1` olvida lo ya avisado (empieza un caso limpio);
 *   - `?arranqueHaceMin=N` mueve la hora de arranque N minutos atrás, para que
 *     una espera envejecida en la base siga contando como posterior al arranque.
 * Tras el gate de los mocks: 404 en producción.
 */
export async function POST(req: Request) {
  const off = mockGuard();
  if (off) return off;
  const url = new URL(req.url);
  const haceMin = Number(url.searchParams.get("arranqueHaceMin"));
  const arranque =
    url.searchParams.has("arranqueHaceMin") && Number.isFinite(haceMin)
      ? new Date(Date.now() - Math.max(0, haceMin) * 60_000)
      : null;
  if (url.searchParams.get("olvidar") === "1") reiniciarAvisos(arranque ?? new Date());
  else if (arranque) fijarArranque(arranque);
  const resumen = await barridoAvisos();
  return Response.json(resumen);
}
