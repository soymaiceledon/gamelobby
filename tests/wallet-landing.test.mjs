// Atribución y medición de /wallet: cola de Vercel Analytics, UTM y enlaces de tienda.
// Ejecutar: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const html = readFileSync(new URL("../wallet.html", import.meta.url), "utf8");

const IOS_FALLBACK = "https://apps.apple.com/pa/app/gamelobby-wallet/id6736785205";
const ANDROID_FALLBACK = "https://play.google.com/store/apps/details?id=com.versatec.carddashgamer";
const CAMPANA = "utm_source=instagram&utm_medium=organic&utm_campaign=billetera-lanzamiento-7d&utm_content=reel1";

function extractStoreScripts(source) {
  const queue = source.match(/<script>\s*\/\/ Cola de Vercel Analytics:[\s\S]*?<\/script>/);
  const stores = source.match(/<script>\s*\/\/ ===== Tiendas:[\s\S]*?<\/script>/);
  assert.ok(queue, "falta el script de cola de Vercel Analytics");
  assert.ok(stores, "falta el script de tiendas y medición");
  return [queue[0], stores[0]].map((block) => block.replace(/^<script>/, "").replace(/<\/script>$/, ""));
}

function runWallet({ search = "", userAgent = "Mozilla/5.0", withVa = false } = {}) {
  const hrefs = {
    ios: IOS_FALLBACK,
    android: ANDROID_FALLBACK,
  };
  const listeners = {};
  let replaced = null;
  const events = [];
  const sandbox = {
    URLSearchParams,
    encodeURIComponent,
    String,
    location: {
      search,
      replace(url) {
        replaced = url;
      },
    },
    navigator: { userAgent },
    document: {
      getElementById(id) {
        return {
          get href() {
            return hrefs[id];
          },
          set href(value) {
            hrefs[id] = value;
          },
        };
      },
      addEventListener(type, fn) {
        listeners[type] = fn;
      },
    },
  };
  sandbox.window = sandbox;
  if (withVa) {
    sandbox.va = function (type, payload) {
      events.push([type, payload]);
    };
  }
  vm.createContext(sandbox);
  for (const script of extractStoreScripts(html)) vm.runInContext(script, sandbox);
  return {
    hrefs,
    replaced,
    events,
    vaq: sandbox.vaq || [],
    click(ev) {
      listeners.click({
        target: {
          closest(sel) {
            return sel === "[data-ev]" ? { dataset: { ev } } : null;
          },
        },
      });
    },
  };
}

test("el HTML estático deja los enlaces reales de App Store Panamá y Google Play", () => {
  assert.match(html, new RegExp(`id="ios" href="${IOS_FALLBACK}"`));
  assert.match(html, new RegExp(`id="android" href="${ANDROID_FALLBACK.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`));
  assert.doesNotMatch(html, /id="ios" href="#"/);
  assert.doesNotMatch(html, /id="android" href="#"/);
});

test("APPLE_PT queda vacío y comentado para pegar el token sin tocar lógica", () => {
  assert.match(html, /var APPLE_PT = '';/);
  assert.match(html, /Provider Token \(pt\) de App Store Connect/);
  assert.match(html, /\/pa\/ solo elige la tienda de App Store/);
});

test("la cola de Vercel Analytics se inicializa antes de disparar wallet_landing_view", () => {
  const queueAt = html.indexOf("window.vaq");
  const viewAt = html.indexOf("track('wallet_landing_view'");
  const insightsAt = html.indexOf('<script defer src="/_vercel/insights/script.js">');
  assert.ok(queueAt > 0 && viewAt > queueAt, "la cola debe existir antes del evento de vista");
  assert.ok(insightsAt > viewAt, "el evento de vista sigue ocurriendo antes del script defer");
  assert.match(html, /<script defer src="\/_vercel\/insights\/script.js"><\/script>/);
});

test("con UTM de campaña, iOS y Android conservan fuente, campaña y contenido", () => {
  const page = runWallet({ search: `?${CAMPANA}` });
  assert.equal(
    page.hrefs.ios,
    `${IOS_FALLBACK}?ct=instagram-billetera-lanzamiento-7d-reel1&mt=8`,
  );
  const android = new URL(page.hrefs.android);
  assert.equal(android.origin + android.pathname, "https://play.google.com/store/apps/details");
  assert.equal(android.searchParams.get("id"), "com.versatec.carddashgamer");
  const referrer = new URLSearchParams(android.searchParams.get("referrer"));
  assert.equal(referrer.get("utm_source"), "instagram");
  assert.equal(referrer.get("utm_medium"), "organic");
  assert.equal(referrer.get("utm_campaign"), "billetera-lanzamiento-7d");
  assert.equal(referrer.get("utm_content"), "reel1");
});

test("Android incluye utm_term en el referrer cuando viene en la URL", () => {
  const page = runWallet({ search: `?${CAMPANA}&utm_term=wallet+panama` });
  const referrer = new URLSearchParams(new URL(page.hrefs.android).searchParams.get("referrer"));
  assert.equal(referrer.get("utm_term"), "wallet panama");
  assert.equal(referrer.get("utm_campaign"), "billetera-lanzamiento-7d");
});

test("si ct supera 40 caracteres, se conserva la campaña y no se corta a ciegas", () => {
  const page = runWallet({
    search: "?utm_source=instagram_stories_organico&utm_campaign=billetera-lanzamiento-7d&utm_content=reel1",
  });
  const ct = new URL(page.hrefs.ios).searchParams.get("ct");
  assert.ok(ct.length <= 40, ct);
  assert.match(ct, /billetera-lanzamiento-7d/);
  assert.notEqual(ct, "instagram_stories_organico-billetera-la");
});

test("wallet_landing_view y wallet_cta se encolan con UTM aunque window.va aún no exista", () => {
  const page = runWallet({ search: `?${CAMPANA}` });
  assert.equal(page.vaq.length, 1);
  assert.equal(page.vaq[0][0], "event");
  assert.equal(page.vaq[0][1].name, "wallet_landing_view");
  assert.deepEqual({ ...page.vaq[0][1].data }, {
    os: "desktop",
    src: "instagram",
    camp: "billetera-lanzamiento-7d",
    utm_source: "instagram",
    utm_medium: "organic",
    utm_campaign: "billetera-lanzamiento-7d",
    utm_content: "reel1",
  });
  page.click("store_ios");
  assert.equal(page.vaq.length, 2);
  assert.equal(page.vaq[1][1].name, "wallet_cta");
  assert.equal(page.vaq[1][1].data.where, "store_ios");
  assert.equal(page.vaq[1][1].data.utm_campaign, "billetera-lanzamiento-7d");
  assert.equal(page.vaq[1][1].data.utm_content, "reel1");
  assert.equal(page.vaq[1][1].data.utm_source, "instagram");
  assert.equal(page.vaq[1][1].data.utm_medium, "organic");
});

test("si Vercel Analytics ya cargó, los eventos se envían directo", () => {
  const page = runWallet({ search: `?${CAMPANA}`, withVa: true });
  assert.equal(page.events[0][1].name, "wallet_landing_view");
  page.click("hero");
  assert.equal(page.events[1][1].name, "wallet_cta");
  assert.equal(page.events[1][1].data.where, "hero");
});

test("?descargar=1 redirige a la tienda enriquecida según os o el user agent", () => {
  const ios = runWallet({
    search: `?descargar=1&os=ios&${CAMPANA}`,
    userAgent: "Mozilla/5.0",
  });
  assert.equal(ios.replaced, ios.hrefs.ios);
  const android = runWallet({
    search: `?descargar=1&${CAMPANA}`,
    userAgent: "Mozilla/5.0 (Linux; Android 14)",
  });
  assert.equal(android.replaced, android.hrefs.android);
  const desktop = runWallet({ search: `?descargar=1&${CAMPANA}` });
  assert.equal(desktop.replaced, null);
});

test("la landing conserva anclas, animaciones y el parámetro os", () => {
  assert.match(html, /id="descargar"/);
  assert.match(html, /q\.get\('os'\)/);
  assert.match(html, /prefers-reduced-motion/);
  assert.match(html, /id="scene"/);
  assert.match(html, /data-ev="sticky"/);
});
