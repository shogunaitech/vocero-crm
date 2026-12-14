import { and, asc, eq, gt, isNotNull, ne, or, isNull, sql } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { getEnv } from "@/lib/env";
import { UMBRAL_AVISO_MIN } from "@/lib/esperando";
import { aFecha, esperaConVentana, esperaDesdeSql } from "@/server/inbox/esperando";
import { leerConfigAvisos, PROBLEMA_AVISOS, type ConfigAvisos } from "@/server/avisos/config";
import { enviarTelegram } from "@/server/avisos/telegram";
import {
  enlaceConversacion,
  textoEspera,
  textoNueva,
  textoTraspaso,
  type ContactoAviso,
} from "@/server/avisos/textos";
import type { Channel } from "@/lib/channels";

/**
 * 084 — El barrido de los avisos por Telegram (D2).
 *
 * Cada `AVISOS_TELEGRAM_MS` lee la base y le avisa al dueño de tres cosas: un
 * cliente que abre conversación, una conversación que pasó a una persona y un
 * cliente que cruzó los 15 min esperando. No toca la ingesta ni el despacho:
 * si Telegram falla, lo único que se pierde es el aviso, y se reintenta.
 *
 * Una vez por suceso (D5), sin tabla: lo avisado se anota en memoria con una
 * llave por suceso, y solo se mira lo ocurrido desde el arranque y dentro de
 * la última hora. In-process y en globalThis, como la red de seguridad.
 */

/** Lo más viejo que se mira. Más allá, un aviso ya no sirve. */
export const VENTANA_AVISOS_MS = 60 * 60_000;
/** Las llaves avisadas se olvidan pasado esto (el doble de la ventana). */
const OLVIDO_MS = 2 * VENTANA_AVISOS_MS;
/** Tope por barrido: una avalancha no se convierte en cien mensajes de golpe. */
const MAX_POR_BARRIDO = 20;
/** Un fallo de Telegram se registra en el log como mucho una vez por minuto. */
const SILENCIO_ERRORES_MS = 60_000;

type Estado = {
  timer: NodeJS.Timeout | null;
  corriendo: boolean;
  arranque: Date;
  avisados: Map<string, number>;
  ultimoError: number;
};

const globalForAvisos = globalThis as unknown as { __voceroAvisosTelegram?: Estado };

function estado(): Estado {
  globalForAvisos.__voceroAvisosTelegram ??= {
    timer: null,
    corriendo: false,
    arranque: new Date(),
    avisados: new Map(),
    ultimoError: 0,
  };
  return globalForAvisos.__voceroAvisosTelegram;
}

/**
 * Arranca el barrido (idempotente). Sin la bandera no hace nada ni dice nada
 * (AC1); con la bandera mal configurada lo dice una vez (AC2).
 */
export function iniciarAvisos(env: Record<string, string | undefined> = process.env): void {
  const config = leerConfigAvisos(env);
  if (!config.activo) {
    if (config.problema) {
      const p = PROBLEMA_AVISOS[config.problema];
      console.error(`[boot] avisos por Telegram INACTIVOS: ${p.detalle}. Arreglo: ${p.arreglo}.`);
    }
    return;
  }
  const e = estado();
  if (e.timer) return;
  e.arranque = new Date();
  const eventos = [...config.eventos].join(", ");
  if (config.intervaloMs <= 0) {
    console.log(`[boot] avisos por Telegram activos (${eventos}), sin barrido periódico`);
    return;
  }
  e.timer = setInterval(() => void barridoAvisos(), config.intervaloMs);
  e.timer.unref?.();
  console.log(`[boot] avisos por Telegram activos (${eventos}) cada ${Math.round(config.intervaloMs / 1000)} s`);
}

export function detenerAvisos(): void {
  const e = estado();
  if (e.timer) clearInterval(e.timer);
  e.timer = null;
}

/** Solo para pruebas: olvidar lo avisado y fijar el arranque. */
export function reiniciarAvisos(arranque: Date = new Date(0)): void {
  const e = estado();
  e.avisados.clear();
  e.arranque = arranque;
  e.ultimoError = 0;
}

/** Solo para pruebas: mover el arranque sin olvidar lo avisado. */
export function fijarArranque(arranque: Date): void {
  estado().arranque = arranque;
}

export type AvisoPendiente = { llave: string; texto: string };

export type ResumenAvisos = { enviados: number; fallidos: number; pendientes: number };

// ---------------------------------------------------------------------------
// Reglas puras (D3): qué suceso merece aviso. Sin base, para probarlas.
// ---------------------------------------------------------------------------

/**
 * `nueva`: el primer mensaje de la conversación, o el primero después de
 * `horas` sin ningún mensaje. Devuelve si «vuelve» (ya habían hablado) o null.
 */
export function esNueva(
  m: { createdAt: Date; anterior: Date | null },
  horas: number
): { vuelve: boolean } | null {
  if (!m.anterior) return { vuelve: false };
  return m.createdAt.getTime() - m.anterior.getTime() >= horas * 3_600_000 ? { vuelve: true } : null;
}

/** `espera`: cruzó el umbral después de `desde` (arranque o ventana) y antes de `ahora`. */
export function cruzoEspera(
  esperaDesde: Date,
  opts: { ahora: Date; noAntesDe: Date; umbralMin?: number }
): boolean {
  const cruce = esperaDesde.getTime() + (opts.umbralMin ?? UMBRAL_AVISO_MIN) * 60_000;
  return cruce <= opts.ahora.getTime() && cruce > opts.noAntesDe.getTime();
}

// ---------------------------------------------------------------------------
// Lectura de la base
// ---------------------------------------------------------------------------

function contactoDe(f: { nombre: string; identidad: string; canal: string }): ContactoAviso {
  return { nombre: f.nombre, identidad: f.identidad, canal: f.canal };
}

const columnasContacto = () => ({
  nombre: schema.contact.name,
  identidad: schema.contact.waIdentity,
});

/** Mensajes del cliente recientes con la hora del mensaje anterior de su conversación. */
async function leerNuevas(desde: Date, config: Extract<ConfigAvisos, { activo: true }>, enlace: (id: string) => string) {
  const c = schema.conversation;
  const m = schema.message;
  const filas = await getDb()
    .select({
      id: m.id,
      tipo: m.type,
      texto: m.text,
      createdAt: m.createdAt,
      conversationId: c.id,
      canal: c.channel,
      ...columnasContacto(),
      // La base compara en microsegundos; aquí vuelve en ISO, como `esperaDesdeSql`.
      anterior: sql<string | null>`(
        select to_char(max(p.created_at), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') from message p
        where p.organization_id = ${c.organizationId}
          and p.conversation_id = ${c.id}
          and p.created_at < ${m.createdAt}
      )`,
    })
    .from(c)
    .innerJoin(schema.contact, eq(schema.contact.id, c.contactId))
    .innerJoin(
      m,
      and(
        eq(m.organizationId, c.organizationId),
        eq(m.conversationId, c.id),
        eq(m.direction, "in"),
        gt(m.createdAt, desde)
      )
    )
    // `updated_at` cambia al entrar cada mensaje; `last_inbound_at` es la hora
    // de Meta y puede ser vieja si el webhook llegó tarde.
    .where(and(eq(c.isTest, false), gt(c.updatedAt, desde)))
    .orderBy(asc(m.createdAt))
    .limit(200);

  const avisos: AvisoPendiente[] = [];
  for (const f of filas) {
    const nueva = esNueva({ createdAt: f.createdAt, anterior: aFecha(f.anterior) }, config.horasNueva);
    if (!nueva) continue;
    avisos.push({
      llave: `nueva:${f.id}`,
      texto: textoNueva({
        contacto: contactoDe(f),
        mensaje: { tipo: f.tipo, texto: f.texto },
        vuelve: nueva.vuelve,
        enlace: enlace(f.conversationId),
      }),
    });
  }
  return avisos;
}

/** Traspasos a una persona recientes, salvo los que hizo el propio equipo al contestar. */
async function leerTraspasos(desde: Date, enlace: (id: string) => string) {
  const c = schema.conversation;
  const filas = await getDb()
    .select({
      conversationId: c.id,
      canal: c.channel,
      handoffAt: c.handoffAt,
      motivo: c.handoffReason,
      ...columnasContacto(),
    })
    .from(c)
    .innerJoin(schema.contact, eq(schema.contact.id, c.contactId))
    .where(
      and(
        eq(c.isTest, false),
        isNotNull(c.handoffAt),
        gt(c.handoffAt, desde),
        or(isNull(c.handoffReason), ne(c.handoffReason, "manual_reply"))
      )
    )
    .limit(200);

  return filas.flatMap((f): AvisoPendiente[] =>
    f.handoffAt
      ? [
          {
            llave: `traspaso:${f.conversationId}:${f.handoffAt.toISOString()}`,
            texto: textoTraspaso({ contacto: contactoDe(f), motivo: f.motivo, enlace: enlace(f.conversationId) }),
          },
        ]
      : []
  );
}

/** Clientes que acaban de cruzar los 15 min esperando a una persona (077). */
async function leerEsperas(ahora: Date, noAntesDe: Date, enlace: (id: string) => string) {
  const c = schema.conversation;
  const filas = await getDb()
    .select({
      conversationId: c.id,
      canal: c.channel,
      lastInboundAt: c.lastInboundAt,
      esperaDesde: esperaDesdeSql({ ahora }),
      ...columnasContacto(),
    })
    .from(c)
    .innerJoin(schema.contact, eq(schema.contact.id, c.contactId))
    // El `case` de `esperaDesdeSql` ya corta; esto solo evita evaluarlo de más.
    .where(and(eq(c.isTest, false), or(isNotNull(c.handoffAt), eq(c.aiEnabled, false))))
    .limit(500);

  const avisos: AvisoPendiente[] = [];
  for (const f of filas) {
    const desde = aFecha(f.esperaDesde);
    if (!desde) continue;
    // La ventana del canal sigue abierta: si no, ya no se le puede contestar.
    if (!esperaConVentana({ channel: f.canal as Channel, lastInboundAt: f.lastInboundAt }, desde, { ahora })) continue;
    if (!cruzoEspera(desde, { ahora, noAntesDe })) continue;
    avisos.push({
      llave: `espera:${f.conversationId}:${desde.toISOString()}`,
      texto: textoEspera({
        contacto: contactoDe(f),
        minutos: Math.floor((ahora.getTime() - desde.getTime()) / 60_000),
        enlace: enlace(f.conversationId),
      }),
    });
  }
  return avisos;
}

// ---------------------------------------------------------------------------
// El barrido
// ---------------------------------------------------------------------------

/**
 * Una pasada: lee, descarta lo ya avisado y manda lo demás. Nunca lanza.
 * `config` y `fetchImpl` se inyectan en las pruebas.
 */
export async function barridoAvisos(
  opciones: {
    ahora?: Date;
    config?: ConfigAvisos;
    fetchImpl?: typeof fetch;
  } = {}
): Promise<ResumenAvisos> {
  const resumen: ResumenAvisos = { enviados: 0, fallidos: 0, pendientes: 0 };
  const config = opciones.config ?? leerConfigAvisos();
  if (!config.activo) return resumen;

  const e = estado();
  if (e.corriendo) return resumen;
  e.corriendo = true;
  const ahora = opciones.ahora ?? new Date();
  try {
    for (const [llave, cuando] of e.avisados) {
      if (ahora.getTime() - cuando > OLVIDO_MS) e.avisados.delete(llave);
    }
    const noAntesDe = new Date(Math.max(e.arranque.getTime(), ahora.getTime() - VENTANA_AVISOS_MS));
    const base = getEnv().APP_BASE_URL;
    const enlace = (id: string) => enlaceConversacion(base, id);

    const pendientes: AvisoPendiente[] = [
      ...(config.eventos.has("nueva") ? await leerNuevas(noAntesDe, config, enlace) : []),
      ...(config.eventos.has("traspaso") ? await leerTraspasos(noAntesDe, enlace) : []),
      ...(config.eventos.has("espera") ? await leerEsperas(ahora, noAntesDe, enlace) : []),
    ].filter((a) => !e.avisados.has(a.llave));
    resumen.pendientes = pendientes.length;

    for (const aviso of pendientes.slice(0, MAX_POR_BARRIDO)) {
      const r = await enviarTelegram(aviso.texto, config, { fetchImpl: opciones.fetchImpl });
      if (r.ok) {
        e.avisados.set(aviso.llave, ahora.getTime());
        resumen.enviados++;
        continue;
      }
      resumen.fallidos++;
      // Sin remedio (token revocado, chat que no existe): no se insiste con
      // ESTE aviso, pero se dice. Con remedio: se reintenta en el siguiente.
      if (!r.reintentable) e.avisados.set(aviso.llave, ahora.getTime());
      if (ahora.getTime() - e.ultimoError >= SILENCIO_ERRORES_MS) {
        e.ultimoError = ahora.getTime();
        // Al log solo el tipo de aviso y el error: ni el texto ni el teléfono.
        console.error(
          `[avisos] Telegram no aceptó un aviso «${aviso.llave.split(":")[0]}»: ${r.detalle}${r.reintentable ? " (se reintenta)" : ""}`
        );
      }
      // Si Telegram está caído, el resto de la tanda fallaría igual.
      if (r.reintentable) break;
    }
  } catch (err) {
    console.error("[avisos] el barrido falló:", err instanceof Error ? err.message : "error desconocido");
  } finally {
    e.corriendo = false;
  }
  return resumen;
}
