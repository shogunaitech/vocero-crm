/**
 * 084 · D6 — El adaptador de Telegram: lo único de Vocero que sabe de la Bot
 * API. El resto de los avisos habla con `enviarTelegram` y `probarTelegram`.
 *
 * Contrato de la Bot API: `POST {base}/bot<token>/<método>` con JSON, y la
 * respuesta siempre trae `ok`; si es false, `description` y `error_code`, y en
 * un 429 `parameters.retry_after`.
 *
 * El token va en la ruta, así que la URL NUNCA se escribe en un log ni sale en
 * un error: los detalles solo dicen el código y la `description` de Telegram.
 */

export const TIMEOUT_TELEGRAM_MS = 10_000;

/** Telegram corta los mensajes de más de 4096 caracteres. */
export const MAX_TEXTO_TELEGRAM = 4096;

export type DestinoTelegram = { apiBase: string; token: string; chatId: string };

export type ResultadoTelegram =
  | { ok: true }
  | {
      ok: false;
      /** true: vale la pena intentarlo otra vez (red, 429, 5xx). */
      reintentable: boolean;
      detalle: string;
    };

type Opciones = { timeoutMs?: number; fetchImpl?: typeof fetch };

type RespuestaBotApi = {
  ok?: boolean;
  description?: string;
  error_code?: number;
  result?: { username?: string };
};

async function llamar(
  destino: Pick<DestinoTelegram, "apiBase" | "token">,
  metodo: "sendMessage" | "getMe",
  cuerpo: Record<string, unknown> | null,
  opts: Opciones
): Promise<{ ok: true; datos: RespuestaBotApi } | Extract<ResultadoTelegram, { ok: false }>> {
  const controller = new AbortController();
  const timeoutMs = opts.timeoutMs ?? TIMEOUT_TELEGRAM_MS;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await (opts.fetchImpl ?? fetch)(`${destino.apiBase}/bot${destino.token}/${metodo}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(cuerpo ?? {}),
      redirect: "manual",
      cache: "no-store",
      signal: controller.signal,
    });
    let datos: RespuestaBotApi = {};
    try {
      datos = (await res.json()) as RespuestaBotApi;
    } catch {
      // Un proxy o una página de error: sin JSON no hay `ok`.
    }
    if (res.ok && datos.ok === true) return { ok: true, datos };
    const descripcion = (datos.description ?? "").slice(0, 200);
    return {
      ok: false,
      reintentable: res.status === 429 || res.status >= 500,
      detalle: `Telegram respondió ${res.status}${descripcion ? `: ${descripcion}` : ""}`,
    };
  } catch {
    return {
      ok: false,
      reintentable: true,
      detalle: controller.signal.aborted
        ? `Telegram no contestó en ${Math.round(timeoutMs / 1000)} s`
        : "no se pudo conectar con Telegram",
    };
  } finally {
    clearTimeout(timer);
  }
}

/** Manda un texto plano al chat del dueño. Nunca lanza. */
export async function enviarTelegram(
  texto: string,
  destino: DestinoTelegram,
  opts: Opciones = {}
): Promise<ResultadoTelegram> {
  const r = await llamar(
    destino,
    "sendMessage",
    {
      chat_id: destino.chatId,
      text: texto.slice(0, MAX_TEXTO_TELEGRAM),
      // El enlace a la conversación es una URL del CRM: la vista previa no aporta.
      link_preview_options: { is_disabled: true },
    },
    opts
  );
  return r.ok ? { ok: true } : r;
}

/**
 * `pnpm doctor`: ¿el token sirve? `getMe` no manda nada a nadie. Devuelve el
 * @usuario del bot para que quien instala reconozca que es el suyo.
 */
export async function probarTelegram(
  destino: Pick<DestinoTelegram, "apiBase" | "token">,
  opts: Opciones = {}
): Promise<{ ok: true; bot: string | null } | Extract<ResultadoTelegram, { ok: false }>> {
  const r = await llamar(destino, "getMe", null, opts);
  if (!r.ok) return r;
  return { ok: true, bot: r.datos.result?.username ?? null };
}
