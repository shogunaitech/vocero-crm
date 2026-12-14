# E2E — 084: avisos por Telegram

Automatizado en `scripts/e2e-avisos-telegram.mjs` (`pnpm test:e2e:avisos-telegram`).

## Preparación

- App viva con la configuración estándar de la 036 (mocks de WhatsApp e IA,
  `BOT_API_KEY`, `BRAIN_DISPATCH_URL` → el cerebro falso de
  `scripts/lib/cerebro-falso.mjs`, `AGENT_COALESCE_MS=1500`), más:

  ```
  AVISOS_TELEGRAM=true
  AVISOS_TELEGRAM_MS=0            # el guion corre el barrido a mano
  TELEGRAM_BOT_TOKEN=123456:<20+ caracteres de mentira>
  TELEGRAM_CHAT_ID=4242
  TELEGRAM_API_BASE_URL=http://localhost:3260/api/dev/telegram-mock
  ```

- `DATABASE_URL` en el entorno del guion: el paso del tiempo se simula
  corriendo minutos hacia atrás en la base.
- El guion enciende el Agente y lo deja apagado al terminar.

## Casos

1. **Cliente nuevo.** Escribe tres mensajes seguidos: llega UN aviso con su
   nombre, el canal, el primer mensaje y el enlace a su conversación. Otro
   barrido no lo repite.
2. **Traspaso.** Pide un asesor y el agente traspasa: aviso con el motivo
   («El cliente pidió un humano»). Su mensaje no cuenta como conversación
   nueva.
3. **Espera.** A los pocos segundos no avisa; pasados 15 min sin respuesta
   avisa una vez, con los minutos y el enlace.
4. **El equipo contesta.** La pausa por respuesta manual (`manual_reply`) no
   avisa de traspaso: lo hizo el propio equipo.
5. **Vuelve tras horas.** Tras 13 h sin mensajes, «volvió a escribir» con el
   mensaje nuevo.
6. **Telegram falla.** Con el mock respondiendo 500, la ingesta sigue, el
   barrido no lanza y cuenta el fallo; cuando vuelve, el aviso sale.
7. **Conversación de prueba.** `is_test` no avisa.

## Apagado

Sin `AVISOS_TELEGRAM=true` el barrido no arranca ni escribe en el log; lo
cubren las pruebas unitarias (`tests/unit/avisos-telegram.test.ts`).
