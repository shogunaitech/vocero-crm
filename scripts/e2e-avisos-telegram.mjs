/**
 * Self-test E2E de comportamiento — 084: avisos por Telegram.
 *
 * Conduce la app real con el wa-mock, hace de CEREBRO con el cerebro falso
 * compartido (`scripts/lib/cerebro-falso.mjs`) y lee lo que el CRM le mandó al
 * mock de Telegram (`/api/dev/telegram-mock`). El barrido se corre a mano
 * (`/api/dev/avisos-telegram`, con `AVISOS_TELEGRAM_MS=0`) y el paso del
 * tiempo se simula moviendo minutos en la base.
 *
 *   1. Cliente nuevo que escribe tres veces seguidas: UN aviso «nueva», con su
 *      nombre, el primer mensaje y el enlace a su conversación. Otro barrido no
 *      lo repite.
 *   2. Pide un asesor y el agente traspasa: aviso con el motivo.
 *   3. Pasa de 15 min esperando a la persona: aviso «espera», una sola vez.
 *   4. El equipo contesta desde la Bandeja (traspaso `manual_reply`): no avisa.
 *   5. Vuelve a escribir tras 13 h de silencio: «volvió a escribir».
 *   6. Telegram falla (500): el barrido no lanza y el aviso sale cuando vuelve.
 *   7. Una conversación de prueba (`is_test`) no avisa.
 *
 * Uso: la configuración estándar de la 036 (ver `scripts/lib/cerebro-falso.mjs`)
 * más
 *   AVISOS_TELEGRAM=true  AVISOS_TELEGRAM_MS=0  TELEGRAM_CHAT_ID=4242
 *   TELEGRAM_BOT_TOKEN=123456:<20+ caracteres>
 *   TELEGRAM_API_BASE_URL=http://localhost:3260/api/dev/telegram-mock
 *
 *   node --env-file=.env scripts/e2e-avisos-telegram.mjs
 *   (o `pnpm test:e2e:avisos-telegram`)
 *
 * Sale con código 1 si algún check falla. Guion: tests/e2e/us-avisos-telegram.md.
 */
import postgres from "postgres";
import { apagarAgente, encenderAgente, levantarCerebroFalso, urlDelDespacho } from "./lib/cerebro-falso.mjs";

const BASE = process.env.APP_BASE_URL ?? "http://localhost:3000";
const BOT_KEY = process.env.BOT_API_KEY ?? "";
const COALESCE = Number(process.env.AGENT_COALESCE_MS ?? 6000);
const CHAT = process.env.TELEGRAM_CHAT_ID ?? "";
const PN = "PN-E2E-1";
const RUN = Date.now().toString(36);
const DIGITOS = String(Date.now() % 1_000_000).padStart(6, "0");
const telefono = (n) => `52166${DIGITOS}${String(n).padStart(2, "0")}`;
const TRAS_LA_VENTANA = COALESCE + 4000;

if (!process.env.DATABASE_URL) {
  console.error("Falta DATABASE_URL: este guion mueve minutos en la base.");
  process.exit(2);
}
if (process.env.AVISOS_TELEGRAM !== "true" || process.env.AVISOS_TELEGRAM_MS !== "0") {
  console.error("Arranca la app (y este guion) con AVISOS_TELEGRAM=true y AVISOS_TELEGRAM_MS=0.");
  process.exit(2);
}
const sql = postgres(process.env.DATABASE_URL, { max: 2, onnotice: () => {} });

let cookie = "";
let failures = 0;
let checks = 0;

function ok(name, cond, extra = "") {
  checks++;
  if (cond) console.log(`  OK  ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${extra ? ` — ${extra}` : ""}`);
  }
}

async function api(path, opts = {}) {
  const res = await fetch(`${BASE}${path}`, {
    ...opts,
    headers: {
      "content-type": "application/json",
      origin: BASE,
      ...(cookie ? { cookie } : {}),
      ...(opts.headers ?? {}),
    },
  });
  const setCookie = res.headers.getSetCookie?.() ?? [];
  if (setCookie.length) cookie = setCookie.map((c) => c.split(";")[0]).join("; ");
  const texto = await res.text();
  let json = null;
  try {
    json = texto ? JSON.parse(texto) : null;
  } catch {}
  return { res, json, texto };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function hasta(cond, ms = 15000, paso = 200) {
  const fin = Date.now() + ms;
  for (;;) {
    const v = await cond();
    if (v) return v;
    if (Date.now() > fin) return null;
    await sleep(paso);
  }
}

let nMensaje = 0;
let nCliente = 0;
function cliente(nombre) {
  const from = telefono(++nCliente);
  const name = `Aviso ${nombre} ${RUN}`;
  return {
    name,
    manda: (text) => {
      nMensaje++;
      return api("/api/dev/wa-mock/inbound", {
        method: "POST",
        body: JSON.stringify({ phoneNumberId: PN, from, name, text, waMessageId: `wamid.avisos.${RUN}.${nMensaje}` }),
      });
    },
  };
}

const conversaciones = async () => (await api("/api/conversations")).json?.conversations ?? [];
const convDe = (name) => hasta(async () => (await conversaciones()).find((c) => c.contact.name === name));
const convPorId = async (id) => (await conversaciones()).find((c) => c.id === id) ?? null;
const entrantesDe = async (id) =>
  ((await api(`/api/conversations/${id}/messages`)).json?.messages ?? []).filter((m) => m.direction === "in");

/** Lo que llegó al mock de Telegram. */
const enviados = async () => (await api("/api/dev/telegram-mock/enviados")).json?.enviados ?? [];
const avisosDe = async (nombre) => (await enviados()).filter((e) => e.texto?.includes(nombre));
const limpiarTelegram = () => api("/api/dev/telegram-mock/enviados", { method: "DELETE" });
const fallarTelegram = (status) =>
  api("/api/dev/telegram-mock/fallar", { method: "POST", body: JSON.stringify({ status }) });

/** Un barrido de los avisos. */
async function barrer(params = "") {
  const r = await api(`/api/dev/avisos-telegram${params ? `?${params}` : ""}`, { method: "POST" });
  return r.json ?? { error: r.texto };
}

/** «Pasaron N minutos»: todo lo de la conversación, hacia atrás, sin cambiar su orden. */
async function envejecer(id, minutos) {
  await sql`update conversation set
      last_inbound_at = last_inbound_at - make_interval(mins => ${minutos}),
      last_message_at = last_message_at - make_interval(mins => ${minutos}),
      handoff_at = handoff_at - make_interval(mins => ${minutos}),
      last_team_out_at = last_team_out_at - make_interval(mins => ${minutos})
    where id = ${id}`;
  await sql`update message set created_at = created_at - make_interval(mins => ${minutos})
    where conversation_id = ${id}`;
}

const ids = {};

// ---------------------------------------------------------------------------

async function main() {
  const cerebro = await levantarCerebroFalso({
    base: BASE,
    botKey: BOT_KEY,
    url: urlDelDespacho(),
    responder: "todas",
    pensarPorElCrm: false,
  });
  try {
    await preparar();
    await clienteNuevo();
    await traspaso();
    await espera();
    await contestaElEquipo();
    await vuelveTrasHoras();
    await telegramFalla();
    await conversacionDePrueba();
  } catch (err) {
    ok("guion", false, `Error conduciendo el guion: ${err instanceof Error ? err.stack : err}`);
  } finally {
    await fallarTelegram(null).catch(() => {});
    if (cookie) await apagarAgente(api).catch(() => {});
    await cerebro.apagar().catch(() => {});
    await sql.end();
  }
  console.log(`\n${checks - failures}/${checks} checks en verde`);
  process.exit(failures > 0 ? 1 : 0);
}

async function preparar() {
  console.log("== Setup ==");
  const email = "e2e@vocero.test";
  const password = "password-e2e-123";
  let su = await api("/api/auth/sign-up/email", {
    method: "POST",
    body: JSON.stringify({ email, password, name: "Operador E2E" }),
  });
  if (!su.res.ok) {
    su = await api("/api/auth/sign-in/email", { method: "POST", body: JSON.stringify({ email, password }) });
  }
  ok("registro o login del operador", su.res.ok, su.texto);
  const conn = await api("/api/settings/whatsapp", {
    method: "PUT",
    body: JSON.stringify({ wabaId: "WABA-E2E", phoneNumberId: PN, token: "tok-e2e" }),
  });
  ok("conexión de WhatsApp guardada (wa-mock)", conn.res.ok, conn.texto);
  const enc = await encenderAgente(api);
  ok("el interruptor del Agente se enciende (cerebro falso sano)", enc.res.ok, `${enc.res.status} ${enc.texto}`);
  await limpiarTelegram();
  const r = await barrer("olvidar=1");
  ok("el barrido de avisos responde (mocks activos, bandera encendida)", typeof r.enviados === "number", JSON.stringify(r));
  // Lo que otros guiones dejaron en la base ya se avisó o no importa: empezar limpio.
  await limpiarTelegram();
}

async function clienteNuevo() {
  console.log("\n== 1 · Cliente nuevo que escribe tres veces seguidas ==");
  const lu = cliente("Lucía");
  ids.luCliente = lu;
  await lu.manda("hola, ¿tienen taladros?");
  await lu.manda("inalámbricos");
  await lu.manda("¿y precio?");
  const cv = await convDe(lu.name);
  ok("la conversación existe", !!cv, lu.name);
  if (!cv) return;
  ids.lu = cv.id;
  await hasta(async () => (await entrantesDe(cv.id)).length >= 3);
  const r = await barrer();
  const avisos = await avisosDe(lu.name);
  ok("UN solo aviso por la ráfaga", avisos.length === 1, `${avisos.length} · ${JSON.stringify(r)}`);
  const t = avisos[0]?.texto ?? "";
  ok("dice «Cliente nuevo» con el nombre y el canal", t.startsWith(`💬 Cliente nuevo: ${lu.name} (WhatsApp)`), t);
  ok("trae el PRIMER mensaje", t.includes("«hola, ¿tienen taladros?»"), t);
  ok("trae el enlace a su conversación", t.includes(`${BASE}/inbox?conversation=${cv.id}`), t);
  ok("va al chat configurado", avisos[0]?.chatId === CHAT, String(avisos[0]?.chatId));
  await barrer();
  ok("otro barrido no lo repite", (await avisosDe(lu.name)).length === 1);
  await sleep(TRAS_LA_VENTANA);
}

async function traspaso() {
  console.log("\n== 2 · Pide un asesor y el agente traspasa ==");
  if (!ids.lu) return;
  await ids.luCliente.manda("quiero hablar con un asesor");
  const pasada = await hasta(async () => (await convPorId(ids.lu))?.handoffAt, TRAS_LA_VENTANA + 15000);
  ok("el agente traspasó (motivo cliente)", !!pasada);
  await limpiarTelegram();
  await barrer();
  const avisos = await avisosDe(ids.luCliente.name);
  const t = avisos.find((a) => a.texto.startsWith("🙋"))?.texto ?? "";
  ok("aviso de traspaso con el motivo", t.includes("necesita a una persona") && t.includes("El cliente pidió un humano"), JSON.stringify(avisos));
  ok("el mensaje del cliente que sigue no cuenta como «nueva»", !avisos.some((a) => a.texto.startsWith("💬")));
  await barrer();
  ok("otro barrido no lo repite", (await avisosDe(ids.luCliente.name)).length === avisos.length);
}

async function espera() {
  console.log("\n== 3 · Pasa de 15 min esperando a la persona ==");
  if (!ids.lu) return;
  await limpiarTelegram();
  await barrer();
  ok("a los pocos segundos no hay aviso de espera", !(await avisosDe(ids.luCliente.name)).some((a) => a.texto.startsWith("⏰")));
  await envejecer(ids.lu, 16);
  // El proceso «arrancó» antes de que la espera cruzara los 15 min.
  await barrer("arranqueHaceMin=30");
  const t = (await avisosDe(ids.luCliente.name)).find((a) => a.texto.startsWith("⏰"))?.texto ?? "";
  ok("aviso «lleva 16 min esperando»", /lleva 1[67] min esperando respuesta/.test(t), t);
  ok("con el enlace", t.includes(`inbox?conversation=${ids.lu}`), t);
  await barrer();
  ok("una sola vez por espera", (await avisosDe(ids.luCliente.name)).filter((a) => a.texto.startsWith("⏰")).length === 1);
}

async function contestaElEquipo() {
  console.log("\n== 4 · El equipo contesta desde la Bandeja ==");
  const ma = cliente("Mario");
  await ma.manda("buenas, ¿abren mañana?");
  const cv = await convDe(ma.name);
  ok("la conversación existe", !!cv, ma.name);
  if (!cv) return;
  // El equipo se adelanta al agente: contesta a mano (pausa `manual_reply`).
  const r = await api(`/api/conversations/${cv.id}/messages`, {
    method: "POST",
    body: JSON.stringify({ text: "Hola Mario, sí, de 9 a 6." }),
  });
  ok("la respuesta del equipo sale", r.res.ok, r.texto);
  const pausada = await hasta(async () => (await convPorId(cv.id))?.handoffReason === "manual_reply");
  ok("la IA queda en pausa por respuesta manual", !!pausada);
  await limpiarTelegram();
  await barrer();
  const avisos = await avisosDe(ma.name);
  ok("avisa que entró (nueva)", avisos.some((a) => a.texto.startsWith("💬 Cliente nuevo")), JSON.stringify(avisos));
  ok("NO avisa de traspaso: lo hizo el propio equipo", !avisos.some((a) => a.texto.startsWith("🙋")), JSON.stringify(avisos));
  await sleep(TRAS_LA_VENTANA);
}

async function vuelveTrasHoras() {
  console.log("\n== 5 · Vuelve a escribir tras 13 h de silencio ==");
  const so = cliente("Sofía");
  await so.manda("hola");
  const cv = await convDe(so.name);
  ok("la conversación existe", !!cv, so.name);
  if (!cv) return;
  await hasta(async () => (await entrantesDe(cv.id)).length >= 1);
  await sleep(TRAS_LA_VENTANA);
  await envejecer(cv.id, 13 * 60);
  await limpiarTelegram();
  await barrer("olvidar=1");
  await so.manda("¿siguen teniendo el taladro?");
  await hasta(async () => (await entrantesDe(cv.id)).length >= 2);
  await barrer();
  const t = (await avisosDe(so.name))[0]?.texto ?? "";
  ok("dice «volvió a escribir» con el mensaje nuevo", t.startsWith(`💬 ${so.name} volvió a escribir`) && t.includes("«¿siguen teniendo el taladro?»"), t);
  await sleep(TRAS_LA_VENTANA);
}

async function telegramFalla() {
  console.log("\n== 6 · Telegram falla y vuelve ==");
  const pe = cliente("Pedro");
  await limpiarTelegram();
  await fallarTelegram(500);
  await pe.manda("hola, una pregunta");
  const cv = await convDe(pe.name);
  ok("la conversación existe (la ingesta no depende de Telegram)", !!cv, pe.name);
  if (!cv) return;
  await hasta(async () => (await entrantesDe(cv.id)).length >= 1);
  const caido = await barrer();
  ok("el barrido no lanza y cuenta el fallo", caido.fallidos >= 1 && caido.enviados === 0, JSON.stringify(caido));
  ok("nada llegó al chat", (await avisosDe(pe.name)).length === 0);
  await fallarTelegram(null);
  const vuelto = await barrer();
  ok("al volver Telegram, el aviso sale", (await avisosDe(pe.name)).length === 1, JSON.stringify(vuelto));
  await sleep(TRAS_LA_VENTANA);
}

async function conversacionDePrueba() {
  console.log("\n== 7 · Una conversación de prueba no avisa ==");
  const la = cliente("Laboratorio");
  await limpiarTelegram();
  await la.manda("hola desde el laboratorio");
  const cv = await convDe(la.name);
  ok("la conversación existe", !!cv, la.name);
  if (!cv) return;
  await sql`update conversation set is_test = true where id = ${cv.id}`;
  await barrer();
  ok("is_test no avisa", (await avisosDe(la.name)).length === 0);
  await sql`update conversation set is_test = false where id = ${cv.id}`;
}

await main();
