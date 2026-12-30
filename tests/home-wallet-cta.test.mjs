// Portada: los CTA de Wallet van a /wallet y ya no abren la waitlist.
// Ejecutar: node --test tests/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const home = readFileSync(new URL("../index.html", import.meta.url), "utf8");

test("la portada enlaza a /wallet y no abre la waitlist", () => {
  assert.match(home, /href="\/wallet"/);
  assert.doesNotMatch(home, /data-open-waitlist|waitlist-modal|waitlist-form|id="waitlist/);
  assert.doesNotMatch(home, /Lista de espera|lista de espera|Unirme a la lista/);
});

test("los CTA de tarjeta usan el texto pedido, con variante corta en la nav", () => {
  assert.match(home, /Solicita tu tarjeta GameLobby aquí/);
  assert.match(home, /class="nav__menu-waitlist" href="\/wallet">Solicita tu tarjeta</);
  assert.match(home, /class="btn btn--ghost btn--sm nav__waitlist" href="\/wallet">Solicita tu tarjeta</);
  assert.match(home, /href="\/wallet" style="margin-top:10px">Solicita tu tarjeta</);
  assert.match(home, /hero__secondary"><a href="\/wallet">Solicita tu tarjeta GameLobby aquí</);
});

test("la portada no muestra descargas de tienda ni promete fecha de entrega", () => {
  assert.doesNotMatch(home, /apps\.apple\.com|play\.google\.com|App Store|Google Play/);
  assert.doesNotMatch(home, /Descarga la Wallet|Descarga la app|>Descarga/);
  assert.doesNotMatch(home, /octubre y noviembre de 2026|entre octubre y noviembre/);
});
