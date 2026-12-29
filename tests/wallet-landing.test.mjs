// /wallet: solicitud de tarjeta, medición y correo de descarga con atribución.
// Ejecutar: node --test tests/*.test.mjs
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { storeLinks, buildWalletDownloadEmail, IOS_URL } from "../lib/wallet-card.js";

process.env.KV_REST_API_URL = "https://kv.test";
process.env.KV_REST_API_TOKEN = "tok";
process.env.RESEND_API_KEY = "re_test";
process.env.MAIL_FROM = "GameLobby <hola@test.dev>";
process.env.LEADS_ADMIN_TOKEN = "adm";
const { default: lead } = await import("../api/lead.js");
const { default: leads } = await import("../api/leads.js");

const html = readFileSync(new URL("../wallet.html", import.meta.url), "utf8");
const org = readFileSync(new URL("../organizadores.html", import.meta.url), "utf8");
const CAMPANA = { utm_source: "instagram", utm_medium: "organic", utm_campaign: "billetera-lanzamiento-7d", utm_content: "reel1" };
const ana = { type: "wallet_card", name: "Ana Pérez", email: "Ana@correo.com", country: "Panamá", phone: "+507 6000 0000", os: "android", ...CAMPANA };

// KV y Resend simulados en memoria.
let db, mails, mailOk, pushOk;
beforeEach(() => {
  db = { idx: new Set(), list: [], sent: {} }; mails = []; mailOk = true; pushOk = true;
  globalThis.fetch = async (url, opts) => {
    const b = JSON.parse(opts.body);
    if (String(url).includes("resend.com")) { mails.push(b); return { ok: mailOk, status: mailOk ? 200 : 429, text: async () => "" }; }
    const [cmd, , k, v] = b;
    let result = 1, ok = true;
    if (cmd === "SADD") { result = db.idx.has(k) ? 0 : 1; db.idx.add(k); }
    if (cmd === "SREM") db.idx.delete(k);
    if (cmd === "RPUSH") { ok = pushOk; if (ok) db.list.push(k); }
    if (cmd === "LRANGE") result = db.list;
    if (cmd === "LREM") db.list = db.list.filter((x) => x !== v);
    if (cmd === "HSETNX") { result = k in db.sent ? 0 : 1; if (result) db.sent[k] = v; }
    if (cmd === "HSET") db.sent[k] = v;
    if (cmd === "HDEL") delete db.sent[k];
    if (cmd === "HGETALL") result = Object.entries(db.sent).flat();
    return { ok, status: ok ? 200 : 500, json: async () => ({ result }) };
  };
});
function run(handler, method, body, extra = {}) {
  return new Promise((resolve) => {
    const res = { setHeader() {}, status(c) { this.code = c; return this; }, json(o) { resolve({ code: this.code, body: o }); } };
    handler({ method, body, headers: { "x-admin-token": "adm" }, query: { token: "adm", type: "wallet_card" }, ...extra }, res);
  });
}
const send = (extra) => run(leads, "POST", { action: "send_wallet", emails: ["ana@correo.com"], ...extra });

test("ninguna página pública enlaza a las tiendas: se pasa por la solicitud", () => {
  for (const page of [html, org]) assert.doesNotMatch(page, /apps\.apple\.com|play\.google\.com/);
  assert.doesNotMatch(html, /location\.replace/);
  assert.match(html, /id="solicitar"/);
  for (const n of ["name", "email", "country", "phone", "os"]) assert.match(html, new RegExp(`name="${n}"`));
});

test("la solicitud guarda todos los datos con UTM y confirma sin enlace de descarga", async () => {
  const r = await run(lead, "POST", ana);
  assert.equal(r.body.stored, true);
  const saved = JSON.parse(db.list[0]);
  for (const k of ["name", "email", "country", "phone", "os", "utm_source", "utm_campaign"]) assert.equal(saved[k], ana[k]);
  assert.equal(mails.length, 1);
  assert.match(mails[0].subject, /se está imprimiendo/);
  assert.doesNotMatch(mails[0].text + mails[0].html, /apps\.apple|play\.google|undefined|null/);
});

test("el Sheet recibe teléfono y equipo en la columna Interés", async () => {
  process.env.LEAD_WEBHOOK_URL = "https://sheet.test";
  let row; const base = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    if (url === "https://sheet.test") { row = JSON.parse(opts.body); return { ok: true, status: 200 }; }
    return base(url, opts);
  };
  await run(lead, "POST", ana);
  delete process.env.LEAD_WEBHOOK_URL;
  assert.equal(row.interest, "Tarjeta Wallet · Android · +507 6000 0000");
  assert.equal(JSON.parse(db.list[0]).interest, null);
});

test("faltan país, teléfono o sistema: 400 y no se guarda", async () => {
  for (const bad of [{ country: "" }, { phone: "123" }, { os: "windows" }]) {
    assert.equal((await run(lead, "POST", { ...ana, ...bad })).code, 400);
  }
  assert.equal(db.list.length, 0);
});

test("si no se pudo guardar, el reintento sí se guarda", async () => {
  pushOk = false;
  assert.equal((await run(lead, "POST", ana)).body.stored, false);
  pushOk = true;
  const r = await run(lead, "POST", ana);
  assert.equal(r.body.duplicate, false);
  assert.equal(db.list.length, 1);
});

test("envío de la descarga: una sola vez, con la tienda de su teléfono, y se ve en el panel", async () => {
  await run(lead, "POST", ana);
  let r = await send();
  assert.ok(r.body.sent["ana@correo.com"]);
  assert.match(mails[1].text, /actívala/);
  assert.match(mails[1].html, /Descargar en Google Play/);
  r = await send();
  assert.deepEqual(r.body.skipped, ["ana@correo.com"]);
  assert.equal(mails.length, 2);
  await send({ resend: true });
  assert.equal(mails.length, 3);
  const list = await run(leads, "GET");
  assert.ok(list.body.items[0].downloadSentAt);
});

test("si el correo falla, la solicitud sigue pendiente", async () => {
  await run(lead, "POST", ana);
  mailOk = false;
  assert.deepEqual((await send()).body.failed, ["ana@correo.com"]);
  assert.deepEqual(db.sent, {});
});

test("enviar exige el token y nunca escribe a correos que no solicitaron", async () => {
  assert.equal((await run(leads, "POST", { action: "send_wallet", emails: ["ana@correo.com"] }, { headers: {} })).code, 401);
  assert.deepEqual((await send()).body.skipped, ["ana@correo.com"]);
  assert.equal(mails.length, 0);
});

test("borrar una solicitud permite volver a pedirla", async () => {
  await run(lead, "POST", ana);
  await run(leads, "DELETE", { type: "wallet_card", raw: db.list[0] });
  assert.equal(db.list.length, 0);
  assert.equal((await run(lead, "POST", ana)).body.duplicate, false);
});

test("los enlaces del correo conservan la atribución de campaña", () => {
  const l = storeLinks({ ...CAMPANA, utm_term: "wallet panama" });
  assert.equal(l.ios, `${IOS_URL}?ct=instagram-billetera-lanzamiento-7d-reel1&mt=8`);
  const a = new URL(l.android);
  assert.equal(a.searchParams.get("id"), "com.versatec.carddashgamer");
  const ref = new URLSearchParams(a.searchParams.get("referrer"));
  assert.equal(ref.get("utm_campaign"), CAMPANA.utm_campaign);
  assert.equal(ref.get("utm_content"), "reel1");
  assert.equal(ref.get("utm_term"), "wallet panama");
  const ct = new URL(storeLinks({ ...CAMPANA, utm_source: "instagram_stories_organico" }).ios).searchParams.get("ct");
  assert.ok(ct.length <= 40 && ct.includes(CAMPANA.utm_campaign), ct);
});

test("el correo escapa el nombre", () => {
  assert.doesNotMatch(buildWalletDownloadEmail({ name: "<b>x</b>", os: "ios" }).html, /<b>x/);
});

test("la cola de Vercel Analytics se inicializa antes de wallet_landing_view", () => {
  const queueAt = html.indexOf("window.vaq"), viewAt = html.indexOf("track('wallet_landing_view'");
  assert.ok(queueAt > 0 && viewAt > queueAt);
  assert.ok(html.indexOf('<script defer src="/_vercel/insights/script.js">') > viewAt);
});

test("la landing conserva anclas, animaciones y el parámetro os", () => {
  assert.match(html, /id="descargar"/);
  assert.match(html, /q\.get\('os'\)/);
  assert.match(html, /prefers-reduced-motion/);
  assert.match(html, /id="scene"/);
  assert.match(html, /data-ev="sticky"/);
});
