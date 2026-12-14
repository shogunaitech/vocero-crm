/**
 * 084 — Estado en memoria del mock de la Bot API de Telegram (solo dev/test).
 * En globalThis, como el wa-mock: Next recarga módulos en dev.
 *
 * `fallar` es el camino infeliz (constitución II.3.5): con un código, cada
 * llamada responde ese error como lo haría Telegram, y no se anota.
 */

export type EnvioTelegram = {
  n: number;
  metodo: string;
  chatId: string | null;
  texto: string | null;
  at: string;
};

type Estado = { enviados: EnvioTelegram[]; fallar: number | null; n: number };

const globalForMock = globalThis as unknown as { __voceroTelegramMock?: Estado };

export function estadoTelegramMock(): Estado {
  globalForMock.__voceroTelegramMock ??= { enviados: [], fallar: null, n: 0 };
  return globalForMock.__voceroTelegramMock;
}

export function reiniciarTelegramMock(): void {
  const e = estadoTelegramMock();
  e.enviados = [];
  e.fallar = null;
  e.n = 0;
}
