/**
 * 084 — ¿Avisa Vocero por Telegram? Todo sale del entorno, como el despacho
 * (`server/brains/config.ts`), y por lo mismo NO pasa por el esquema de
 * `lib/env.ts`: una variable mal escrita apaga los avisos y lo dicen el
 * arranque y `pnpm doctor`, en vez de tumbar el CRM entero.
 *
 * Conector opcional (constitución II.3): sin `AVISOS_TELEGRAM=true` no existe.
 */

export const EVENTOS_AVISO = ["nueva", "traspaso", "espera"] as const;
export type EventoAviso = (typeof EVENTOS_AVISO)[number];

export const INTERVALO_DEFECTO_MS = 20_000;
export const HORAS_NUEVA_DEFECTO = 12;
export const TELEGRAM_API_DEFECTO = "https://api.telegram.org";

export type ProblemaAvisos =
  /** Falta `TELEGRAM_BOT_TOKEN` o no tiene la forma `<id>:<secreto>`. */
  | "sin_token"
  /** Falta `TELEGRAM_CHAT_ID`. */
  | "sin_chat"
  /** `TELEGRAM_API_BASE_URL` no es una URL http(s). */
  | "url";

export type ConfigAvisos =
  | {
      activo: true;
      token: string;
      chatId: string;
      apiBase: string;
      eventos: ReadonlySet<EventoAviso>;
      horasNueva: number;
      intervaloMs: number;
    }
  | {
      activo: false;
      /** null = la bandera está apagada: el conector no existe. */
      problema: ProblemaAvisos | null;
    };

type Entorno = Record<string, string | undefined>;

/** La bandera, aparte: es lo único que se mira para decidir si se menciona. */
export function avisosEncendidos(env: Entorno = process.env): boolean {
  return (env.AVISOS_TELEGRAM ?? "").trim().toLowerCase() === "true";
}

/** Un token de bot es `<número>:<secreto>`; lo demás es un pegado a medias. */
const FORMA_TOKEN = /^\d+:[A-Za-z0-9_-]{20,}$/;

function entero(raw: string | undefined, defecto: number, minimo: number): number {
  const limpio = (raw ?? "").trim();
  if (!limpio) return defecto;
  const n = Number(limpio);
  return Number.isInteger(n) && n >= minimo ? n : defecto;
}

/** Los eventos pedidos; vacío o todo desconocido = los tres. */
export function leerEventos(raw: string | undefined): ReadonlySet<EventoAviso> {
  const pedidos = (raw ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter((s): s is EventoAviso => (EVENTOS_AVISO as readonly string[]).includes(s));
  return new Set(pedidos.length ? pedidos : EVENTOS_AVISO);
}

/** Pura sobre el entorno que recibe: la usan el arranque, el barrido y `pnpm doctor`. */
export function leerConfigAvisos(env: Entorno = process.env): ConfigAvisos {
  if (!avisosEncendidos(env)) return { activo: false, problema: null };

  const token = (env.TELEGRAM_BOT_TOKEN ?? "").trim();
  if (!FORMA_TOKEN.test(token)) return { activo: false, problema: "sin_token" };

  const chatId = (env.TELEGRAM_CHAT_ID ?? "").trim();
  if (!chatId) return { activo: false, problema: "sin_chat" };

  const rawBase = (env.TELEGRAM_API_BASE_URL ?? "").trim() || TELEGRAM_API_DEFECTO;
  let apiBase: string;
  try {
    const url = new URL(rawBase);
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("protocolo");
    apiBase = url.toString().replace(/\/+$/, "");
  } catch {
    return { activo: false, problema: "url" };
  }

  return {
    activo: true,
    token,
    chatId,
    apiBase,
    eventos: leerEventos(env.AVISOS_TELEGRAM_EVENTOS),
    horasNueva: entero(env.AVISOS_TELEGRAM_HORAS_NUEVA, HORAS_NUEVA_DEFECTO, 1),
    // 0 apaga el barrido periódico (los guiones lo conducen a mano), como la red de seguridad.
    intervaloMs: entero(env.AVISOS_TELEGRAM_MS, INTERVALO_DEFECTO_MS, 0),
  };
}

/** Lo que el arranque y `pnpm doctor` dicen de cada problema, y cómo se arregla. */
export const PROBLEMA_AVISOS: Record<ProblemaAvisos, { detalle: string; arreglo: string }> = {
  sin_token: {
    detalle: "AVISOS_TELEGRAM=true pero TELEGRAM_BOT_TOKEN falta o no tiene la forma <id>:<secreto>",
    arreglo: "crea el bot con @BotFather en Telegram y pega el token que te da en TELEGRAM_BOT_TOKEN",
  },
  sin_chat: {
    detalle: "AVISOS_TELEGRAM=true pero falta TELEGRAM_CHAT_ID",
    arreglo:
      "escríbele cualquier cosa a tu bot y abre https://api.telegram.org/bot<TOKEN>/getUpdates: el número de \"chat\":{\"id\":…} va en TELEGRAM_CHAT_ID",
  },
  url: {
    detalle: "TELEGRAM_API_BASE_URL no es una URL http(s)",
    arreglo: "bórrala (por defecto es https://api.telegram.org)",
  },
};
