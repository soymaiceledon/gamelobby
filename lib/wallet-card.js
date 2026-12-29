// Wallet GameLobby: solicitud de tarjeta (/wallet) y correos asociados.
// La landing ya no enlaza a las tiendas: primero se guardan los datos y el enlace
// de descarga viaja por correo, desde el panel /admin (POST /api/leads).

// iOS: vitrina de Panamá para el arranque de la campaña (evita el 301 de Apple hacia /us/).
// La Wallet sigue disponible para Centroamérica; /pa/ solo elige la tienda de App Store.
export const IOS_URL = "https://apps.apple.com/pa/app/gamelobby-wallet/id6736785205";
export const ANDROID_URL = "https://play.google.com/store/apps/details?id=com.versatec.carddashgamer";
// Provider Token (pt) de App Store Connect → Analytics → Fuentes → Campañas.
// Con pt + ct, Apple atribuye descargas por campaña. Vacío: el enlace iOS sale sin pt.
export const APPLE_PT = "";

// Hash de Redis: correo (minúsculas) -> fecha ISO en que se envió la descarga.
export const WALLET_SENT_KEY = "wallet:descarga_enviada";

const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

// Apple atribuye con ct (máx. 40 caracteres). Si el total supera 40, se recorta primero
// utm_content y después utm_source, conservando utm_campaign completa.
export function appleCt(source, campaign, content) {
  const clean = (v) => String(v || "").replace(/[^\w.-]+/g, "_");
  const src = clean(source), camp = clean(campaign), cnt = clean(content);
  const full = [src, camp, cnt].filter(Boolean).join("-");
  if (!full) return "wallet";
  if (full.length <= 40) return full;
  if (camp && camp.length <= 40) {
    const withSource = [src, camp].filter(Boolean).join("-");
    if (withSource.length <= 40) {
      const room = 40 - withSource.length - 1;
      return cnt && room > 0 ? withSource + "-" + cnt.slice(0, room) : withSource;
    }
    const srcRoom = 40 - camp.length - 1;
    return src && srcRoom > 0 ? src.slice(0, srcRoom) + "-" + camp : camp;
  }
  return (camp || full).slice(0, 40);
}

// Enlaces de tienda con los UTM con los que llegó la persona que hizo la solicitud.
export function storeLinks(lead) {
  const utm = {
    utm_source: lead.utm_source || "gamelobby.live",
    utm_medium: lead.utm_medium || "landing",
    utm_campaign: lead.utm_campaign || "wallet",
    utm_content: lead.utm_content || "",
    utm_term: lead.utm_term || "",
  };
  const ref = Object.keys(utm).filter((k) => utm[k]).map((k) => `${k}=${encodeURIComponent(utm[k])}`).join("&");
  const ct = appleCt(utm.utm_source, utm.utm_campaign, utm.utm_content);
  return {
    ios: `${IOS_URL}?ct=${encodeURIComponent(ct)}&mt=8${APPLE_PT ? `&pt=${encodeURIComponent(APPLE_PT)}` : ""}`,
    android: `${ANDROID_URL}&referrer=${encodeURIComponent(ref)}`,
  };
}

const firstName = (lead) => String(lead.name || "").trim().split(/\s+/)[0] || "";

// Al enviar el formulario: confirma la solicitud, sin enlace de descarga.
export function buildWalletRequestEmail(lead) {
  const n = firstName(lead);
  const hola = n ? `Hola ${n},` : "Hola,";
  const p1 = "Recibimos tu solicitud: tu tarjeta GameLobby se está imprimiendo. Pronto recibirás más información en este correo.";
  const p2 = `Cuando esté lista te mandamos otro correo con el enlace para descargar la Wallet en tu ${lead.os === "ios" ? "iPhone" : "Android"} y activar tu Mastercard. Ten tu cédula a mano: es lo único que necesitas.`;
  const p3 = "Para que ese correo no se te pierda, revisa también tu carpeta de spam. Si este mensaje cayó ahí, márcalo como \"No es spam\".";
  return {
    subject: "Tu tarjeta GameLobby se está imprimiendo",
    text: `${hola}\n\n${p1}\n\n${p2}\n\n${p3}\n\nEl equipo de GameLobby\n`,
    html: `<p>${esc(hola)}</p><p><strong>${esc(p1)}</strong></p><p>${esc(p2)}</p><p>${esc(p3)}</p><p>El equipo de GameLobby</p>`,
  };
}

// Cuando el equipo lo decide desde /admin: el enlace de la tienda de su teléfono.
export function buildWalletDownloadEmail(lead) {
  const n = firstName(lead);
  const hola = n ? `Hola ${n},` : "Hola,";
  const links = storeLinks(lead);
  const ios = lead.os === "ios";
  const main = ios ? links.ios : links.android;
  const store = ios ? "App Store" : "Google Play";
  const other = ios ? links.android : links.ios;
  const otherLabel = ios ? "¿Usas Android? Descárgala en Google Play" : "¿Usas iPhone? Descárgala en App Store";
  const p1 = "Tu tarjeta GameLobby está lista. Descarga la Wallet y actívala:";
  const steps = ["Descarga la app gratis.", "Escanea tu cédula para verificar tu identidad.", "Activa tu Mastercard y entra a tu primer torneo."];
  const p2 = "La app te envía un código de verificación por correo. Si no lo ves, revisa tu carpeta de spam.";
  return {
    subject: "Tu tarjeta GameLobby está lista: descárgala aquí",
    text: `${hola}\n\n${p1}\n${main}\n\n${steps.map((s, i) => `${i + 1}. ${s}`).join("\n")}\n\n${p2}\n\n${otherLabel}: ${other}\n\nEl equipo de GameLobby\n`,
    html: `<p>${esc(hola)}</p><p>${esc(p1)}</p>`
      + `<p><a href="${esc(main)}" style="display:inline-block;padding:14px 26px;border-radius:999px;background:#c90087;color:#ffffff;font-weight:bold;text-decoration:none">Descargar en ${store}</a></p>`
      + `<ol>${steps.map((s) => `<li>${esc(s)}</li>`).join("")}</ol><p>${esc(p2)}</p>`
      + `<p><a href="${esc(other)}">${esc(otherLabel)}</a></p><p>El equipo de GameLobby</p>`,
  };
}
