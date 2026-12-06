// Servidor de notificações do ZikaBus Tarefas (Cloudflare Workers, plano gratuito).
// O app grava a notificação no Firestore e chama este endereço com o id dela.
// Aqui a gente confere quem pediu, lê os celulares do destinatário e manda o push pelo Firebase.

const PROJECT = "zikabus-tarefas";
const FS = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents`;
let cachedToken = null;

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(lembretes(env).catch(() => {}));
  },
  async fetch(req, env) {
    const origin = req.headers.get("Origin") || "";
    const allowed = (env.ALLOWED_ORIGINS || "").split(",");
    const cors = {
      "Access-Control-Allow-Origin": allowed.includes(origin) ? origin : allowed[0],
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
      "Vary": "Origin",
    };
    const json = (obj, status = 200) =>
      new Response(JSON.stringify(obj), { status, headers: { ...cors, "Content-Type": "application/json" } });

    if (req.method === "OPTIONS") return new Response(null, { headers: cors });
    if (req.method !== "POST") return json({ ok: true, servico: "zikabus-push" });

    try {
      const idToken = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
      const body = await req.json().catch(() => ({}));
      if (new URL(req.url).pathname === "/excluir-conta") return json(await excluirConta(idToken, body, env), 200);
      const notifId = String(body.notifId || "");
      if (!idToken || !/^[A-Za-z0-9]{1,40}$/.test(notifId)) return json({ erro: "pedido inválido" }, 400);

      const uid = await whoIs(idToken, env.FIREBASE_API_KEY);
      if (!uid) return json({ erro: "não autenticado" }, 401);

      const sa = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT);
      const token = await accessToken(sa);
      const auth = { Authorization: `Bearer ${token}` };

      const nr = await fetch(`${FS}/notifs/${notifId}`, { headers: auth });
      if (!nr.ok) return json({ erro: "notificação não encontrada" }, 404);
      const n = fields(await nr.json());
      if (n.por !== uid) return json({ erro: "sem permissão" }, 403);
      if (n.push === true) return json({ ok: true, repetida: true });

      // Marca como enviada antes de mandar, pra não repetir se o app chamar duas vezes.
      await fetch(`${FS}/notifs/${notifId}?updateMask.fieldPaths=push`, {
        method: "PATCH", headers: { ...auth, "Content-Type": "application/json" },
        body: JSON.stringify({ fields: { push: { booleanValue: true } } }),
      });

      const tr = await fetch(`${FS}/pushTokens/${encodeURIComponent(n.to)}`, { headers: auth });
      if (!tr.ok) return json({ ok: true, enviados: 0 });
      const tokens = fields(await tr.json()).tokens || [];

      const link = env.APP_URL + (n.taskId ? `#t-${n.taskId}` : "#avisos");
      const invalid = [];
      let sent = 0;
      for (const t of tokens) {
        const r = await fetch(`https://fcm.googleapis.com/v1/projects/${PROJECT}/messages:send`, {
          method: "POST", headers: { ...auth, "Content-Type": "application/json" },
          body: JSON.stringify({
            message: {
              token: t,
              notification: { title: n.tit || "ZikaBus Tarefas", body: n.txt || "" },
              data: { taskId: n.taskId || "", notifId },
              android: { priority: "HIGH", notification: { tag: notifId, default_sound: true } },
              webpush: {
                headers: { Urgency: "high", TTL: "86400" },
                notification: { icon: env.APP_URL + "icon-192.png", badge: env.APP_URL + "icon-192.png", tag: notifId },
                fcm_options: { link },
              },
            },
          }),
        });
        if (r.ok) sent++;
        else if (r.status === 404 || r.status === 400) invalid.push(t);
      }

      if (invalid.length) {
        const keep = tokens.filter((t) => !invalid.includes(t));
        await fetch(`${FS}/pushTokens/${encodeURIComponent(n.to)}?updateMask.fieldPaths=tokens`, {
          method: "PATCH", headers: { ...auth, "Content-Type": "application/json" },
          body: JSON.stringify({ fields: { tokens: { arrayValue: { values: keep.map((s) => ({ stringValue: s })) } } } }),
        });
      }
      return json({ ok: true, enviados: sent });
    } catch (e) {
      return json({ erro: "falha no servidor" }, 500);
    }
  },
};

// ---------- lembretes automáticos (roda sozinho a cada 15 minutos) ----------
const H = 3600e3;
async function lembretes(env) {
  const sa = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT);
  const token = await accessToken(sa);
  const auth = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  const now = Date.now();
  const q = await fetch(`${FS}:runQuery`, {
    method: "POST", headers: auth,
    body: JSON.stringify({ structuredQuery: { from: [{ collectionId: "tasks" }], where: { fieldFilter: { field: { fieldPath: "prazo" }, op: "GREATER_THAN", value: { integerValue: String(now - 30 * 24 * H) } } } } }),
  });
  if (!q.ok) return { erro: await q.text() };
  const rows = (await q.json()).filter((r) => r.document);
  const users = {};
  const user = async (id) => {
    if (!(id in users)) { const r = await fetch(`${FS}/users/${encodeURIComponent(id)}`, { headers: auth }); users[id] = r.ok ? fields(await r.json()) : null; }
    return users[id];
  };
  const fmtH = (t) => new Date(t).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });
  let enviados = 0;
  for (const r of rows) {
    const id = r.document.name.split("/").pop();
    const t = fields(r.document);
    const dl = t.aviso && t.aviso.ate ? t.aviso.ate : t.prazo;
    if (!dl) continue;
    // Tarefa que se repete: depois de entregue ou vencida, cria a próxima.
    if (t.rep && !t.repGerada && (t.feito || now > dl)) {
      let p = t.prazo;
      do { const d = new Date(p); if (t.rep === "mes") d.setUTCMonth(d.getUTCMonth() + 1); else d.setUTCDate(d.getUTCDate() + 7); p = d.getTime(); } while (p <= now);
      const nova = { bol: t.bol, por: t.por, tit: t.tit, desc: t.desc || "", prazo: p, criado: now, tipo: t.tipo || "", rep: t.rep, evento: "", check: (t.check || []).map((c) => ({ t: c.t, ok: false })) };
      const cr = await fetch(`${FS}/tasks`, { method: "POST", headers: auth, body: JSON.stringify({ fields: toFs(nova) }) });
      if (cr.ok) {
        const novoId = (await cr.json()).name.split("/").pop();
        await fetch(`${FS}/tasks/${id}?updateMask.fieldPaths=repGerada`, { method: "PATCH", headers: auth, body: JSON.stringify({ fields: { repGerada: { booleanValue: true } } }) });
        await avisar(env, auth, t.bol, "Nova tarefa (repete " + (t.rep === "mes" ? "todo mês" : "toda semana") + ")", `${t.tit} · prazo ${new Date(p).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" })}`, novoId);
        enviados++;
      }
    }
    if (t.feito) continue;
    const bol = await user(t.bol);
    if (!bol || !bol.ativo) continue;
    // 2 horas antes do prazo (não repete o que um aviso urgente acabou de mandar)
    const urg = t.aviso && t.aviso.tipo === "urg";
    if (dl > now && dl - now <= 2 * H && t.lembAntes !== dl && !urg && dl - (t.criado || 0) > 2 * H) {
      await avisar(env, auth, t.bol, "Prazo chegando", `${t.tit} · entregar até ${fmtH(dl)}`, id);
      await marcar(auth, id, "lembAntes", dl); enviados++;
    }
    // prazo vencido: avisa o bolsista e a supervisão
    if (now > dl && t.lembAtraso !== dl) {
      await avisar(env, auth, t.bol, "Prazo vencido", `${t.tit} · era até ${fmtH(dl)}. Entregue o quanto antes.`, id);
      const sups = new Set([bol.sup, t.por].filter(Boolean));
      for (const s of sups) await avisar(env, auth, s, "Tarefa atrasada", `${bol.nome} não entregou: ${t.tit}`, id);
      await marcar(auth, id, "lembAtraso", dl); enviados++;
    }
  }
  return { tarefas: rows.length, enviados };
}
async function marcar(auth, id, campo, valor) {
  await fetch(`${FS}/tasks/${id}?updateMask.fieldPaths=${campo}`, {
    method: "PATCH", headers: auth, body: JSON.stringify({ fields: { [campo]: { integerValue: String(valor) } } }),
  });
}
// Grava o aviso na lista do app e manda o push pro celular.
async function avisar(env, auth, to, tit, txt, taskId) {
  const now = Date.now();
  await fetch(`${FS}/notifs`, {
    method: "POST", headers: auth,
    body: JSON.stringify({ fields: { to: { stringValue: to }, tit: { stringValue: tit }, txt: { stringValue: txt }, taskId: { stringValue: taskId || "" }, por: { stringValue: "sistema" }, em: { integerValue: String(now) }, lida: { booleanValue: false }, push: { booleanValue: true } } }),
  });
  const tr = await fetch(`${FS}/pushTokens/${encodeURIComponent(to)}`, { headers: auth });
  if (!tr.ok) return;
  const tokens = fields(await tr.json()).tokens || [];
  for (const tk of tokens) await enviar(env, auth, tk, tit, txt, taskId, "auto" + now);
}
async function enviar(env, auth, token, tit, txt, taskId, tag) {
  const link = env.APP_URL + (taskId ? `#t-${taskId}` : "#avisos");
  return fetch(`https://fcm.googleapis.com/v1/projects/${PROJECT}/messages:send`, {
    method: "POST", headers: auth,
    body: JSON.stringify({ message: { token, notification: { title: tit, body: txt }, data: { taskId: taskId || "" },
      android: { priority: "HIGH", notification: { tag, default_sound: true } },
      webpush: { headers: { Urgency: "high", TTL: "86400" }, notification: { icon: env.APP_URL + "icon-192.png", badge: env.APP_URL + "icon-192.png", tag }, fcm_options: { link } } } }),
  });
}

// Admin exclui uma conta de vez: login, perfil, celulares cadastrados e tarefas da pessoa.
async function excluirConta(idToken, body, env) {
  const caller = await whoIs(idToken, env.FIREBASE_API_KEY);
  const alvo = String(body.uid || "");
  if (!caller || !/^[A-Za-z0-9]{1,128}$/.test(alvo) || alvo === caller) return { erro: "pedido inválido" };
  const token = await accessToken(JSON.parse(env.FIREBASE_SERVICE_ACCOUNT));
  const auth = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  const me = await fetch(`${FS}/users/${caller}`, { headers: auth });
  if (!me.ok || fields(await me.json()).papel !== "admin") return { erro: "só o admin pode excluir contas" };
  const al = await fetch(`${FS}/users/${alvo}`, { headers: auth });
  if (al.ok && fields(await al.json()).papel === "admin") return { erro: "não dá pra excluir o admin" };
  const q = await fetch(`${FS}:runQuery`, { method: "POST", headers: auth, body: JSON.stringify({ structuredQuery: { from: [{ collectionId: "tasks" }], where: { fieldFilter: { field: { fieldPath: "bol" }, op: "EQUAL", value: { stringValue: alvo } } } } }) });
  let tarefas = 0;
  if (q.ok) for (const row of await q.json()) if (row.document) { await fetch(`https://firestore.googleapis.com/v1/${row.document.name}`, { method: "DELETE", headers: auth }); tarefas++; }
  await fetch(`${FS}/pushTokens/${alvo}`, { method: "DELETE", headers: auth });
  await fetch(`${FS}/users/${alvo}`, { method: "DELETE", headers: auth });
  const d = await fetch(`https://identitytoolkit.googleapis.com/v1/projects/${PROJECT}/accounts:delete`, { method: "POST", headers: auth, body: JSON.stringify({ localId: alvo }) });
  return { ok: true, tarefas, login: d.ok };
}

// Confere o login do app com o próprio Firebase e devolve o id da pessoa.
async function whoIs(idToken, apiKey) {
  const r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${apiKey}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ idToken }),
  });
  if (!r.ok) return null;
  const d = await r.json();
  return d.users && d.users[0] ? d.users[0].localId : null;
}

// Converte um objeto simples no formato de campos do Firestore (REST).
function toFs(o) {
  const v = (x) => {
    if (typeof x === "string") return { stringValue: x };
    if (typeof x === "boolean") return { booleanValue: x };
    if (typeof x === "number") return Number.isInteger(x) ? { integerValue: String(x) } : { doubleValue: x };
    if (Array.isArray(x)) return { arrayValue: { values: x.map(v) } };
    if (x && typeof x === "object") return { mapValue: { fields: toFs(x) } };
    return { nullValue: null };
  };
  const out = {};
  for (const [k, x] of Object.entries(o)) if (x !== undefined) out[k] = v(x);
  return out;
}

// Converte um documento do Firestore (formato REST) em objeto simples.
function fields(docJson) {
  const out = {};
  const val = (v) => {
    if (!v) return null;
    if ("stringValue" in v) return v.stringValue;
    if ("booleanValue" in v) return v.booleanValue;
    if ("integerValue" in v) return Number(v.integerValue);
    if ("doubleValue" in v) return v.doubleValue;
    if ("arrayValue" in v) return (v.arrayValue.values || []).map(val);
    if ("mapValue" in v) { const o = {}; for (const [k, x] of Object.entries(v.mapValue.fields || {})) o[k] = val(x); return o; }
    return null;
  };
  for (const [k, v] of Object.entries(docJson.fields || {})) out[k] = val(v);
  return out;
}

// Gera o acesso do Google a partir da chave da conta de serviço (assinatura RS256).
async function accessToken(sa) {
  const now = Math.floor(Date.now() / 1000);
  if (cachedToken && cachedToken.exp > now + 60) return cachedToken.value;
  const enc = (o) => b64url(new TextEncoder().encode(JSON.stringify(o)));
  const head = enc({ alg: "RS256", typ: "JWT" });
  const claim = enc({
    iss: sa.client_email,
    scope: "https://www.googleapis.com/auth/cloud-platform https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/firebase.messaging",
    aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600,
  });
  const pem = sa.private_key.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${head}.${claim}`));
  const jwt = `${head}.${claim}.${b64url(new Uint8Array(sig))}`;
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${jwt}`,
  });
  const d = await r.json();
  if (!d.access_token) throw new Error("sem acesso do Google");
  cachedToken = { value: d.access_token, exp: now + (d.expires_in || 3600) };
  return d.access_token;
}

function b64url(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
