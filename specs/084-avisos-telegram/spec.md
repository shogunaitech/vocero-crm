# 084 — Avisos por Telegram

**Feature Branch**: `084-avisos-telegram`

**Created**: 2026-12-14

**Status**: Especificada antes de escribir código.

**Input**: el dueño quiere enterarse en el teléfono cuando un cliente le escribe
al bot, aunque Vocero esté cerrado. Hoy los avisos (045, 056, 077) viven en el
navegador: con la pestaña cerrada, o en Android con el navegador congelado, no
llega nada (056 · D4).

**Carril**: conector opcional (constitución II.3). Sin tabla, sin migración.

## Problema

Vocero solo avisa mientras está abierto. El dueño que deja trabajar al agente y
se va a hacer otra cosa no se entera de:

1. que entró un cliente nuevo;
2. que el agente pasó una conversación a una persona;
3. que un cliente lleva 15 minutos esperando a esa persona.

## Decisiones

**D1 — Telegram, como conector opcional y apagado.** Se enciende con
`AVISOS_TELEGRAM=true` más `TELEGRAM_BOT_TOKEN` y `TELEGRAM_CHAT_ID` (el bot y
el chat del propio negocio). Sin la bandera, el conector no existe: no arranca,
no se menciona en `pnpm doctor` ni en el log. Con la bandera y sin credenciales,
el arranque y `pnpm doctor` lo dicen, y el CRM sigue igual.

Telegram y no WhatsApp: el número del negocio solo puede escribirle al dueño
libremente dentro de las 24 h de un mensaje suyo; fuera de eso hace falta una
plantilla aprobada y cada aviso se cobra. Telegram es gratis, llega con la app
cerrada y no pone en juego el número del negocio.

**D2 — Un barrido en el servidor, no ganchos en el núcleo.** Cada
`AVISOS_TELEGRAM_MS` (20 s por defecto) un barrido lee la base y avisa. No se
toca la ingesta, el despacho ni el traspaso: si Telegram falla o tarda, nada del
núcleo lo espera (II.3.3). Es in-process, como el worker y la red de seguridad.

**D3 — Qué avisa.** `AVISOS_TELEGRAM_EVENTOS` elige (por defecto los tres):

- **`nueva`** — Un mensaje del cliente que abre conversación: el primero de
  esa conversación, o el primero después de `AVISOS_TELEGRAM_HORAS_NUEVA`
  horas (12 por defecto) sin ningún mensaje en ella. Una ráfaga avisa una vez.
- **`traspaso`** — La conversación pasó a una persona (`handoff_at`), salvo
  `manual_reply`: ese traspaso lo hizo el propio equipo al contestar.
- **`espera`** — El cliente cruzó los 15 min esperando a una persona, con la
  misma regla que el cintillo (077, `esperaDesdeSql`).

Nunca avisa de conversaciones de prueba (`is_test`).

**D4 — Qué dice.** Texto plano, sin formato que escapar:

- quién (el nombre del contacto, o su identidad si no hay nombre) y el canal;
- el mensaje recortado a 200 caracteres o la etiqueta del adjunto («Audio»);
- en un traspaso, el motivo con las palabras del hilo (`HANDOFF_LABELS`);
- el enlace `APP_BASE_URL/inbox?conversation=<id>` (056 · AC4).

**D5 — Una vez, sin tabla.** Lo avisado se recuerda en memoria con una llave
por suceso (`nueva:<mensaje>`, `traspaso:<conversación>:<hora>`,
`espera:<conversación>:<desde>`). Un aviso que Telegram no aceptó no se anota y
se reintenta en el siguiente barrido. Solo se mira la última hora, y nada
anterior al arranque del proceso: un reinicio no repite lo que ya se avisó (a
cambio, lo que ocurra con el proceso caído no avisa). Una sola réplica, como el
resto de los barridos.

**D6 — Adaptador propio.** `server/avisos/telegram.ts` es el único que sabe de
Telegram (`sendMessage`, JSON, `link_preview_options.is_disabled`). El token
no llega a ningún log: los errores dicen el código y la `description` de
Telegram. `TELEGRAM_API_BASE_URL` apunta el adaptador al mock en pruebas.

## Criterios de aceptación

- **AC1.** Sin `AVISOS_TELEGRAM`, no hay barrido, ni línea en el arranque, ni
  sección en `pnpm doctor`.
- **AC2.** Con la bandera y sin token o chat, el arranque y `pnpm doctor` dicen
  qué falta, y el CRM funciona igual.
- **AC3.** Un cliente nuevo escribe tres mensajes seguidos: llega UN aviso
  `nueva` con su nombre, el texto del primero y el enlace a la conversación.
- **AC4.** El agente pide traspaso (`POST /api/bot/handoff`): llega un aviso con
  el motivo. Una persona contesta desde la Bandeja: no llega aviso de traspaso.
- **AC5.** Un cliente con traspaso abierto pasa de 15 min sin respuesta: llega
  un aviso `espera`, una sola vez por espera.
- **AC6.** Telegram responde error o no contesta: el barrido no lanza, nada del
  núcleo se detiene y el aviso se reintenta.
- **AC7.** Una conversación del Laboratorio no avisa nunca.

## Qué NO se hace y por qué

- **Avisos por WhatsApp**: ver D1.
- **Guardar el token en la base desde Ajustes**: exigiría una pantalla nueva. El
  token vive en las variables del despliegue, como `BOT_API_KEY` y la llave de
  OpenRouter de respaldo; Coolify las guarda cifradas.
- **Contestar desde Telegram**: el aviso lleva el enlace; se contesta en Vocero.

## Constitution Check

| Principio | Cómo se cumple |
|---|---|
| I · Seguridad | El token no sale del servidor ni llega a los logs. El aviso lleva lo mismo que la Bandeja enseña |
| II.3 · Conector opcional | Apagado por defecto (D1), adaptador propio (D6), el CRM completo sin él (D2), credenciales del propio negocio, pruebas con la bandera apagada y encendida y mock con camino infeliz |
| III · Multi-tenancy | Las subconsultas van por `organization_id` (`message_org_conv_idx`), como la red de seguridad |
| IV · Idempotencia | Una llave por suceso (D5) |
| Sandbox | `is_test` nunca avisa (AC7) |
