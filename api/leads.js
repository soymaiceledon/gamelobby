// GameLobby — lectura y borrado de leads capturados (uso interno).
// GET    /api/leads?type=waitlist|b2b&token=XXXX   -> lista los leads
// DELETE /api/leads  (header x-admin-token, body {type, raw}) -> borra un lead
// POST   /api/leads  (header x-admin-token, body {action:"send_wallet", emails, resend})
//        -> envía el correo de descarga de la Wallet (vive aquí por el límite de 12 funciones de Hobby)
// Protegido por LEADS_ADMIN_TOKEN (defínelo en Vercel > Project > Settings > Env).
// Los leads viven en Vercel KV (Upstash Redis).

import { sendEmail } from "./_email.js";
import { buildWalletDownloadEmail, WALLET_SENT_KEY } from "../lib/wallet-card.js";

const WALLET_BATCH = 10; // el panel llama por tandas; Resend limita los envíos por segundo

// Busca una variable de entorno por sufijo, ignorando el prefijo que añada
// la integración (KV_, UPSTASH_REDIS_, REGISTROS_KV_, etc.).
function findEnv(suffix) {
  const key = Object.keys(process.env).find(
    (k) => k === suffix || k.endsWith("_" + suffix)
  );
  return key ? process.env[key] : undefined;
}

export default async function handler(req, res) {
  if (!["GET", "DELETE", "POST"].includes(req.method)) {
    res.setHeader("Allow", "GET, DELETE, POST");
    return res.status(405).json({ ok: false, error: "method_not_allowed" });
  }

  const adminToken = process.env.LEADS_ADMIN_TOKEN;
  if (!adminToken) {
    return res.status(503).json({ ok: false, error: "admin_token_not_set" });
  }

  // Token: en GET por query, en DELETE y POST por header (evita exponerlo si se loguea la URL).
  const provided = req.method !== "GET"
    ? (req.headers["x-admin-token"] || "")
    : (req.query.token || "");
  if (provided !== adminToken) {
    return res.status(401).json({ ok: false, error: "unauthorized" });
  }

  const kvUrl = findEnv("KV_REST_API_URL") || findEnv("UPSTASH_REDIS_REST_URL");
  const kvToken = findEnv("KV_REST_API_TOKEN") || findEnv("UPSTASH_REDIS_REST_TOKEN");
  if (!kvUrl || !kvToken) {
    return res.status(503).json({ ok: false, error: "kv_not_configured" });
  }

  async function kv(cmd) {
    const r = await fetch(kvUrl, {
      method: "POST",
      headers: { Authorization: `Bearer ${kvToken}`, "Content-Type": "application/json" },
      body: JSON.stringify(cmd),
    });
    return r.json();
  }

  // --- Enviar el correo de descarga de la Wallet ---
  if (req.method === "POST") {
    let body = req.body;
    if (typeof body === "string") { try { body = JSON.parse(body); } catch { body = {}; } }
    body = body || {};
    const wanted = Array.isArray(body.emails) ? [...new Set(body.emails.map((e) => String(e).toLowerCase()))] : [];
    if (body.action !== "send_wallet" || !wanted.length || wanted.length > WALLET_BATCH) {
      return res.status(400).json({ ok: false, error: "invalid_input" });
    }
    const resend = body.resend === true;
    try {
      const data = await kv(["LRANGE", "leads:wallet_card", "0", "-1"]);
      const byEmail = new Map();
      for (const s of data.result || []) {
        try { const l = JSON.parse(s); byEmail.set(String(l.email).toLowerCase(), l); } catch { /* registro ilegible */ }
      }
      const sent = {}, failed = [], skipped = [];
      let first = true;
      for (const email of wanted) {
        const lead = byEmail.get(email);
        if (!lead) { skipped.push(email); continue; }
        const now = new Date().toISOString();
        if (!resend) {
          // Se reserva antes de enviar: dos clics o dos pestañas no mandan el correo dos veces.
          const claim = await kv(["HSETNX", WALLET_SENT_KEY, email, now]);
          if (claim.result !== 1) { skipped.push(email); continue; }
        }
        if (!first) await new Promise((r) => setTimeout(r, 600));
        first = false;
        const r = await sendEmail({ to: lead.email, ...buildWalletDownloadEmail(lead) });
        if (r.ok) {
          sent[email] = now;
          if (resend) await kv(["HSET", WALLET_SENT_KEY, email, now]);
        } else {
          failed.push(email);
          if (!resend) await kv(["HDEL", WALLET_SENT_KEY, email]);
        }
      }
      return res.status(200).json({ ok: true, sent, failed, skipped });
    } catch (e) {
      console.error("[leads] wallet send error", e);
      return res.status(500).json({ ok: false, error: "send_failed" });
    }
  }

  // --- Borrar un lead exacto (incluye duplicados idénticos) ---
  if (req.method === "DELETE") {
    let body = req.body;
    if (typeof body === "string") { try { body = JSON.parse(body); } catch { body = {}; } }
    body = body || {};
    const type = ["b2b", "organizer", "glx_sponsor", "media_kit", "investor", "xp_fan", "xp_press", "xp_creator", "wallet_card"].includes(body.type) ? body.type : "waitlist";
    const raw = String(body.raw || "");
    if (!raw) return res.status(400).json({ ok: false, error: "missing_raw" });
    try {
      const data = await kv(["LREM", `leads:${type}`, "0", raw]);
      if (type === "wallet_card") {
        // Libera el correo para que esa persona pueda volver a solicitarla.
        try {
          const email = String(JSON.parse(raw).email || "").toLowerCase();
          if (email) {
            await kv(["SREM", "leads:idx:wallet_card", email]);
            await kv(["HDEL", WALLET_SENT_KEY, email]);
          }
        } catch (e) { console.error("[leads] wallet cleanup error", e); }
      }
      if (type === "media_kit") {
        // Apaga el nurture de ese lead: sin esto, el cron seguiría mandándole correos.
        try {
          let parsed; try { parsed = JSON.parse(raw); } catch { parsed = null; }
          if (parsed && parsed.id) {
            await kv(["DEL", `mk:${parsed.id}`]);
            await kv(["ZREM", "mk:queue", parsed.id]);
          }
        } catch (e) { console.error("[leads] mk cleanup error", e); }
      }
      return res.status(200).json({ ok: true, removed: data.result || 0 });
    } catch (e) {
      console.error("[leads] delete error", e);
      return res.status(500).json({ ok: false, error: "delete_failed" });
    }
  }

  // --- Listar leads ---
  const type = ["b2b", "organizer", "glx_sponsor", "media_kit", "investor", "xp_fan", "xp_press", "xp_creator", "wallet_card"].includes(req.query.type) ? req.query.type : "waitlist";
  try {
    const data = await kv(["LRANGE", `leads:${type}`, "0", "-1"]);
    let items = (data.result || []).map((s) => {
      let o; try { o = JSON.parse(s); } catch { o = {}; }
      o._raw = s; // string original, necesario para borrar con LREM
      return o;
    });
    // media_kit: el estado del nurture (status, clics) vive aparte en mk:<id>, se mezcla acá.
    if (type === "media_kit") {
      items = await Promise.all(items.map(async (item) => {
        if (!item.id) return item;
        try {
          const stateData = await kv(["GET", `mk:${item.id}`]);
          if (stateData.result) {
            const state = JSON.parse(stateData.result);
            return {
              ...item,
              status: state.status,
              kitClickedAt: state.kitClickedAt || null,
              calClickedAt: state.calClickedAt || null,
              repliedAt: state.repliedAt || null,
            };
          }
        } catch (e) { console.error("[leads] mk state read error", e); }
        return item;
      }));
    }
    if (type === "wallet_card") {
      const h = (await kv(["HGETALL", WALLET_SENT_KEY])).result || [];
      const sentAt = {};
      for (let i = 0; i < h.length; i += 2) sentAt[h[i]] = h[i + 1];
      items = items.map((it) => ({ ...it, downloadSentAt: sentAt[String(it.email).toLowerCase()] || null }));
    }
    return res.status(200).json({ ok: true, type, count: items.length, items });
  } catch (e) {
    console.error("[leads] read error", e);
    return res.status(500).json({ ok: false, error: "read_failed" });
  }
}
