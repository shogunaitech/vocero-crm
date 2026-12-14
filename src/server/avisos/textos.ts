/**
 * 084 · D4 — Lo que dice cada aviso. Puro, para probarlo sin base ni red.
 * Texto plano: sin parse_mode no hay nada que escapar en lo que escribe el
 * cliente.
 */
import { CHANNEL_LABEL, isChannel } from "@/lib/channels";
import { HANDOFF_LABELS } from "@/lib/eventos-hilo";
import { mediaLabel } from "@/components/inbox/helpers";

export const MAX_VISTA_PREVIA = 200;

export type ContactoAviso = {
  nombre: string | null;
  /** `wa_identity`: el teléfono, `bsuid:…` o `ig:…`. */
  identidad: string;
  canal: string;
};

/** «Ana López», o la identidad sin prefijo técnico si no hay nombre. */
export function quien(c: ContactoAviso): string {
  const nombre = c.nombre?.trim();
  if (nombre) return nombre;
  const id = c.identidad.replace(/^(bsuid|ig|fb|tt|tiktok|messenger):/i, "");
  return /^\d{8,}$/.test(id) ? `+${id}` : id || "Un cliente";
}

function canal(c: ContactoAviso): string {
  return isChannel(c.canal) ? CHANNEL_LABEL[c.canal] : c.canal;
}

/** El mensaje recortado, o la etiqueta del adjunto («Audio»). */
export function vistaPrevia(m: { tipo: string; texto: string | null }): string {
  const texto = (m.texto ?? "").replace(/\s+/g, " ").trim();
  if (texto) {
    return texto.length > MAX_VISTA_PREVIA ? `${texto.slice(0, MAX_VISTA_PREVIA - 1)}…` : texto;
  }
  return `[${m.tipo === "text" ? "Mensaje vacío" : mediaLabel(m.tipo)}]`;
}

/** `/inbox?conversation=<id>` sobre la URL pública del CRM (056 · AC4). */
export function enlaceConversacion(appBaseUrl: string, conversationId: string): string {
  const url = new URL("/inbox", appBaseUrl);
  url.searchParams.set("conversation", conversationId);
  return url.toString();
}

export function textoNueva(a: {
  contacto: ContactoAviso;
  mensaje: { tipo: string; texto: string | null };
  /** true: ya habían hablado antes (vuelve tras horas de silencio). */
  vuelve: boolean;
  enlace: string;
}): string {
  const encabezado = a.vuelve
    ? `💬 ${quien(a.contacto)} volvió a escribir (${canal(a.contacto)})`
    : `💬 Cliente nuevo: ${quien(a.contacto)} (${canal(a.contacto)})`;
  return [encabezado, `«${vistaPrevia(a.mensaje)}»`, "", `Abrir: ${a.enlace}`].join("\n");
}

export function textoTraspaso(a: {
  contacto: ContactoAviso;
  motivo: string | null;
  enlace: string;
}): string {
  const motivo = (a.motivo && HANDOFF_LABELS[a.motivo]) || "El agente pasó la conversación a una persona";
  return [
    `🙋 ${quien(a.contacto)} necesita a una persona (${canal(a.contacto)})`,
    motivo,
    "",
    `Abrir: ${a.enlace}`,
  ].join("\n");
}

export function textoEspera(a: {
  contacto: ContactoAviso;
  minutos: number;
  enlace: string;
}): string {
  return [
    `⏰ ${quien(a.contacto)} lleva ${a.minutos} min esperando respuesta (${canal(a.contacto)})`,
    "",
    `Abrir: ${a.enlace}`,
  ].join("\n");
}
