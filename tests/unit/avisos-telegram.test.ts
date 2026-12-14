import { afterEach, describe, expect, it, vi } from "vitest";
import {
  EVENTOS_AVISO,
  HORAS_NUEVA_DEFECTO,
  INTERVALO_DEFECTO_MS,
  avisosEncendidos,
  leerConfigAvisos,
  leerEventos,
} from "@/server/avisos/config";
import { enviarTelegram, probarTelegram } from "@/server/avisos/telegram";
import {
  enlaceConversacion,
  quien,
  textoEspera,
  textoNueva,
  textoTraspaso,
  vistaPrevia,
} from "@/server/avisos/textos";
import {
  barridoAvisos,
  cruzoEspera,
  detenerAvisos,
  esNueva,
  iniciarAvisos,
} from "@/server/avisos/barrido";
import { checkAvisosTelegram } from "@/server/doctor/checks";

/**
 * 084 — Avisos por Telegram.
 *
 * Lo que se protege: que el conector no exista sin su bandera (II.3.1), que
 * mal configurado lo diga sin tumbar nada, que el token jamás salga en un
 * error, que un fallo de Telegram se clasifique bien (reintentar o no) y que
 * cada suceso avise una sola vez.
 */

const TOKEN = "123456789:AAH-un_token_de_prueba_largo_0123";
const ENCENDIDO = { AVISOS_TELEGRAM: "true", TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_CHAT_ID: "987654" };
const DESTINO = { apiBase: "https://api.telegram.org", token: TOKEN, chatId: "987654" };

function respuesta(status: number, cuerpo: unknown): Response {
  return new Response(JSON.stringify(cuerpo), {
    status,
    headers: { "content-type": "application/json" },
  });
}

afterEach(() => {
  detenerAvisos();
  vi.restoreAllMocks();
});

describe("leerConfigAvisos", () => {
  it("sin bandera: apagado y sin problema (el conector no existe)", () => {
    expect(leerConfigAvisos({})).toEqual({ activo: false, problema: null });
    // Con credenciales pero sin bandera, tampoco: la bandera es explícita.
    expect(leerConfigAvisos({ ...ENCENDIDO, AVISOS_TELEGRAM: "" })).toEqual({ activo: false, problema: null });
    expect(leerConfigAvisos({ ...ENCENDIDO, AVISOS_TELEGRAM: "1" })).toEqual({ activo: false, problema: null });
    expect(avisosEncendidos({ AVISOS_TELEGRAM: " TRUE " })).toBe(true);
  });

  it("con bandera y sin token, o con un token a medias: sin_token", () => {
    expect(leerConfigAvisos({ AVISOS_TELEGRAM: "true", TELEGRAM_CHAT_ID: "1" })).toEqual({
      activo: false,
      problema: "sin_token",
    });
    expect(leerConfigAvisos({ ...ENCENDIDO, TELEGRAM_BOT_TOKEN: "123456789" }).activo).toBe(false);
    expect(leerConfigAvisos({ ...ENCENDIDO, TELEGRAM_BOT_TOKEN: "abc:AAH-un_token_de_prueba_largo_0123" })).toEqual({
      activo: false,
      problema: "sin_token",
    });
  });

  it("con token y sin chat: sin_chat", () => {
    expect(leerConfigAvisos({ ...ENCENDIDO, TELEGRAM_CHAT_ID: "  " })).toEqual({ activo: false, problema: "sin_chat" });
  });

  it("una base que no es http(s): url", () => {
    expect(leerConfigAvisos({ ...ENCENDIDO, TELEGRAM_API_BASE_URL: "ftp://x" })).toEqual({ activo: false, problema: "url" });
    expect(leerConfigAvisos({ ...ENCENDIDO, TELEGRAM_API_BASE_URL: "no es url" })).toEqual({ activo: false, problema: "url" });
  });

  it("completo: activo con los valores por defecto", () => {
    const c = leerConfigAvisos({ ...ENCENDIDO, TELEGRAM_CHAT_ID: " -100123 " });
    expect(c.activo).toBe(true);
    if (!c.activo) return;
    expect(c.chatId).toBe("-100123");
    expect(c.apiBase).toBe("https://api.telegram.org");
    expect([...c.eventos]).toEqual([...EVENTOS_AVISO]);
    expect(c.horasNueva).toBe(HORAS_NUEVA_DEFECTO);
    expect(c.intervaloMs).toBe(INTERVALO_DEFECTO_MS);
  });

  it("la base del mock sin barra final, y los números que no sirven caen al defecto", () => {
    const c = leerConfigAvisos({
      ...ENCENDIDO,
      TELEGRAM_API_BASE_URL: "http://localhost:3000/api/dev/telegram-mock/",
      AVISOS_TELEGRAM_HORAS_NUEVA: "0",
      AVISOS_TELEGRAM_MS: "0",
    });
    expect(c.activo && c.apiBase).toBe("http://localhost:3000/api/dev/telegram-mock");
    expect(c.activo && c.horasNueva).toBe(HORAS_NUEVA_DEFECTO);
    // 0 sí vale para el intervalo: apaga el barrido periódico.
    expect(c.activo && c.intervaloMs).toBe(0);
  });

  it("eventos: solo los conocidos; vacío o nada conocido = los tres", () => {
    expect([...leerEventos("traspaso, ESPERA,otra")]).toEqual(["traspaso", "espera"]);
    expect([...leerEventos("")]).toEqual([...EVENTOS_AVISO]);
    expect([...leerEventos("nada,de,esto")]).toEqual([...EVENTOS_AVISO]);
  });
});

describe("enviarTelegram", () => {
  it("POST JSON a /bot<token>/sendMessage con el chat, el texto y sin vista previa", async () => {
    const fetchImpl = vi.fn(async () => respuesta(200, { ok: true, result: {} }));
    const r = await enviarTelegram("hola", DESTINO, { fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(r).toEqual({ ok: true });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`https://api.telegram.org/bot${TOKEN}/sendMessage`);
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({
      chat_id: "987654",
      text: "hola",
      link_preview_options: { is_disabled: true },
    });
  });

  it("recorta a 4096 caracteres", async () => {
    const fetchImpl = vi.fn(async () => respuesta(200, { ok: true }));
    await enviarTelegram("x".repeat(5000), DESTINO, { fetchImpl: fetchImpl as unknown as typeof fetch });
    const init = (fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(JSON.parse(String(init.body)).text).toHaveLength(4096);
  });

  it("400 (chat que no existe): no se reintenta, y el detalle no trae el token", async () => {
    const fetchImpl = async () => respuesta(400, { ok: false, error_code: 400, description: "Bad Request: chat not found" });
    const r = await enviarTelegram("hola", DESTINO, { fetchImpl });
    expect(r).toEqual({ ok: false, reintentable: false, detalle: "Telegram respondió 400: Bad Request: chat not found" });
    expect(JSON.stringify(r)).not.toContain(TOKEN);
  });

  it("401 (token revocado): no se reintenta", async () => {
    const r = await enviarTelegram("hola", DESTINO, {
      fetchImpl: async () => respuesta(401, { ok: false, description: "Unauthorized" }),
    });
    expect(r.ok === false && r.reintentable).toBe(false);
  });

  it("429 y 5xx: se reintenta", async () => {
    const r429 = await enviarTelegram("hola", DESTINO, {
      fetchImpl: async () => respuesta(429, { ok: false, description: "Too Many Requests: retry after 5", parameters: { retry_after: 5 } }),
    });
    expect(r429.ok === false && r429.reintentable).toBe(true);
    const r502 = await enviarTelegram("hola", DESTINO, {
      fetchImpl: async () => new Response("<html>bad gateway</html>", { status: 502 }),
    });
    expect(r502).toEqual({ ok: false, reintentable: true, detalle: "Telegram respondió 502" });
  });

  it("un 200 con ok:false no cuenta como enviado", async () => {
    const r = await enviarTelegram("hola", DESTINO, { fetchImpl: async () => respuesta(200, { ok: false }) });
    expect(r.ok).toBe(false);
  });

  it("sin conexión o sin respuesta a tiempo: se reintenta, y nunca lanza", async () => {
    const caida = await enviarTelegram("hola", DESTINO, {
      fetchImpl: async () => {
        throw new TypeError(`fetch failed for https://api.telegram.org/bot${TOKEN}/sendMessage`);
      },
    });
    expect(caida).toEqual({ ok: false, reintentable: true, detalle: "no se pudo conectar con Telegram" });
    expect(JSON.stringify(caida)).not.toContain(TOKEN);

    const colgada = await enviarTelegram("hola", DESTINO, {
      timeoutMs: 20,
      fetchImpl: (_url, init) =>
        new Promise((_, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        }),
    });
    expect(colgada).toEqual({ ok: false, reintentable: true, detalle: "Telegram no contestó en 0 s" });
  });
});

describe("probarTelegram", () => {
  it("getMe: devuelve el @usuario del bot", async () => {
    const fetchImpl = vi.fn(async () => respuesta(200, { ok: true, result: { username: "mi_negocio_bot" } }));
    const r = await probarTelegram(DESTINO, { fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(r).toEqual({ ok: true, bot: "mi_negocio_bot" });
    expect((fetchImpl.mock.calls[0] as unknown as [string])[0]).toBe(`https://api.telegram.org/bot${TOKEN}/getMe`);
  });
});

describe("textos", () => {
  const ana = { nombre: "Ana López", identidad: "5215512345678", canal: "whatsapp" };

  it("quién: el nombre; sin nombre, la identidad legible", () => {
    expect(quien(ana)).toBe("Ana López");
    expect(quien({ ...ana, nombre: "  " })).toBe("+5215512345678");
    expect(quien({ ...ana, nombre: null, identidad: "bsuid:US.1349" })).toBe("US.1349");
    expect(quien({ ...ana, nombre: null, identidad: "ig:17841" })).toBe("17841");
  });

  it("vista previa: recorta a 200, junta espacios y nombra el adjunto", () => {
    expect(vistaPrevia({ tipo: "text", texto: "  hola\n\n  qué tal " })).toBe("hola qué tal");
    const largo = vistaPrevia({ tipo: "text", texto: "a".repeat(500) });
    expect(largo).toHaveLength(200);
    expect(largo.endsWith("…")).toBe(true);
    expect(vistaPrevia({ tipo: "audio", texto: null })).toBe("[Audio]");
    expect(vistaPrevia({ tipo: "image", texto: "" })).toBe("[Imagen]");
    // El pie de foto se ve: es lo que escribió el cliente.
    expect(vistaPrevia({ tipo: "image", texto: "¿tienen este?" })).toBe("¿tienen este?");
  });

  it("enlace a la conversación en la Bandeja", () => {
    expect(enlaceConversacion("https://crm.ejemplo.com", "cv_abc")).toBe(
      "https://crm.ejemplo.com/inbox?conversation=cv_abc"
    );
  });

  it("nueva: cliente nuevo o que vuelve, con el canal, el mensaje y el enlace", () => {
    const t = textoNueva({ contacto: ana, mensaje: { tipo: "text", texto: "Hola, ¿precio?" }, vuelve: false, enlace: "E" });
    expect(t).toBe("💬 Cliente nuevo: Ana López (WhatsApp)\n«Hola, ¿precio?»\n\nAbrir: E");
    const v = textoNueva({ contacto: { ...ana, canal: "instagram" }, mensaje: { tipo: "audio", texto: null }, vuelve: true, enlace: "E" });
    expect(v.split("\n")[0]).toBe("💬 Ana López volvió a escribir (Instagram)");
    expect(v).toContain("«[Audio]»");
  });

  it("traspaso: el motivo con las palabras del hilo; uno desconocido no rompe", () => {
    expect(textoTraspaso({ contacto: ana, motivo: "cliente", enlace: "E" })).toContain("El cliente pidió un humano");
    expect(textoTraspaso({ contacto: ana, motivo: "sin_respuesta", enlace: "E" })).toContain("El agente no logró contestar");
    expect(textoTraspaso({ contacto: ana, motivo: "otra_cosa", enlace: "E" })).toContain(
      "El agente pasó la conversación a una persona"
    );
  });

  it("espera: los minutos", () => {
    expect(textoEspera({ contacto: ana, minutos: 16, enlace: "E" }).split("\n")[0]).toBe(
      "⏰ Ana López lleva 16 min esperando respuesta (WhatsApp)"
    );
  });
});

describe("reglas", () => {
  const h = (n: number) => new Date(Date.UTC(2026, 11, 14, n));

  it("nueva: el primer mensaje, o el primero tras N horas sin mensajes", () => {
    expect(esNueva({ createdAt: h(10), anterior: null }, 12)).toEqual({ vuelve: false });
    expect(esNueva({ createdAt: h(23), anterior: h(10) }, 12)).toEqual({ vuelve: true });
    expect(esNueva({ createdAt: h(22), anterior: h(10) }, 12)).toEqual({ vuelve: true });
    // El segundo de una ráfaga tiene al primero justo antes: no avisa otra vez.
    expect(esNueva({ createdAt: h(10), anterior: new Date(h(10).getTime() - 2000) }, 12)).toBeNull();
    expect(esNueva({ createdAt: h(21), anterior: h(10) }, 12)).toBeNull();
  });

  it("espera: avisa cuando cruza los 15 min, no antes, y nada que cruzó antes del arranque", () => {
    const desde = new Date(Date.UTC(2026, 11, 14, 10, 0));
    const min = (n: number) => new Date(desde.getTime() + n * 60_000);
    expect(cruzoEspera(desde, { ahora: min(14), noAntesDe: min(0) })).toBe(false);
    expect(cruzoEspera(desde, { ahora: min(15), noAntesDe: min(0) })).toBe(true);
    expect(cruzoEspera(desde, { ahora: min(40), noAntesDe: min(0) })).toBe(true);
    // Arrancó a los 20 min: esa espera ya se había avisado (o ya no sirve).
    expect(cruzoEspera(desde, { ahora: min(40), noAntesDe: min(20) })).toBe(false);
    // Arrancó a los 10: todavía le toca a los 15.
    expect(cruzoEspera(desde, { ahora: min(15), noAntesDe: min(10) })).toBe(true);
  });
});

describe("arranque y barrido", () => {
  it("sin bandera: no arranca ni escribe nada en el log (AC1)", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    iniciarAvisos({});
    expect(log).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it("con bandera y sin token: lo dice una vez y no arranca (AC2)", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    iniciarAvisos({ AVISOS_TELEGRAM: "true" });
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0]?.[0])).toContain("TELEGRAM_BOT_TOKEN");
  });

  it("el token no sale en el log del arranque", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    iniciarAvisos(ENCENDIDO);
    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0]?.[0])).not.toContain(TOKEN);
    expect(String(log.mock.calls[0]?.[0])).toContain("nueva, traspaso, espera");
  });

  it("apagado: el barrido no toca la base ni la red", async () => {
    const fetchImpl = vi.fn();
    const r = await barridoAvisos({ config: { activo: false, problema: null }, fetchImpl });
    expect(r).toEqual({ enviados: 0, fallidos: 0, pendientes: 0 });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("pnpm doctor", () => {
  it("sin bandera no aparece", async () => {
    expect(await checkAvisosTelegram({})).toBeNull();
  });

  it("con bandera y sin chat: ✗ con el arreglo", async () => {
    const r = await checkAvisosTelegram({ AVISOS_TELEGRAM: "true", TELEGRAM_BOT_TOKEN: TOKEN });
    expect(r?.status).toBe("fail");
    expect(r?.fix).toContain("getUpdates");
  });

  it("token válido: ✓ con el @usuario del bot, sin el token", async () => {
    const r = await checkAvisosTelegram(ENCENDIDO, {
      fetchImpl: async () => respuesta(200, { ok: true, result: { username: "mi_negocio_bot" } }),
    });
    expect(r?.status).toBe("ok");
    expect(r?.detail).toContain("@mi_negocio_bot");
    expect(JSON.stringify(r)).not.toContain(TOKEN);
  });

  it("token revocado: ✗ que pide uno nuevo", async () => {
    const r = await checkAvisosTelegram(ENCENDIDO, {
      fetchImpl: async () => respuesta(401, { ok: false, description: "Unauthorized" }),
    });
    expect(r?.status).toBe("fail");
    expect(r?.fix).toContain("@BotFather");
  });
});
