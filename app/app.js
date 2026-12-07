// ZikaBus Tarefas — app dos bolsistas (Firebase: login, banco e notificações).
import { initializeApp, deleteApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut, createUserWithEmailAndPassword,
  sendPasswordResetEmail, EmailAuthProvider, reauthenticateWithCredential, updatePassword,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  getFirestore, doc, setDoc, updateDoc, addDoc, deleteDoc, collection, query, where, onSnapshot,
  deleteField, arrayUnion, writeBatch,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { getMessaging, getToken, onMessage, isSupported } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-messaging.js";
import { firebaseConfig, VAPID_KEY, PUSH_URL, ADMIN_EMAIL, APP_VERSION } from "./config.js";

const fb = initializeApp(firebaseConfig);
const auth = getAuth(fb);
auth.languageCode = "pt";
const db = getFirestore(fb);

const H = 3600e3, D = 24 * H;
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const amanha = (hm = "08:00") => { const [h, m] = (hm || "08:00").split(":").map(Number); const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(h || 0, m || 0, 0, 0); return d.getTime(); };

// ---------- estado ----------
let uid = null, me = null, users = {}, tasks = [], notifs = [];
let view = "home", sel = null, tab = "pend", filtro = "meus", avisoTipo = "urg", avisoMin = 60, novaPri = "normal", novaMin = 60, editId = null, delArm = false, busy = false;
let unsubs = [], loaded = { users: false, tasks: false }, pendingHash = location.hash;
let pushOk = false, messaging = null, swReg = null;
// Dentro do APK Android (Capacitor) as notificações vêm pelo sistema do celular, não pelo navegador.
const NATIVO = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
let NPush = null, nativePerm = "prompt";
if (NATIVO) { try { NPush = window.capacitorExports?.registerPlugin ? window.capacitorExports.registerPlugin("PushNotifications") : window.Capacitor.Plugins?.PushNotifications || null; } catch { NPush = null; } }
const APK_URL = "https://github.com/zikabus/zikabus-tarefas/releases/download/apk/zikabus-tarefas.apk";

const U = (id) => users[id] || { nome: "?" };
const isSup = (u) => u && (u.papel === "sup" || u.papel === "admin");
const pz = (t) => (t.aviso ? t.aviso.ate : t.prazo);
const fmt = (t) => { const d = new Date(t), hoje = new Date(), am = new Date(); am.setDate(am.getDate() + 1); const hh = d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }); if (d.toDateString() === hoje.toDateString()) return "hoje, " + hh; if (d.toDateString() === am.toDateString()) return "amanhã, " + hh; return d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" }) + ", " + hh; };
const status = (t) => { if (t.feito) return ["Entregue", "c-done", "done"]; if (pz(t) < Date.now()) return ["Parada perdida", "c-late", "late"]; if (t.aviso && t.aviso.tipo === "urg") return ["Embarque urgente", "c-urg", "urg"]; if (t.aviso) return ["Até amanhã", "c-am", "am"]; return ["No horário", "c-ok", "ok"]; };
const lineNo = (bid) => { const ids = Object.entries(users).filter(([, u]) => u.papel === "bol").sort((a, b) => (a[1].criado || 0) - (b[1].criado || 0)).map(([id]) => id); const n = ids.indexOf(bid) + 1; return String(n || 0).padStart(2, "0"); };
let openLines = new Set(), eventos = [], novaTipo = "", tipoF = "", relMes = null, evSel = null, evEdit = null, evPreset = "";
const TIPOS = { adm: "Administrativo", did: "Material didático", eve: "Evento", pes: "Pesquisa" };
const tipoChip = (k) => (k && TIPOS[k] ? `<span class="tipo t-${k}">${TIPOS[k]}</span>` : "");
const REP = { sem: "toda semana", mes: "todo mês" };
const ckProg = (t) => (t.check && t.check.length ? `${t.check.filter((c) => c.ok).length}/${t.check.length}` : "");
const fmtDia = (t) => new Date(t).toLocaleDateString("pt-BR", { weekday: "short", day: "2-digit", month: "2-digit" }).replace(".", "") + " " + new Date(t).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
const mesNome = (d) => d.toLocaleDateString("pt-BR", { month: "long", year: "numeric" });
const toast = (tit, txt) => { const el = document.getElementById("toast"); el.innerHTML = `<div class="toast" role="status"><div class="dot"></div><div><b style="font-size:14px">${esc(tit)}</b><div style="font-size:14px">${esc(txt)}</div></div></div>`; clearTimeout(toast.t); toast.t = setTimeout(() => (el.innerHTML = ""), 4000); };
const fail = (e) => { console.error(e); toast("Algo deu errado", e?.code === "permission-denied" ? "Você não tem permissão pra isso." : "Confira a internet e tente de novo."); };

// ---------- notificações ----------
async function notify(to, tit, txt, taskId) {
  if (!to || to === uid) return;
  try {
    const r = await addDoc(collection(db, "notifs"), { to, tit, txt, taskId: taskId || "", por: uid, em: Date.now(), lida: false });
    const tok = await auth.currentUser.getIdToken();
    fetch(PUSH_URL, { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + tok }, body: JSON.stringify({ notifId: r.id }) }).catch(() => {});
  } catch (e) { console.warn("notificação", e); }
}
const admins = () => Object.entries(users).filter(([, u]) => u.papel === "admin" && u.ativo).map(([id]) => id);

async function setupNativePush(ask) {
  try {
    let p = await NPush.checkPermissions();
    if (ask && p.receive !== "granted" && p.receive !== "denied") p = await NPush.requestPermissions();
    nativePerm = p.receive;
    if (p.receive !== "granted") { render(); return false; }
    if (!setupNativePush.bound) {
      setupNativePush.bound = true;
      NPush.addListener("registration", (t) => { if (uid && t.value) setDoc(doc(db, "pushTokens", uid), { tokens: arrayUnion(t.value) }, { merge: true }).catch(() => {}); });
      NPush.addListener("pushNotificationReceived", (n) => toast(n.title || "Aviso", n.body || ""));
      NPush.addListener("pushNotificationActionPerformed", (a) => { const id = a.notification?.data?.taskId; pendingHash = id ? "#t-" + id : "#avisos"; if (loaded.tasks) openHash(); });
    }
    await NPush.register();
    if (ask) toast("Notificações ativadas", "Você vai receber os avisos neste celular.");
    render(); return true;
  } catch (e) { console.warn("push nativo", e); if (ask) toast("Não deu pra ativar", "Confira as permissões do app nas configurações do celular."); return false; }
}

async function setupPush(ask) {
  if (NATIVO) return NPush ? setupNativePush(ask) : false;
  if (!pushOk) return false;
  try {
    if (ask && Notification.permission === "default") await Notification.requestPermission();
    if (Notification.permission !== "granted") { render(); return false; }
    messaging = messaging || getMessaging(fb);
    const t = await getToken(messaging, { vapidKey: VAPID_KEY, serviceWorkerRegistration: swReg });
    if (t) await setDoc(doc(db, "pushTokens", uid), { tokens: arrayUnion(t) }, { merge: true });
    if (!setupPush.bound) { setupPush.bound = true; onMessage(messaging, (p) => toast(p.notification?.title || "Aviso", p.notification?.body || "")); }
    if (ask) toast("Notificações ativadas", "Você vai receber os avisos neste celular.");
    render();
    return true;
  } catch (e) { console.warn("push", e); if (ask) toast("Não deu pra ativar", "Tente de novo ou confira as permissões do navegador."); return false; }
}

// ---------- ícones e cabeçalho ----------
const ic = { tasks: '<path d="M9 11l3 3 8-8"/><path d="M20 12v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h9"/>', bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0"/>', team: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7"/>', user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>', key: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>', back: '<path d="M15 18l-6-6 6-6"/>', plus: '<path d="M12 5v14M5 12h14"/>', bus: '<rect x="3" y="5" width="18" height="11" rx="2"/><path d="M3 10h18"/><circle cx="7.5" cy="18.5" r="1.5"/><circle cx="16.5" cy="18.5" r="1.5"/>', route: '<circle cx="6" cy="19" r="2"/><circle cx="18" cy="5" r="2"/><path d="M8 19h8a3 3 0 0 0 0-6H8a3 3 0 0 1 0-6h8"/>', check: '<path d="M20 6 9 17l-5-5"/>', cal: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 11h18"/>', rep: '<path d="M17 2l4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="M7 22l-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/>', list: '<path d="M9 6h11M9 12h11M9 18h11"/><path d="M4 6l1 1 2-2M4 12l1 1 2-2M4 18l1 1 2-2"/>', chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>', pin: '<path d="M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z"/><circle cx="12" cy="10" r="2.5"/>', moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>', eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>', arrow: '<path d="M5 12h14"/><path d="M13 6l6 6-6 6"/>' };
const svg = (n, s = 22) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ic[n]}</svg>`;
const head = (t, s, back, noAcc) => `<div class="top">${back ? `<button class="icon" data-go="${back}" aria-label="Voltar">${svg("back")}</button>` : ""}<div style="flex:1">${back ? "" : `<img class="logo" src="logo.png" alt="ZikaBus LabMóvel">`}${s ? `<div class="sub">${esc(s)}</div>` : ""}<h1>${esc(t)}</h1></div>${back || noAcc ? "" : `<button class="icon" data-go="conta" aria-label="Minha conta">${svg("user", 20)}</button>`}</div>`;
const unread = () => notifs.filter((n) => !n.lida).length;
function nav() {
  const it = isSup(me) ? [["home", "Frota", "bus"], ["agenda", "Agenda", "cal"], ["avisos", "Avisos", "bell"]].concat(me.papel === "admin" ? [["admin", "Admin", "key"]] : []) : [["home", "Minha rota", "route"], ["agenda", "Agenda", "cal"], ["avisos", "Avisos", "bell"]];
  const on = (v) => view === v || (v === "agenda" && ["evento", "novoEvento"].includes(view)) || (v === "home" && view === "relatorio");
  const n = unread();
  return `<nav class="bar"><div>${it.map(([v, l, i]) => `<button data-go="${v}" class="${on(v) ? "on" : ""}">${svg(i)}${l}${i === "bell" && n ? `<span class="badge">${n}</span>` : ""}</button>`).join("")}</div></nav>`;
}
const busSide = `<div class="bus" aria-hidden="true"><div class="body"></div><div class="wins"><i></i><i></i><i></i><i></i><i></i></div><div class="door"></div><div class="wh w1"></div><div class="wh w2"></div></div>`;
const hero = (top, main, inner = "", bus = true) => `<header class="hero"><div class="row" style="align-items:center"><img class="logo-w" src="logo-branco.png" alt="ZikaBus LabMóvel"><button class="icon dk" data-go="conta" aria-label="Minha conta">${svg("user", 20)}</button></div>${top || main ? `<div class="sign"><span class="led s1">${esc(top)}</span><span class="led s2"><span class="${main.length > 22 ? "mq" : ""}">${esc(main)}</span></span></div>` : ""}${inner}${bus ? busSide : ""}</header>`;
const top2 = (led, title, back = "home", noAcc = false) => `<header class="hero compact"><div class="row" style="align-items:center;gap:10px">${back ? `<button class="icon dk" data-go="${back}" aria-label="Voltar">${svg("back")}</button>` : `<img class="logo-w" src="logo-branco.png" alt="ZikaBus LabMóvel">`}<span class="led" style="color:var(--mint);font-size:18px;flex:1;text-align:${back ? "left" : "right"}">${esc(led)}</span>${back || noAcc ? "" : `<button class="icon dk" data-go="conta" aria-label="Minha conta">${svg("user", 20)}</button>`}</div>${title ? `<h1 class="h1 w">${esc(title)}</h1>` : ""}</header>`;
const vistoTxt = (t) => { if (t.feito) return ""; if (t.aviso) return t.aviso.visto ? `Aviso visto ${fmt(t.aviso.visto)}` : "Aviso ainda não visto"; return t.visto ? `Vista ${fmt(t.visto)}` : "Ainda não vista"; };
// Bolsista: marca como vistas as tarefas e avisos que apareceram na tela dele.
function marcarVistos() {
  if (!me || isSup(me) || marcarVistos.busy) return;
  const falta = tasks.filter((t) => !t.feito && (!t.visto || (t.aviso && !t.aviso.visto)));
  if (!falta.length) return;
  marcarVistos.busy = true;
  setTimeout(() => {
    const b = writeBatch(db), agora = Date.now();
    falta.forEach((t) => { const up = {}; if (!t.visto) up.visto = agora; if (t.aviso && !t.aviso.visto) up["aviso.visto"] = agora; b.update(doc(db, "tasks", t.id), up); });
    b.commit().catch(() => {}).finally(() => (marcarVistos.busy = false));
  }, 800);
}
function stop(t) {
  const [l, , k] = status(t);
  let extra = t.aviso && !t.feito ? `Aviso de ${esc(U(t.aviso.por).nome)}${t.aviso.msg ? ": " + esc(t.aviso.msg) : ""}` : "por " + esc(U(t.por).nome);
  if (isSup(me) && !t.feito) extra += ` · <span class="seen ${/não/.test(vistoTxt(t)) ? "no" : ""}">${svg("eye", 13)} ${vistoTxt(t)}</span>`;
  return `<button class="stop ${k}" data-task="${esc(t.id)}"><span class="pin">${k === "done" ? svg("check", 12) : ""}</span><span class="tk"><span class="row"><span class="led tag">${l.toUpperCase()}</span><span class="when">${t.feito ? fmt(t.feito) : "até " + fmt(pz(t))}</span></span><b>${esc(t.tit)}</b>${t.tipo || ckProg(t) || t.rep ? `<span class="meta">${tipoChip(t.tipo)}${ckProg(t) ? `<span class="mini">${svg("list", 13)} ${ckProg(t)}</span>` : ""}${t.rep ? `<span class="mini">${svg("rep", 13)} ${REP[t.rep]}</span>` : ""}</span>` : ""}<span class="sub">${extra}</span></span></button>`;
}
function taskCard(t) { const [s, c] = status(t); return `<button class="card task" data-task="${esc(t.id)}"><span class="row"><b>${esc(t.tit)}</b><span class="chip ${c}">${s}</span></span><span class="sub">${t.feito ? "Concluída " + fmt(t.feito) : "Prazo: " + fmt(pz(t))} · por ${esc(U(t.por).nome)}</span></button>`; }
function pushCard() {
  if (NATIVO) {
    if (!NPush || nativePerm === "granted") return "";
    if (nativePerm === "denied") return `<div class="card hint">As notificações do app estão bloqueadas. Libere em Configurações → Apps → ZikaBus Tarefas → Notificações.</div>`;
    return `<div class="card" style="display:flex;flex-direction:column;gap:10px"><b>Ative as notificações</b><span class="hint">Assim os avisos chegam no celular mesmo com o app fechado.</span><button class="btn" id="pushOn">Ativar notificações</button></div>`;
  }
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent), standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone;
  if (!pushOk) return ios && !standalone ? `<div class="card hint">Pra receber notificações no iPhone, toque em <b>Compartilhar → Adicionar à Tela de Início</b> e abra o app por lá.</div>` : "";
  if (Notification.permission === "default") return `<div class="card" style="display:flex;flex-direction:column;gap:10px"><b>Ative as notificações</b><span class="hint">Assim os avisos chegam no celular mesmo com o app fechado.</span><button class="btn" id="pushOn">Ativar notificações</button></div>`;
  if (Notification.permission === "denied") return `<div class="card hint">As notificações estão bloqueadas neste aparelho. Libere nas configurações do navegador pra receber os avisos.</div>`;
  return "";
}

// ---------- telas ----------
const V = {
  login() {
    return `<header class="hero"><img class="logo-w" src="logo-branco.png" alt="ZikaBus LabMóvel" style="height:26px"><div class="sign"><span class="led s1">LABMÓVEL ZIKABUS · TAREFAS DA EQUIPE</span><span class="led s2">BEM-VINDO A BORDO</span></div><img class="busimg" src="img/onibus.webp" alt="Ônibus do LabMóvel ZikaBus" width="720" height="247"></header><div class="main">
<form id="fLogin" class="card form"><div class="field"><label for="le">E-mail</label><input id="le" type="email" autocomplete="username" required></div><div class="field"><label for="ls">Senha</label><input id="ls" type="password" autocomplete="current-password" required></div><p class="err" id="lerr"></p><button class="btn">${svg("arrow", 20)} Embarcar</button></form>
<div class="card sub">Não tem conta ou esqueceu a senha? Fale com a supervisão.</div>${!NATIVO && /android/i.test(navigator.userAgent) ? `<a class="btn sec" href="${APK_URL}" style="display:flex;align-items:center;justify-content:center;text-decoration:none">Baixar o app (APK Android)</a>` : ""}<div class="ver">Versão ${esc(verLabel())}</div></div>`;
  },
  semAcesso() {
    return `<div class="main" style="padding-top:64px"><img src="logo.png" alt="ZikaBus LabMóvel" class="logo" style="height:auto;width:200px;margin:0 auto 18px"><div class="card"><b>${me && me.ativo === false ? "Conta desativada" : "Sem acesso"}</b><p class="sub">${me && me.ativo === false ? "Sua conta foi desativada. Fale com a supervisão." : "Esse login ainda não faz parte da equipe. Fale com a supervisão."}</p></div><button class="btn sec" id="logout">Sair</button></div>`;
  },
  home() {
    if (!isSup(me)) {
      const pend = tasks.filter((t) => !t.feito).sort((a, b) => (b.aviso ? 1 : 0) - (a.aviso ? 1 : 0) || pz(a) - pz(b)), done = tasks.filter((t) => t.feito).sort((a, b) => b.feito - a.feito);
      const next = pend[0]; marcarVistos();
      const ini = new Date(); ini.setHours(0, 0, 0, 0); ini.setDate(ini.getDate() - ((ini.getDay() + 6) % 7)); const fim = ini.getTime() + 7 * D;
      const sem = tasks.filter((t) => (t.prazo >= ini.getTime() && t.prazo < fim) || (t.feito && t.feito >= ini.getTime() && t.feito < fim)), semOk = sem.filter((t) => t.feito).length;
      const pct = sem.length ? Math.round((semOk / sem.length) * 100) : 0;
      const viagem = sem.length ? `<div class="trip${semOk === sem.length ? " fimv" : ""}"><div class="row" style="align-items:baseline"><span class="led" style="font-size:18px;color:var(--pri)">${semOk === sem.length ? "FIM DE VIAGEM!" : "VIAGEM DA SEMANA"}</span><span class="sub">${semOk} de ${sem.length} paradas</span></div><div class="road"><i style="width:${pct}%"></i><span class="busico" style="left:calc(${pct}% - ${pct * 0.3}px)">${svg("bus", 26)}</span><span class="flag">${svg("pin", 18)}</span></div>${semOk === sem.length ? '<img class="ilu" src="img/fim-viagem.jpg" alt="" width="400" height="230"><span class="sub" style="color:var(--ok);font-weight:600">Todas as paradas da semana cumpridas. Boa viagem!</span>' : ""}</div>` : "";
      return hero(`LINHA ${lineNo(uid)} · ${me.nome.toUpperCase()}${next ? " · PRÓXIMA PARADA" : ""}`, next ? next.tit.toUpperCase() : "SEM PARADAS PENDENTES") + `<div class="main">${pushCard()}
${viagem}<div class="row" style="align-items:baseline;padding-top:6px"><h1 class="h1">Minha rota</h1><span class="sub">${pend.length} ${pend.length === 1 ? "parada" : "paradas"} · ${done.length} ${done.length === 1 ? "feita" : "feitas"}</span></div>
<div class="seg" role="tablist"><button class="${tab === "pend" ? "on" : ""}" data-tab="pend">Pendentes (${pend.length})</button><button class="${tab === "done" ? "on" : ""}" data-tab="done">Entregues (${done.length})</button></div>
${(tab === "pend" ? pend : done).length ? `<div class="route">${(tab === "pend" ? pend : done).map(stop).join("")}</div>` : `<div class="empty"><img class="ilu" src="img/${tab === "pend" ? "sem-pendente" : "sem-entrega"}.jpg" alt="" width="400" height="240"><b>${tab === "pend" ? "Nenhuma parada pendente" : "Nenhuma entrega ainda"}</b><span class="sub">${tab === "pend" ? "Quando a supervisão criar uma tarefa, ela aparece aqui." : "As tarefas entregues ficam guardadas aqui."}</span></div>`}</div>`;
    }
    const bols = Object.entries(users).filter(([, u]) => u.papel === "bol" && u.ativo && (filtro === "todos" || u.sup === uid)).sort((a, b) => lineNo(a[0]).localeCompare(lineNo(b[0])));
    const ts = tasks.filter((t) => bols.some(([id]) => id === t.bol)), n = Date.now();
    const late = ts.filter((t) => !t.feito && pz(t) < n).length, hoje = ts.filter((t) => !t.feito && pz(t) >= n && new Date(pz(t)).toDateString() === new Date().toDateString()).length, done = ts.filter((t) => t.feito).length;
    const pad = (x) => String(x).padStart(2, "0");
    const counters = `<div class="row" style="align-items:center"><h1 class="h1 w">Painel da frota</h1><span class="led" style="color:var(--mint);font-size:18px">${me.papel === "admin" ? "ADMIN" : "SUPERVISÃO"}</span></div><div class="leds"><div><span class="led" style="color:var(--ora)">${pad(late)}</span><small>Atrasadas</small></div><div><span class="led" style="color:var(--yel)">${pad(hoje)}</span><small>Chegam hoje</small></div><div><span class="led" style="color:var(--mint)">${pad(done)}</span><small>Entregues</small></div></div>`;
    const line = ([bid, b]) => {
      const bt = tasks.filter((t) => t.bol === bid && (!tipoF || t.tipo === tipoF)), pend = bt.filter((t) => !t.feito).sort((x, y) => pz(x) - pz(y)), dn = bt.filter((t) => t.feito).sort((x, y) => x.feito - y.feito);
      const track = [...dn, ...pend].slice(-8), prog = bt.length ? Math.round((dn.length / bt.length) * 100) : 0, nx = pend[0], open = openLines.has(bid);
      const [nl, , nk] = nx ? status(nx) : [];
      return `<div class="line"><div class="row" style="align-items:center;gap:10px"><span class="led num">${lineNo(bid)}</span><b style="flex:1;font-size:16px">${esc(b.nome)}</b><span class="sub">com ${esc(U(b.sup).nome)}</span></div>
${track.length > 1 ? `<div class="track"><i style="width:calc(${prog}% - 20px)"></i>${track.map((t) => `<span class="dot ${status(t)[2]}"></span>`).join("")}</div>` : ""}
${nx ? `<div class="nextbar ${nk}"><button class="nx" data-task="${esc(nx.id)}"><b>${nl}:</b> ${esc(nx.tit)} · até ${fmt(pz(nx))}<span class="seen ${/não/.test(vistoTxt(nx)) ? "no" : ""}">${svg("eye", 13)} ${vistoTxt(nx)}</span></button><button class="av" data-go="aviso" data-sel="${esc(nx.id)}">Avisar</button></div>` : `<div class="sub" style="color:var(--ok);font-weight:600">${bt.length ? "Linha em dia" : "Sem paradas ainda"}</div>`}
${bt.length ? `<button class="more" data-open="${bid}">${open ? "Esconder paradas" : `Ver todas as paradas (${bt.length})`}</button>` : ""}
${open ? `<div class="route">${[...pend, ...dn.reverse()].map(stop).join("")}</div>` : ""}</div>`;
    };
    return hero("", "", counters, false) + `<div class="main">${pushCard()}<div class="row" style="gap:8px"><div class="seg" style="flex:1"><button class="${filtro === "meus" ? "on" : ""}" data-f="meus">Minhas linhas</button><button class="${filtro === "todos" ? "on" : ""}" data-f="todos">Todas</button></div><button class="fab" data-go="nova" aria-label="Nova tarefa">${svg("plus", 20)}</button></div>
<div class="chips">${[["", "Todas"], ...Object.entries(TIPOS)].map(([k, l]) => `<button class="chip2${tipoF === k ? " on" : ""}" data-tf="${k}">${l}</button>`).join("")}</div>
${bols.map(line).join("") || `<div class="empty">${svg("bus", 40)}<b>${filtro === "meus" ? "Nenhuma linha sua ainda" : "Nenhum bolsista cadastrado"}</b><span class="sub">${filtro === "meus" ? 'Veja as linhas de todos em "Todas".' : me.papel === "admin" ? "Cadastre a equipe na aba Admin." : "Peça pro admin cadastrar a equipe."}</span></div>`}
<button class="btn sec" data-go="relatorio">${svg("chart", 18)} Relatório do mês</button>
<div class="legend"><span><i class="dot done"></i>Entregue</span><span><i class="dot urg"></i>Urgente</span><span><i class="dot late"></i>Atrasada</span><span><i class="dot am"></i>Até amanhã</span><span><i class="dot ok"></i>No horário</span></div></div>`;
  },
  task() {
    const t = tasks.find((x) => x.id === sel); if (!t) return V.home();
    const [l, , k] = status(t), sup = isSup(me);
    return `<div class="top"><button class="icon" data-go="home" aria-label="Voltar">${svg("back")}</button><span class="led" style="font-size:20px;color:var(--pri)">PARADA · LINHA ${lineNo(t.bol)}</span></div><div class="main">
<div class="ticket${t.feito ? " feito" : ""}"><div class="tt ${k}"><span class="led">BILHETE · ${l.toUpperCase()}</span><h2>${esc(t.tit)}</h2>${t.tipo || t.rep ? `<span class="meta">${tipoChip(t.tipo)}${t.rep ? `<span class="mini lt">${svg("rep", 13)} Repete ${REP[t.rep]}</span>` : ""}</span>` : ""}</div>
<div class="tgrid"><div><small>PASSAGEIRO</small><b>${esc(U(t.bol).nome)}</b></div><div><small>EMITIDO POR</small><b>${esc(U(t.por).nome)}</b></div><div><small>${t.feito ? "ENTREGUE" : "CHEGADA"}</small><b class="${t.feito ? "" : k}">${fmt(t.feito || pz(t))}</b></div></div>
<div class="perf"></div>
${t.desc ? `<p class="desc">${esc(t.desc)}</p>` : ""}${t.aviso && !t.feito ? `<p class="desc"><b>Aviso de ${esc(U(t.aviso.por).nome)}:</b> ${t.aviso.msg ? esc(t.aviso.msg) : "entregar até " + fmt(t.aviso.ate)}</p>` : ""}${!t.desc && !(t.aviso && !t.feito) ? '<p class="desc sub">Sem descrição.</p>' : ""}${sup && !t.feito ? `<p class="desc"><span class="seen ${/não/.test(vistoTxt(t)) ? "no" : ""}">${svg("eye", 14)} ${vistoTxt(t)}</span></p>` : ""}
${t.feito ? `<div class="stamp">ENTREGUE ✓</div>` : ""}</div>
${t.check && t.check.length ? `<div class="card ck"><div class="row" style="align-items:center"><b>Checklist</b><span class="sub">${ckProg(t)}</span></div>${t.check.map((c, i) => `<button class="ckitem${c.ok ? " ok" : ""}" data-ck="${i}" ${t.feito ? "disabled" : ""}><span class="box">${c.ok ? svg("check", 14) : ""}</span><span>${esc(c.t)}</span></button>`).join("")}</div>` : ""}
${t.evento && eventos.find((e) => e.id === t.evento) ? (() => { const ev = eventos.find((e) => e.id === t.evento); return `<button class="card evlink" data-ev="${esc(ev.id)}">${svg("cal", 18)}<span><b>${esc(ev.tit)}</b><span class="sub">${fmtDia(ev.data)}${ev.local ? " · " + esc(ev.local) : ""}</span></span></button>`; })() : ""}
${t.feito ? `<div class="card"><b>Entrega</b><div><a href="${esc(t.link)}" target="_blank" rel="noopener">Abrir no Drive</a></div>${t.obs ? `<div class="sub">${esc(t.obs)}</div>` : ""}</div>${sup ? `<div><label for="dv">Pedir ajuste (opcional)</label><textarea id="dv" rows="2" placeholder="O que precisa mudar?"></textarea></div><button class="btn sec" id="devolver">Devolver para ajuste</button>` : ""}`
        : sup ? `<button class="btn urg" data-go="aviso" data-sel="${esc(t.id)}">Dar aviso</button>`
          : `<form id="fDone"><div class="field"><label for="dl">Link da entrega (Google Drive)</label><input id="dl" type="url" placeholder="https://drive.google.com/…" required><div class="sub" style="margin-top:6px">Suba o PDF, Word ou Excel na sua pasta do Drive do Zika e cole o link.</div></div><div class="field"><label for="do">Recado pra supervisão (opcional)</label><textarea id="do" rows="2"></textarea></div><p class="err" id="derr"></p><button class="btn">${svg("arrow", 20)} Desembarcar: entregar tarefa</button><p class="sub" style="text-align:center;margin:8px 0 0">Ao entregar, a supervisão recebe o aviso.</p></form>`}
${sup ? `<div style="display:flex;gap:8px"><button class="btn sec" data-go="nova" data-edit="${esc(t.id)}">Editar</button><button class="btn sec" id="excluir" style="color:var(--urg)">Excluir</button></div>` : ""}</div>`;
  },
  aviso() {
    const t = tasks.find((x) => x.id === sel); if (!t) return V.home();
    return top2("AVISO DE EMBARQUE · LINHA " + lineNo(t.bol), "Dar aviso") + `<div class="main"><div class="card"><div class="sub">Tarefa de ${esc(U(t.bol).nome)}</div><b>${esc(t.tit)}</b>${t.aviso ? `<div class="sub" style="margin-top:6px">Já tem aviso até ${fmt(t.aviso.ate)} · ${t.aviso.visto ? "visto " + fmt(t.aviso.visto) : "ainda não visto"}</div>` : ""}</div>
<button class="opt a ${avisoTipo === "am" ? "on" : ""}" data-tipo="am"><span><b>Preciso até amanhã</b><div class="sub">Você escolhe o horário (padrão 8h).</div></span></button>
${avisoTipo === "am" ? `<div><label for="ah">Até que horas amanhã?</label><input id="ah" type="time" value="08:00"></div>` : ""}
<button class="opt u ${avisoTipo === "urg" ? "on" : ""}" data-tipo="urg"><span><b>Urgente</b><div class="sub">O mais breve possível.</div></span></button>
${avisoTipo === "urg" ? `<div class="pills">${[30, 60, 120].map((m) => `<button data-min="${m}" class="${avisoMin === m ? "on" : ""}">${m < 60 ? m + " min" : m / 60 + " h"}</button>`).join("")}</div>` : ""}
<div><label for="am">Mensagem (opcional)</label><textarea id="am" rows="2" placeholder="Ex.: preciso pra prestação de contas"></textarea></div>
<button class="btn" id="sendAviso">Enviar aviso</button></div>`;
  },
  nova() {
    const E = editId && tasks.find((x) => x.id === editId);
    const bols = Object.entries(users).filter(([, u]) => u.papel === "bol" && u.ativo).sort((a, b) => a[1].nome.localeCompare(b[1].nome));
    if (!bols.length) return top2("NOVO BILHETE", "Nova tarefa") + `<div class="main"><div class="card sub">Ainda não tem bolsista cadastrado. ${me.papel === "admin" ? "Cadastre na aba Admin." : "Peça pro admin cadastrar."}</div></div>`;
    const d = E ? new Date(E.prazo) : new Date(Date.now() + D); if (!E) d.setMinutes(0);
    const iso = new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 16);
    return top2(E ? "EDITAR BILHETE" : "NOVO BILHETE", E ? "Editar tarefa" : "Nova tarefa") + `<form class="main" id="fNova"><div class="card form"><div class="field"><label for="nb">Bolsista</label><select id="nb">${bols.map(([id, b]) => `<option value="${id}" ${E && E.bol === id ? "selected" : ""}>${esc(b.nome)}</option>`).join("")}</select></div><div class="field"><label for="nt">Título</label><input id="nt" required maxlength="120" value="${E ? esc(E.tit) : ""}"></div><div class="field"><label for="nd">Descrição</label><textarea id="nd" rows="3" maxlength="2000">${E ? esc(E.desc) : ""}</textarea></div>
<div class="field"><span style="font-size:14px;font-weight:600;display:block;margin-bottom:6px">Prioridade</span><div class="pills" id="npri"><button type="button" data-np="normal" class="on">Normal</button><button type="button" data-np="am">Até amanhã</button><button type="button" data-np="urg">Urgente</button></div></div>
<div class="field" id="npw"><label for="np">Prazo</label><input id="np" type="datetime-local" value="${iso}"></div>
<div class="field" id="nhw" hidden><label for="nh">Até que horas amanhã?</label><input id="nh" type="time" value="08:00"></div>
<div class="field" id="nmw" hidden><span style="font-size:14px;font-weight:600;display:block;margin-bottom:6px">Entregar em</span><div class="pills" id="nmin">${[30, 60, 120].map((m) => `<button type="button" data-nm="${m}" class="${m === 60 ? "on" : ""}">${m < 60 ? m + " min" : m / 60 + " h"}</button>`).join("")}</div></div>
<div class="sub" id="nhint" style="margin:-4px 0 4px"></div>
<div class="field"><span style="font-size:14px;font-weight:600;display:block;margin-bottom:6px">Etiqueta</span><div class="chips" id="ntp">${[["", "Nenhuma"], ...Object.entries(TIPOS)].map(([k, l]) => `<button type="button" class="chip2${(E ? E.tipo || "" : novaTipo) === k ? " on" : ""}" data-tp="${k}">${l}</button>`).join("")}</div></div>
<div class="field"><label for="nc">Checklist <span class="sub" style="font-weight:400">(opcional, um item por linha)</span></label><textarea id="nc" rows="3" placeholder="Ex.:&#10;Lupas&#10;Larvas no pote&#10;Cartazes">${E && E.check ? esc(E.check.map((c) => c.t).join("\n")) : ""}</textarea></div>
<div class="field"><label for="nr">Repetir</label><select id="nr"><option value="">Não repete</option><option value="sem" ${E && E.rep === "sem" ? "selected" : ""}>Toda semana</option><option value="mes" ${E && E.rep === "mes" ? "selected" : ""}>Todo mês</option></select><div class="sub" style="margin-top:6px">Depois do prazo, o app cria a próxima sozinho.</div></div>
${eventos.length ? `<div class="field"><label for="ne">Viagem ou evento</label><select id="ne"><option value="">Nenhum</option>${eventos.filter((ev) => ev.data > Date.now() - 2 * D || (E && E.evento === ev.id)).sort((a, b) => a.data - b.data).map((ev) => `<option value="${esc(ev.id)}" ${(E ? E.evento : evPreset) === ev.id ? "selected" : ""}>${esc(ev.tit)} · ${fmtDia(ev.data)}</option>`).join("")}</select></div>` : ""}
</div><button class="btn">${E ? "Salvar alterações" : "Emitir bilhete: criar tarefa"}</button></form>`;
  },
  relatorio() {
    if (!isSup(me)) return V.home();
    const m = relMes || new Date(new Date().getFullYear(), new Date().getMonth(), 1), ini = m.getTime(), fim = new Date(m.getFullYear(), m.getMonth() + 1, 1).getTime();
    const doMes = tasks.filter((t) => t.prazo >= ini && t.prazo < fim);
    const bols = Object.entries(users).filter(([, u]) => u.papel === "bol").sort((a, b) => a[1].nome.localeCompare(b[1].nome));
    const linhas = bols.map(([id, b]) => { const ts = doMes.filter((t) => t.bol === id), ent = ts.filter((t) => t.feito), noPrazo = ent.filter((t) => t.feito <= t.prazo).length, atrasoEnt = ent.length - noPrazo, pendAtr = ts.filter((t) => !t.feito && pz(t) < Date.now()).length, pend = ts.filter((t) => !t.feito).length; return { id, nome: b.nome, total: ts.length, ent: ent.length, noPrazo, atrasoEnt, pend, pendAtr, pct: ent.length ? Math.round((noPrazo / ts.length) * 100) : 0 }; }).filter((x) => x.total);
    relatorio.dados = { m, linhas, doMes };
    const tot = linhas.reduce((a, x) => ({ total: a.total + x.total, ent: a.ent + x.ent, noPrazo: a.noPrazo + x.noPrazo }), { total: 0, ent: 0, noPrazo: 0 });
    return top2("RELATÓRIO", "Relatório do mês") + `<div class="main">
<div class="row" style="align-items:center"><button class="icon" data-mes="-1" aria-label="Mês anterior">${svg("back")}</button><b style="flex:1;text-align:center">${mesNome(m).replace(/^./, (c) => c.toUpperCase())}</b><button class="icon" data-mes="1" aria-label="Próximo mês" style="transform:scaleX(-1)">${svg("back")}</button></div>
<div class="leds lt"><div><span class="led">${tot.total}</span><small>Tarefas</small></div><div><span class="led">${tot.ent}</span><small>Entregues</small></div><div><span class="led">${tot.total ? Math.round((tot.noPrazo / tot.total) * 100) : 0}%</span><small>No prazo</small></div></div>
${linhas.length ? `<div class="card rel"><table><thead><tr><th>Bolsista</th><th>Tarefas</th><th>Entregues</th><th>No prazo</th><th>Pendentes</th></tr></thead><tbody>${linhas.map((x) => `<tr><td>${esc(x.nome)}</td><td>${x.total}</td><td>${x.ent}</td><td>${x.pct}%</td><td>${x.pend}${x.pendAtr ? ` <span class="seen no">(${x.pendAtr} atras.)</span>` : ""}</td></tr>`).join("")}</tbody></table></div>
<div class="row" style="gap:8px"><button class="btn sec" id="csv">Baixar planilha</button><button class="btn sec" id="imprimir">Imprimir / PDF</button></div>` : `<div class="empty">${svg("chart", 40)}<b>Sem tarefas nesse mês</b><span class="sub">O relatório usa o prazo das tarefas.</span></div>`}</div>`;
  },
  agenda() {
    const agora = Date.now() - 12 * H, prox = eventos.filter((e) => e.data >= agora).sort((a, b) => a.data - b.data), pass = eventos.filter((e) => e.data < agora).sort((a, b) => b.data - a.data).slice(0, 10);
    const card = (e) => { const d = new Date(e.data), eu = (e.equipe || []).includes(uid), lt = tasks.filter((t) => t.evento === e.id), ok = lt.filter((t) => t.feito).length;
      return `<button class="evcard${eu ? " eu" : ""}" data-ev="${esc(e.id)}"><span class="evdate"><span class="led d">${String(d.getDate()).padStart(2, "0")}</span><span class="led m">${d.toLocaleDateString("pt-BR", { month: "short" }).replace(".", "").toUpperCase()}</span></span><span class="evinfo"><b>${esc(e.tit)}</b><span class="sub">${fmtDia(e.data)}${e.local ? " · " + esc(e.local) : ""}</span><span class="meta">${eu ? '<span class="tipo t-eve">Você vai</span>' : ""}<span class="mini">${(e.equipe || []).length} na equipe</span>${lt.length ? `<span class="mini">${svg("list", 13)} ${ok}/${lt.length} tarefas</span>` : ""}</span></span></button>`; };
    return top2("AGENDA DO ÔNIBUS", "Viagens e eventos", null) + `<div class="main">${isSup(me) ? `<button class="btn" data-go="novoEvento">${svg("plus", 18)} Nova viagem ou evento</button>` : ""}
${prox.length ? prox.map(card).join("") : `<div class="empty">${svg("cal", 40)}<b>Nenhuma viagem marcada</b><span class="sub">${isSup(me) ? "Cadastre os eventos do ZikaBus aqui." : "Quando a supervisão marcar uma viagem, ela aparece aqui."}</span></div>`}
${pass.length ? `<span class="led" style="font-size:18px;color:var(--mut);margin-top:6px">JÁ ACONTECERAM</span>${pass.map(card).join("")}` : ""}</div>`;
  },
  evento() {
    const e = eventos.find((x) => x.id === evSel); if (!e) return V.agenda();
    const lt = tasks.filter((t) => t.evento === e.id).sort((a, b) => (a.feito ? 1 : 0) - (b.feito ? 1 : 0) || pz(a) - pz(b));
    return top2("VIAGEM · " + fmtDia(e.data).toUpperCase(), e.tit, "agenda") + `<div class="main">
<div class="card"><div class="list"><div><span class="sub" style="flex:1">Quando</span><b>${fmtDia(e.data)}</b></div>${e.local ? `<div><span class="sub" style="flex:1">Onde</span><b>${esc(e.local)}</b></div>` : ""}<div><span class="sub" style="flex:1">Equipe</span><b style="text-align:right">${(e.equipe || []).map((id) => esc(U(id).nome)).join(", ") || "—"}</b></div></div>${e.obs ? `<p class="sub" style="white-space:pre-line;margin:8px 0 0">${esc(e.obs)}</p>` : ""}</div>
<span class="led" style="font-size:18px;color:var(--pri)">PREPARAÇÃO (${lt.filter((t) => t.feito).length}/${lt.length})</span>
${lt.length ? `<div class="route">${lt.map(stop).join("")}</div>` : `<div class="card sub">Nenhuma tarefa ligada a esta viagem${isSup(me) ? " ainda" : ""}.</div>`}
${isSup(me) ? `<button class="btn" data-go="nova" data-evp="${esc(e.id)}">${svg("plus", 18)} Criar tarefa pra esta viagem</button><div style="display:flex;gap:8px"><button class="btn sec" data-go="novoEvento" data-eve="${esc(e.id)}">Editar</button><button class="btn sec" id="excluirEv" style="color:var(--urg)">Excluir</button></div>` : ""}</div>`;
  },
  novoEvento() {
    if (!isSup(me)) return V.agenda();
    const E = evEdit && eventos.find((x) => x.id === evEdit);
    const d = E ? new Date(E.data) : new Date(Date.now() + 7 * D); if (!E) d.setHours(8, 0, 0, 0);
    const iso = new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 16);
    const pessoas = Object.entries(users).filter(([, u]) => u.ativo).sort((a, b) => a[1].nome.localeCompare(b[1].nome));
    return top2(E ? "EDITAR VIAGEM" : "NOVA VIAGEM", E ? "Editar viagem" : "Nova viagem ou evento", "agenda") + `<form class="main" id="fEvento"><div class="card form">
<div class="field"><label for="et">Nome</label><input id="et" required maxlength="100" placeholder="Ex.: Feira de Ciências em Matinhos" value="${E ? esc(E.tit) : ""}"></div>
<div class="field"><label for="ed">Data e hora da saída</label><input id="ed" type="datetime-local" required value="${iso}"></div>
<div class="field"><label for="el">Local</label><input id="el" maxlength="100" value="${E ? esc(E.local || "") : ""}"></div>
<div class="field"><span style="font-size:14px;font-weight:600;display:block;margin-bottom:6px">Quem vai</span><div class="pick">${pessoas.map(([id, u]) => `<label class="pk"><input type="checkbox" name="eq" value="${id}" ${E && (E.equipe || []).includes(id) ? "checked" : ""}><span>${esc(u.nome)}</span></label>`).join("")}</div></div>
<div class="field"><label for="eo">Observações</label><textarea id="eo" rows="3" maxlength="1000">${E ? esc(E.obs || "") : ""}</textarea></div>
</div><button class="btn">${E ? "Salvar viagem" : "Marcar viagem"}</button></form>`;
  },
  avisos() {
    const ns = [...notifs].sort((a, b) => b.em - a.em).slice(0, 60);
    const h = top2("PAINEL DE AVISOS", "Avisos", null) + `<div class="main">${pushCard()}${ns.map((n) => `<button class="note${n.lida ? "" : " new"}" ${n.taskId ? `data-task="${esc(n.taskId)}"` : ""}><span class="led when">${esc(fmt(n.em).toUpperCase())}</span><b>${esc(n.tit)}</b><span>${esc(n.txt)}</span></button>`).join("") || `<div class="empty"><img class="ilu" src="img/sem-aviso.jpg" alt="" width="400" height="240"><b>Nenhum aviso ainda</b><span class="sub">Os avisos da equipe aparecem aqui.</span></div>`}</div>`;
    const novas = ns.filter((n) => !n.lida);
    if (novas.length && !V.marking) { V.marking = true; setTimeout(() => { const b = writeBatch(db); novas.forEach((n) => b.update(doc(db, "notifs", n.id), { lida: true })); b.commit().catch(() => {}).finally(() => (V.marking = false)); }, 300); }
    return h;
  },
  admin() {
    if (me.papel !== "admin") return V.home();
    const ps = Object.entries(users).filter(([id]) => id !== uid).sort((a, b) => a[1].nome.localeCompare(b[1].nome));
    const sups = Object.entries(users).filter(([, u]) => isSup(u) && u.ativo);
    return top2("TRIPULAÇÃO", "Equipe e contas", null) + `<div class="main"><form class="card form" id="fUser"><b style="display:block;margin-bottom:10px">Cadastrar pessoa</b><div class="field"><label for="un">Nome</label><input id="un" required maxlength="60"></div><div class="field"><label for="ue">E-mail</label><input id="ue" type="email" required></div><div class="field"><label for="us">Senha padrão</label><input id="us" value="zikabus2027" required minlength="6"></div><div class="field"><label for="up">Papel</label><select id="up"><option value="bol">Bolsista</option><option value="sup">Supervisor</option></select></div><div class="field" id="usupw"><label for="usup">Supervisor responsável</label><select id="usup">${sups.map(([id, s]) => `<option value="${id}">${esc(s.nome)}</option>`).join("")}</select></div><p class="err" id="uerr"></p><button class="btn">Criar conta</button><div class="sub" style="margin-top:8px">No primeiro acesso, o app pede pra pessoa criar a própria senha.</div></form>
<span class="led" style="font-size:20px;color:var(--pri)">TRIPULAÇÃO (${ps.length})</span><div class="card list">${ps.map(([id, u]) => `<div><div style="flex:1 1 100%"><b style="font-size:15px">${esc(u.nome)}</b><div class="sub">${esc(u.email)} · ${u.papel === "bol" ? "Bolsista" : "Supervisor(a)"}${u.ativo ? "" : " · desativado"}</div></div>${u.papel === "bol" ? `<label class="sub" style="flex:1 1 100%;margin:0;font-weight:400" for="sup-${id}">Supervisor responsável</label><select id="sup-${id}" data-supof="${id}" style="flex:1 1 100%;min-height:44px">${sups.map(([sid, s]) => `<option value="${sid}" ${sid === u.sup ? "selected" : ""}>${esc(s.nome)}</option>`).join("")}</select>` : ""}<button class="btn sec sm" style="flex:1" data-reset="${id}">Enviar e-mail de senha</button><button class="btn sec sm" style="flex:1" data-toggle="${id}">${u.ativo ? "Desativar" : "Ativar"}</button>${u.papel !== "admin" ? `<button class="btn sec sm" style="flex:1 1 100%;color:var(--urg)" data-del="${id}">Excluir conta</button>` : ""}</div>`).join("") || '<div class="sub">Ninguém cadastrado ainda.</div>'}</div></div>`;
  },
  conta() {
    const hdr = me.troca ? top2("BEM-VINDO A BORDO", "Crie sua senha", null, true) : top2("MEU BILHETE", "Minha conta");
    return hdr + `<div class="main">${me.troca ? `<div class="alert am">Você entrou com a senha padrão. Crie a sua senha para continuar.</div>` : ""}<div class="card"><b>${esc(me.nome)}</b><div class="sub">${me.papel === "bol" ? "Bolsista · com " + esc(U(me.sup).nome) : me.papel === "admin" ? "Admin" : "Supervisor(a)"} · ${esc(me.email)}</div></div>
<form id="fPass"><div class="field"><label for="pa">Senha atual</label><input id="pa" type="password" required autocomplete="current-password" placeholder="A senha que a supervisão te passou"></div><div class="field"><label for="pn">Nova senha</label><input id="pn" type="password" minlength="6" required autocomplete="new-password" placeholder="Mínimo de 6 caracteres"></div><div class="field"><label for="pc">Repita a nova senha</label><input id="pc" type="password" required autocomplete="new-password"></div><p class="err" id="perr"></p><button class="btn">Salvar nova senha</button></form>
${!NATIVO && /android/i.test(navigator.userAgent) ? `<a class="btn sec" href="${APK_URL}" style="display:flex;align-items:center;justify-content:center;text-decoration:none">Baixar o app (APK Android)</a>` : ""}<div class="card"><b style="display:flex;gap:8px;align-items:center">${svg("moon", 18)} Modo noturno</b><div class="seg" style="margin-top:10px">${[["auto", "Automático"], ["claro", "Claro"], ["escuro", "Escuro"]].map(([k, l]) => `<button class="${tema() === k ? "on" : ""}" data-tema="${k}">${l}</button>`).join("")}</div></div><button class="btn sec" id="logout" style="color:var(--urg)">Sair do app</button><div class="ver">Versão ${esc(verLabel())}${newVer ? ` · nova versão ${esc(newVer.version)} disponível` : " · atualizada"}</div><button class="btn sec" id="checkUpd">Procurar atualização</button></div>`;
  },
};

function render(force = true) {
  const a = document.getElementById("app");
  if (!uid) { a.innerHTML = V.login(); render.shown = ""; return; }
  if (!me || !me.ativo) { a.innerHTML = me === undefined ? '<div class="center">Carregando…</div>' : V.semAcesso(); return; }
  if (!loaded.users || !loaded.tasks) { a.innerHTML = '<div class="center">Carregando…</div>'; render.shown = ""; return; }
  if (me.troca) view = "conta";
  // Atualização do banco não apaga o que a pessoa está digitando: espera ela sair do campo.
  const typing = document.activeElement && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName) && a.contains(document.activeElement);
  if (!force && render.shown === view + sel && (typing || ["nova", "aviso", "conta"].includes(view))) { render.dirty = true; return; }
  render.dirty = false; render.shown = view + sel;
  a.innerHTML = V[view]() + (me.troca ? "" : nav());
}
const go = (v, s) => { view = v; sel = s ?? null; render(); scrollTo(0, 0); };

// ---------- login e dados ----------
function stopAll() { unsubs.forEach((u) => u()); unsubs = []; users = {}; tasks = []; notifs = []; loaded = { users: false, tasks: false }; }

onAuthStateChanged(auth, (user) => {
  stopAll();
  uid = user ? user.uid : null; me = user ? undefined : null; view = "home";
  render();
  if (!user) return;
  unsubs.push(onSnapshot(doc(db, "users", uid), async (snap) => {
    if (!snap.exists()) {
      if (ADMIN_EMAIL && (user.email || "").toLowerCase() === ADMIN_EMAIL.toLowerCase()) {
        try { await setDoc(doc(db, "users", uid), { nome: "Cleiton", email: user.email.toLowerCase(), papel: "admin", ativo: true, troca: false, criado: Date.now() }); return; } catch (e) { console.error(e); }
      }
      me = null; render(); return;
    }
    const first = !me;
    me = snap.data();
    if (first && me.ativo) startData();
    render(first);
  }, () => { me = null; render(); }));
});

function startData() {
  filtro = me.papel === "admin" ? "todos" : "meus"; tab = "pend";
  unsubs.push(onSnapshot(collection(db, "users"), (s) => { users = {}; s.forEach((d) => (users[d.id] = d.data())); loaded.users = true; render(false); }, fail));
  const tq = isSup(me) ? collection(db, "tasks") : query(collection(db, "tasks"), where("bol", "==", uid));
  unsubs.push(onSnapshot(tq, (s) => { tasks = s.docs.map((d) => ({ id: d.id, ...d.data() })); loaded.tasks = true; render(false); openHash(); }, fail));
  unsubs.push(onSnapshot(collection(db, "eventos"), (s) => { eventos = s.docs.map((d) => ({ id: d.id, ...d.data() })); render(false); }, () => {}));
  unsubs.push(onSnapshot(query(collection(db, "notifs"), where("to", "==", uid)), (s) => {
    const before = notifs.length; notifs = s.docs.map((d) => ({ id: d.id, ...d.data() }));
    if (before && notifs.length > before && document.visibilityState === "visible") { const n = [...notifs].sort((a, b) => b.em - a.em)[0]; if (n && !n.lida) toast(n.tit, n.txt); }
    render(false);
  }, fail));
  if (NATIVO ? !!NPush : pushOk && Notification.permission === "granted") setupPush(false);
}
function openHash() {
  const h = pendingHash || location.hash; pendingHash = "";
  if (!h) return;
  history.replaceState(null, "", location.pathname);
  if (h.startsWith("#t-") && tasks.some((t) => t.id === h.slice(3))) go("task", h.slice(3));
  else if (h === "#avisos") go("avisos");
}
document.addEventListener("focusout", () => setTimeout(() => { if (render.dirty && !["nova", "aviso", "conta"].includes(view) && !document.activeElement?.matches?.("input,textarea,select")) render(); }, 0));
addEventListener("hashchange", () => { pendingHash = location.hash; if (loaded.tasks) openHash(); });

// ---------- cliques ----------
document.addEventListener("click", async (e) => {
  const b = e.target.closest("button,[data-go]"); if (!b) return; const d = b.dataset;
  if (d.go) { if (d.go === "aviso") { avisoTipo = "urg"; avisoMin = 60; } if (d.go === "nova") { novaPri = "normal"; novaMin = 60; editId = d.edit || null; evPreset = d.evp || ""; novaTipo = editId ? (tasks.find((t) => t.id === editId)?.tipo || "") : ""; }
    if (d.go === "novoEvento") evEdit = d.eve || null;
    if (d.go === "relatorio") relMes = null; delArm = false; go(d.go, d.sel ?? (d.go === "aviso" ? sel : null)); return; }
  if (d.task) { if (tasks.some((t) => t.id === d.task)) go("task", d.task); return; }
  if (d.tf !== undefined) { tipoF = d.tf; render(); return; }
  if (d.tp !== undefined) { novaTipo = d.tp; document.querySelectorAll("#ntp button").forEach((x) => x.classList.toggle("on", x === b)); return; }
  if (d.mes) { const m = relMes || new Date(new Date().getFullYear(), new Date().getMonth(), 1); relMes = new Date(m.getFullYear(), m.getMonth() + +d.mes, 1); render(); return; }
  if (d.ev) { evSel = d.ev; go("evento"); return; }
  if (d.tema) { setTema(d.tema); render(); return; }
  if (b.id === "csv") { baixarCSV(); return; }
  if (b.id === "imprimir") { try { window.print(); } catch { toast("Não deu pra imprimir aqui", "Abra o app no navegador do computador pra imprimir."); } return; }
  if (d.open) { openLines.has(d.open) ? openLines.delete(d.open) : openLines.add(d.open); render(); return; }
  if (d.tab) { tab = d.tab; render(); return; }
  if (d.f) { filtro = d.f; render(); return; }
  if (d.np) { novaPri = d.np; document.querySelectorAll("#npri button").forEach((x) => x.classList.toggle("on", x === b)); document.getElementById("npw").hidden = d.np !== "normal"; document.getElementById("nmw").hidden = d.np !== "urg"; document.getElementById("nhw").hidden = d.np !== "am"; document.getElementById("nhint").textContent = d.np === "am" ? "O bolsista recebe como aviso, com prazo pra amanhã no horário escolhido." : d.np === "urg" ? "O bolsista recebe como aviso urgente, no topo do app." : ""; return; }
  if (d.nm) { novaMin = +d.nm; document.querySelectorAll("#nmin button").forEach((x) => x.classList.toggle("on", x === b)); return; }
  if (d.tipo) { avisoTipo = d.tipo; render(); return; }
  if (d.min) { avisoMin = +d.min; render(); return; }
  if (b.id === "pushOn") { setupPush(true); return; }
  if (b.id === "logout") { signOut(auth); return; }
  if (busy) return;
  try {
    busy = true;
    if (b.id === "sendAviso") {
      const t = tasks.find((x) => x.id === sel); if (!t) return;
      const ate = avisoTipo === "urg" ? Date.now() + avisoMin * 6e4 : amanha(document.getElementById("ah")?.value);
      const msg = document.getElementById("am").value.trim().slice(0, 300);
      await updateDoc(doc(db, "tasks", t.id), { aviso: { tipo: avisoTipo, ate, msg, por: uid } });
      notify(t.bol, (avisoTipo === "urg" ? "Aviso urgente de " : "Aviso de ") + me.nome, t.tit + " · entregar até " + fmt(ate) + (msg ? " · " + msg : ""), t.id);
      toast("Aviso enviado", "Notificação enviada para " + U(t.bol).nome + "."); go("home"); return;
    }
    if (d.ck !== undefined) {
      const t = tasks.find((x) => x.id === sel); if (!t || t.feito) return;
      const check = t.check.map((c, i) => (i === +d.ck ? { ...c, ok: !c.ok } : c));
      await updateDoc(doc(db, "tasks", t.id), { check }); return;
    }
    if (b.id === "excluirEv") { if (!delArm) { delArm = true; b.textContent = "Toque de novo pra excluir"; return; } await deleteDoc(doc(db, "eventos", evSel)); delArm = false; toast("Viagem excluída", ""); go("agenda"); return; }
    if (b.id === "excluir") { if (!delArm) { delArm = true; b.textContent = "Toque de novo pra excluir"; return; } await deleteDoc(doc(db, "tasks", sel)); delArm = false; toast("Tarefa excluída", ""); go("home"); return; }
    if (b.id === "devolver") {
      const t = tasks.find((x) => x.id === sel); const m = document.getElementById("dv").value.trim().slice(0, 300);
      await updateDoc(doc(db, "tasks", t.id), { feito: deleteField(), link: deleteField(), obs: deleteField(), prazo: Math.max(t.prazo, amanha()) });
      notify(t.bol, "Tarefa devolvida por " + me.nome, t.tit + (m ? " · " + m : " · precisa de ajuste"), t.id);
      toast("Tarefa devolvida", "Voltou pra lista de pendentes de " + U(t.bol).nome + "."); go("home"); return;
    }
    if (d.reset) { const u = U(d.reset); await sendPasswordResetEmail(auth, u.email); toast("E-mail enviado", u.nome + " vai receber um link pra criar uma senha nova."); return; }
    if (d.del) {
      const u = U(d.del), n = tasks.filter((t) => t.bol === d.del).length;
      if (isSup(u) && Object.values(users).some((x) => x.papel === "bol" && x.ativo && x.sup === d.del)) { toast("Antes, troque o supervisor", "Passe os bolsistas de " + u.nome + " para outro supervisor."); return; }
      if (delArm !== d.del) { delArm = d.del; b.textContent = n ? `Toque de novo: apaga a conta e ${n} tarefa${n > 1 ? "s" : ""}` : "Toque de novo pra excluir de vez"; return; }
      delArm = false; b.textContent = "Excluindo…";
      const tok = await auth.currentUser.getIdToken();
      const res = await fetch(PUSH_URL + "excluir-conta", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + tok }, body: JSON.stringify({ uid: d.del }) }).then((x) => x.json()).catch(() => ({ erro: "sem conexão" }));
      if (res.ok) toast("Conta excluída", u.nome + " foi removido" + (res.tarefas ? ` junto com ${res.tarefas} tarefa${res.tarefas > 1 ? "s" : ""}.` : "."));
      else toast("Não deu pra excluir", res.erro || "Tente de novo.");
      render(); return;
    }
    if (d.toggle) {
      const u = U(d.toggle);
      if (u.ativo && isSup(u) && Object.values(users).some((x) => x.papel === "bol" && x.ativo && x.sup === d.toggle)) { toast("Antes, troque o supervisor", "Passe os bolsistas de " + u.nome + " para outro supervisor."); return; }
      await updateDoc(doc(db, "users", d.toggle), { ativo: !u.ativo }); return;
    }
  } catch (err) { fail(err); } finally { busy = false; }
});

document.addEventListener("change", async (e) => {
  if (e.target.id === "up") document.getElementById("usupw").style.display = e.target.value === "bol" ? "" : "none";
  if (e.target.dataset.supof) { try { await updateDoc(doc(db, "users", e.target.dataset.supof), { sup: e.target.value }); toast("Supervisor alterado", U(e.target.dataset.supof).nome + " agora fica com " + U(e.target.value).nome + "."); } catch (err) { fail(err); } }
});

// ---------- formulários ----------
document.addEventListener("submit", async (e) => {
  e.preventDefault(); const f = e.target, v = (id) => document.getElementById(id).value.trim();
  const btn = f.querySelector("button:not([type=button])"); if (busy) return; busy = true; if (btn) btn.disabled = true;
  try {
    if (f.id === "fLogin") {
      try { await signInWithEmailAndPassword(auth, v("le"), document.getElementById("ls").value); }
      catch (err) { document.getElementById("lerr").textContent = err.code === "auth/too-many-requests" ? "Muitas tentativas. Espere um pouco e tente de novo." : err.code === "auth/network-request-failed" ? "Sem internet. Confira a conexão." : "E-mail ou senha incorretos."; }
      return;
    }
    if (f.id === "fDone") {
      const l = v("dl");
      if (!/^https:\/\/(drive|docs)\.google\.com\//.test(l)) { document.getElementById("derr").textContent = "Cole um link do Google Drive (drive.google.com ou docs.google.com)."; return; }
      const t = tasks.find((x) => x.id === sel);
      await updateDoc(doc(db, "tasks", t.id), { feito: Date.now(), link: l, obs: v("do").slice(0, 500), aviso: deleteField() });
      new Set([me.sup, t.por, ...admins()]).forEach((id) => notify(id, "Tarefa concluída", me.nome + " concluiu: " + t.tit, t.id));
      chegada(); go("home"); return;
    }
    if (f.id === "fNova") {
      const prazo = novaPri === "urg" ? Date.now() + novaMin * 6e4 : novaPri === "am" ? amanha(v("nh")) : new Date(v("np")).getTime();
      if (!prazo) { toast("Falta o prazo", "Escolha a data e a hora de entrega."); return; }
      const E0 = editId && tasks.find((x) => x.id === editId);
      const itens = v("nc").split("\n").map((x) => x.trim()).filter(Boolean).slice(0, 30);
      const check = itens.map((t) => ({ t: t.slice(0, 120), ok: !!(E0 && E0.check && E0.check.find((c) => c.t === t && c.ok)) }));
      const data = { bol: v("nb"), tit: v("nt"), desc: v("nd"), prazo, tipo: novaTipo, rep: v("nr"), evento: document.getElementById("ne")?.value || "", check };
      const aviso = novaPri !== "normal" ? { tipo: novaPri, ate: prazo, msg: "", por: uid } : null;
      if (editId) {
        await updateDoc(doc(db, "tasks", editId), { ...data, aviso: aviso || deleteField(), visto: deleteField() });
        notify(data.bol, "Tarefa alterada por " + me.nome, data.tit + " · prazo " + fmt(prazo), editId);
        const id = editId; editId = null; toast("Tarefa atualizada", "O bolsista foi avisado da mudança."); go("task", id); return;
      }
      const r = await addDoc(collection(db, "tasks"), { ...data, por: uid, criado: Date.now(), ...(aviso ? { aviso } : {}) });
      notify(data.bol, (novaPri === "urg" ? "Tarefa urgente de " : "Nova tarefa de ") + me.nome, data.tit + " · prazo " + fmt(prazo), r.id);
      toast("Tarefa criada", "Notificação enviada para " + U(data.bol).nome + "."); go("home"); return;
    }
    if (f.id === "fEvento") {
      const equipe = [...document.querySelectorAll('input[name="eq"]:checked')].map((x) => x.value);
      const data = { tit: v("et"), data: new Date(v("ed")).getTime(), local: v("el"), obs: v("eo"), equipe };
      if (!data.data) { toast("Falta a data", "Escolha a data e a hora da saída."); return; }
      if (evEdit) {
        const antes = eventos.find((e) => e.id === evEdit)?.equipe || [];
        await updateDoc(doc(db, "eventos", evEdit), data);
        equipe.filter((id) => !antes.includes(id)).forEach((id) => notify(id, "Você vai na viagem", data.tit + " · " + fmtDia(data.data), ""));
        evSel = evEdit; evEdit = null; toast("Viagem atualizada", ""); go("evento"); return;
      }
      const r = await addDoc(collection(db, "eventos"), { ...data, por: uid, criado: Date.now() });
      equipe.forEach((id) => notify(id, "Você vai na viagem", data.tit + " · " + fmtDia(data.data), ""));
      evSel = r.id; toast("Viagem marcada", equipe.length ? "A equipe foi avisada." : ""); go("evento"); return;
    }
    if (f.id === "fUser") {
      const er = document.getElementById("uerr"), em = v("ue").toLowerCase(), p = v("up");
      if (Object.values(users).some((u) => u.email === em)) { er.textContent = "Já existe uma pessoa com esse e-mail."; return; }
      const sec = initializeApp(firebaseConfig, "cadastro-" + Date.now()); const sAuth = getAuth(sec);
      try {
        const cred = await createUserWithEmailAndPassword(sAuth, em, v("us"));
        await setDoc(doc(db, "users", cred.user.uid), { nome: v("un"), email: em, papel: p, ...(p === "bol" ? { sup: v("usup") } : {}), ativo: true, troca: true, criado: Date.now() });
        toast("Conta criada", "Passe o e-mail e a senha padrão pra pessoa."); render();
      } catch (err) {
        er.textContent = err.code === "auth/email-already-in-use" ? "Esse e-mail já tem login no Firebase. Se for alguém que já saiu, fale comigo pra reativar." : err.code === "auth/weak-password" ? "A senha padrão precisa ter pelo menos 6 caracteres." : err.code === "auth/invalid-email" ? "E-mail inválido." : "Não deu pra criar. Tente de novo.";
        console.error(err);
      } finally { await signOut(sAuth).catch(() => {}); deleteApp(sec).catch(() => {}); }
      return;
    }
    if (f.id === "fPass") {
      const er = document.getElementById("perr"), pa = document.getElementById("pa").value, pn = document.getElementById("pn").value, pc = document.getElementById("pc").value;
      if (pn.length < 6) { er.textContent = "A nova senha precisa ter pelo menos 6 caracteres."; return; }
      if (pn !== pc) { er.textContent = "As duas senhas novas não são iguais."; return; }
      if (pn === pa) { er.textContent = "Escolha uma senha diferente da atual."; return; }
      try { await reauthenticateWithCredential(auth.currentUser, EmailAuthProvider.credential(auth.currentUser.email, pa)); }
      catch { er.textContent = "A senha atual não confere."; return; }
      await updatePassword(auth.currentUser, pn);
      if (me.troca) await updateDoc(doc(db, "users", uid), { troca: false });
      toast("Senha alterada", "Use a nova senha no próximo acesso."); go("home"); return;
    }
  } catch (err) { fail(err); } finally { busy = false; if (btn && btn.isConnected) btn.disabled = false; }
});

// ---------- relatório em planilha ----------
function baixarCSV() {
  const d = V.relatorio.dados || relatorio.dados; if (!d) return;
  const q = (x) => `"${String(x ?? "").replace(/"/g, '""')}"`;
  const linhas = [["Relatório de tarefas · " + mesNome(d.m)], [], ["Bolsista", "Tarefas", "Entregues", "No prazo", "Entregues com atraso", "Pendentes", "% no prazo"],
    ...d.linhas.map((x) => [x.nome, x.total, x.ent, x.noPrazo, x.atrasoEnt, x.pend, x.pct + "%"]), [],
    ["Tarefa", "Bolsista", "Etiqueta", "Prazo", "Entregue em", "Situação", "Link"],
    ...d.doMes.sort((a, b) => a.prazo - b.prazo).map((t) => [t.tit, U(t.bol).nome, TIPOS[t.tipo] || "", new Date(t.prazo).toLocaleString("pt-BR"), t.feito ? new Date(t.feito).toLocaleString("pt-BR") : "", t.feito ? (t.feito <= t.prazo ? "No prazo" : "Com atraso") : pz(t) < Date.now() ? "Atrasada" : "Pendente", t.link || ""])];
  const csv = "\ufeff" + linhas.map((l) => l.map(q).join(";")).join("\r\n");
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  a.download = "relatorio-zikabus-" + d.m.getFullYear() + "-" + String(d.m.getMonth() + 1).padStart(2, "0") + ".csv";
  document.body.appendChild(a); a.click(); a.remove(); toast("Planilha baixada", "Abre no Excel ou no Google Planilhas.");
}
const relatorio = V.relatorio;

// ---------- modo noturno ----------
function tema() { try { return localStorage.getItem("zbt-tema") || "auto"; } catch { return "auto"; } }
function aplicarTema() { const t = tema(), escuro = t === "escuro" || (t === "auto" && matchMedia("(prefers-color-scheme: dark)").matches); document.documentElement.toggleAttribute("data-noite", escuro); document.querySelector('meta[name="theme-color"]')?.setAttribute("content", escuro ? "#0E1A33" : "#1E3866"); }
function setTema(t) { try { localStorage.setItem("zbt-tema", t); } catch {} aplicarTema(); }
matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change", aplicarTema);
aplicarTema();

// ---------- ônibus chegando quando o bolsista entrega ----------
function chegada() {
  const el = document.createElement("div"); el.className = "arrive"; el.setAttribute("role", "status");
  el.innerHTML = `<div class="road2"><span class="busmove">${svg("bus", 56)}</span></div><span class="led">PARADA CUMPRIDA!</span><span>A supervisão foi avisada.</span>`;
  document.body.appendChild(el); setTimeout(() => el.classList.add("out"), 1700); setTimeout(() => el.remove(), 2100);
}

// ---------- versão e atualização ----------
let newVer = null;
const verLabel = () => (APP_VERSION.startsWith("__") ? "de teste" : APP_VERSION);
async function checkUpdate(manual) {
  if (APP_VERSION.startsWith("__")) { if (manual) toast("Versão de teste", "Sem atualização pra procurar."); return; }
  try {
    const v = await (await fetch("version.json?t=" + Date.now(), { cache: "no-store" })).json();
    newVer = v.version && v.version !== APP_VERSION ? v : null;
    const box = document.getElementById("upd");
    box.innerHTML = newVer ? `<div class="upd" role="status"><div style="flex:1"><b>Nova versão ${esc(newVer.version)}</b>${newVer.notas ? `<div style="opacity:.9">${esc(newVer.notas)}</div>` : ""}</div><button id="doUpd">Atualizar</button></div>` : "";
    if (manual && !newVer) toast("Tudo certo", "Você já está na versão mais nova (" + APP_VERSION + ").");
    if (view === "conta") render();
  } catch (e) { if (manual) toast("Sem internet", "Não deu pra procurar atualização agora."); }
}
async function doUpdate() {
  document.getElementById("upd").innerHTML = '<div class="upd">Atualizando…</div>';
  try { await swReg?.update(); const ks = await caches.keys(); await Promise.all(ks.map((k) => caches.delete(k))); } catch {}
  location.reload();
}
document.addEventListener("click", (e) => { if (e.target.closest("#doUpd")) doUpdate(); if (e.target.closest("#checkUpd")) checkUpdate(true); });
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") checkUpdate(false); });
setInterval(() => checkUpdate(false), 30 * 60e3);
checkUpdate(false);

// ---------- instalação e atualização ----------
(async () => {
  if ("serviceWorker" in navigator) {
    const hadController = !!navigator.serviceWorker.controller;
    try { swReg = await navigator.serviceWorker.register("./firebase-messaging-sw.js"); swReg.update().catch(() => {}); } catch (e) { console.warn("sw", e); }
    let reloading = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => { if (hadController && !reloading) { reloading = true; location.reload(); } });
  }
  pushOk = !!swReg && (await isSupported().catch(() => false)) && "Notification" in window;
  if (pushOk && uid && me && Notification.permission === "granted") setupPush(false);
  render();
})();
