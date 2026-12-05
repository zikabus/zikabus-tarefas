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
const status = (t) => { if (t.feito) return ["Concluída", "c-done"]; if (pz(t) < Date.now()) return ["Atrasada", "c-late"]; if (t.aviso && t.aviso.tipo === "urg") return ["Urgente", "c-urg"]; if (t.aviso) return ["Até amanhã", "c-am"]; return ["No prazo", "c-ok"]; };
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
const ic = { tasks: '<path d="M9 11l3 3 8-8"/><path d="M20 12v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h9"/>', bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0"/>', team: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7"/>', user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>', key: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>', back: '<path d="M15 18l-6-6 6-6"/>', plus: '<path d="M12 5v14M5 12h14"/>' };
const svg = (n, s = 22) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ic[n]}</svg>`;
const head = (t, s, back, noAcc) => `<div class="top">${back ? `<button class="icon" data-go="${back}" aria-label="Voltar">${svg("back")}</button>` : ""}<div style="flex:1">${back ? "" : `<img class="logo" src="logo.png" alt="ZikaBus LabMóvel">`}${s ? `<div class="sub">${esc(s)}</div>` : ""}<h1>${esc(t)}</h1></div>${back || noAcc ? "" : `<button class="icon" data-go="conta" aria-label="Minha conta">${svg("user", 20)}</button>`}</div>`;
const unread = () => notifs.filter((n) => !n.lida).length;
function nav() {
  const it = isSup(me) ? [["home", "Equipe", "team"], ["avisos", "Avisos", "bell"]].concat(me.papel === "admin" ? [["admin", "Admin", "key"]] : []) : [["home", "Tarefas", "tasks"], ["avisos", "Avisos", "bell"]];
  const n = unread();
  return `<nav class="bar"><div>${it.map(([v, l, i]) => `<button data-go="${v}" class="${view === v ? "on" : ""}">${svg(i)}${l}${i === "bell" && n ? `<span class="badge">${n}</span>` : ""}</button>`).join("")}</div></nav>`;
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
    return `<div class="main" style="padding-top:48px"><div style="text-align:center;margin-bottom:24px"><img src="logo.png" alt="ZikaBus LabMóvel" class="logo" style="height:auto;width:230px;margin:0 auto 14px"><div style="width:48px;height:4px;border-radius:2px;background:var(--teal);margin:0 auto 12px"></div><h1 style="margin:0;font-size:22px">Tarefas da equipe</h1></div>
<form id="fLogin"><div class="field"><label for="le">E-mail</label><input id="le" type="email" autocomplete="username" required></div><div class="field"><label for="ls">Senha</label><input id="ls" type="password" autocomplete="current-password" required></div><p class="err" id="lerr"></p><button class="btn">Entrar</button></form>
<div class="card sub">Não tem conta ou esqueceu a senha? Fale com a supervisão.</div>${!NATIVO && /android/i.test(navigator.userAgent) ? `<a class="btn sec" href="${APK_URL}" style="display:flex;align-items:center;justify-content:center;text-decoration:none">Baixar o app (APK Android)</a>` : ""}<div class="ver">Versão ${esc(verLabel())}</div></div>`;
  },
  semAcesso() {
    return `<div class="main" style="padding-top:64px"><img src="logo.png" alt="ZikaBus LabMóvel" class="logo" style="height:auto;width:200px;margin:0 auto 18px"><div class="card"><b>${me && me.ativo === false ? "Conta desativada" : "Sem acesso"}</b><p class="sub">${me && me.ativo === false ? "Sua conta foi desativada. Fale com a supervisão." : "Esse login ainda não faz parte da equipe. Fale com a supervisão."}</p></div><button class="btn sec" id="logout">Sair</button></div>`;
  },
  home() {
    if (!isSup(me)) {
      const pend = tasks.filter((t) => !t.feito).sort((a, b) => (b.aviso ? 1 : 0) - (a.aviso ? 1 : 0) || pz(a) - pz(b)), done = tasks.filter((t) => t.feito).sort((a, b) => b.feito - a.feito);
      const av = pend.filter((t) => t.aviso);
      return head("Olá, " + me.nome, "Bolsista") + `<div class="main">${pushCard()}${av.map((t) => `<div class="alert ${t.aviso.tipo === "urg" ? "" : "am"}"><b>${t.aviso.tipo === "urg" ? "Aviso urgente" : "Aviso"} de ${esc(U(t.aviso.por).nome)} · até ${fmt(t.aviso.ate)}</b><div>${esc(t.tit)}${t.aviso.msg ? ": " + esc(t.aviso.msg) : ""}</div></div>`).join("")}
<div class="seg" role="tablist"><button class="${tab === "pend" ? "on" : ""}" data-tab="pend">Pendentes (${pend.length})</button><button class="${tab === "done" ? "on" : ""}" data-tab="done">Concluídas (${done.length})</button></div>
${(tab === "pend" ? pend : done).map(taskCard).join("") || '<div class="card sub">Nada por aqui.</div>'}</div>`;
    }
    const bols = Object.entries(users).filter(([, u]) => u.papel === "bol" && u.ativo && (filtro === "todos" || u.sup === uid)).sort((a, b) => a[1].nome.localeCompare(b[1].nome));
    const ts = tasks.filter((t) => bols.some(([id]) => id === t.bol)), n = Date.now();
    const late = ts.filter((t) => !t.feito && pz(t) < n).length, hoje = ts.filter((t) => !t.feito && pz(t) >= n && new Date(pz(t)).toDateString() === new Date().toDateString()).length, done = ts.filter((t) => t.feito).length;
    return head("Equipe", me.papel === "admin" ? "Admin · Supervisão" : "Supervisão") + `<div class="main">${pushCard()}<button class="btn" data-go="nova">${svg("plus", 18)} Nova tarefa</button>
<div class="stats"><div class="card"><b style="color:var(--urg)">${late}</b><span class="sub">Atrasadas</span></div><div class="card"><b>${hoje}</b><span class="sub">Vencem hoje</span></div><div class="card"><b style="color:var(--ok)">${done}</b><span class="sub">Concluídas</span></div></div>
<div class="seg"><button class="${filtro === "meus" ? "on" : ""}" data-f="meus">Meus bolsistas</button><button class="${filtro === "todos" ? "on" : ""}" data-f="todos">Todos</button></div>
${bols.map(([bid, b]) => { const bt = tasks.filter((t) => t.bol === bid).sort((x, y) => (x.feito ? 1 : 0) - (y.feito ? 1 : 0) || pz(x) - pz(y)); return `<div style="display:flex;flex-direction:column;gap:8px"><div class="row" style="padding:4px 2px 0"><b>${esc(b.nome)}</b><span class="sub">com ${esc(U(b.sup).nome)} · ${bt.filter((t) => !t.feito).length} pendentes</span></div>${bt.map(taskCard).join("") || '<div class="card sub">Sem tarefas.</div>'}</div>`; }).join("") || `<div class="card sub">${filtro === "meus" ? 'Nenhum bolsista seu ainda. Veja em "Todos".' : "Nenhum bolsista cadastrado ainda."}</div>`}</div>`;
  },
  task() {
    const t = tasks.find((x) => x.id === sel); if (!t) return V.home();
    const [s, c] = status(t), sup = isSup(me);
    return head("Tarefa", "", "home") + `<div class="main"><span class="chip ${c}" style="align-self:flex-start">${s}</span><h2 style="margin:0;font-size:22px;line-height:1.25">${esc(t.tit)}</h2>${t.desc ? `<p style="margin:0;color:var(--mut);white-space:pre-line">${esc(t.desc)}</p>` : ""}
<div class="card list"><div><span class="sub" style="flex:1">Bolsista</span><b>${esc(U(t.bol).nome)}</b></div><div><span class="sub" style="flex:1">Criada por</span><b>${esc(U(t.por).nome)}</b></div><div><span class="sub" style="flex:1">Prazo</span><b>${fmt(t.prazo)}</b></div>${t.aviso ? `<div><span class="sub" style="flex:1">Aviso</span><b>até ${fmt(t.aviso.ate)}</b></div>` : ""}</div>
${t.feito ? `<div class="card"><b>Entregue ${fmt(t.feito)}</b><div><a href="${esc(t.link)}" target="_blank" rel="noopener">Abrir no Drive</a></div>${t.obs ? `<div class="sub">${esc(t.obs)}</div>` : ""}</div>${sup ? `<div><label for="dv">Pedir ajuste (opcional)</label><textarea id="dv" rows="2" placeholder="O que precisa mudar?"></textarea></div><button class="btn sec" id="devolver">Devolver para ajuste</button>` : ""}`
        : sup ? `<button class="btn urg" data-go="aviso" data-sel="${esc(t.id)}">Dar aviso</button>`
          : `<form id="fDone"><div class="field"><label for="dl">Link da entrega (Google Drive)</label><input id="dl" type="url" placeholder="https://drive.google.com/…" required><div class="sub" style="margin-top:6px">Suba o PDF, Word ou Excel na sua pasta do Drive do Zika e cole o link.</div></div><div class="field"><label for="do">Observação (opcional)</label><textarea id="do" rows="2"></textarea></div><p class="err" id="derr"></p><button class="btn">Marcar como concluída</button></form>`}
${sup ? `<div style="display:flex;gap:8px"><button class="btn sec" data-go="nova" data-edit="${esc(t.id)}">Editar</button><button class="btn sec" id="excluir" style="color:var(--urg)">Excluir</button></div>` : ""}</div>`;
  },
  aviso() {
    const t = tasks.find((x) => x.id === sel); if (!t) return V.home();
    return head("Dar aviso", "", "home") + `<div class="main"><div class="card"><div class="sub">Tarefa de ${esc(U(t.bol).nome)}</div><b>${esc(t.tit)}</b></div>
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
    if (!bols.length) return head("Nova tarefa", "", "home") + `<div class="main"><div class="card sub">Ainda não tem bolsista cadastrado. ${me.papel === "admin" ? "Cadastre na aba Admin." : "Peça pro admin cadastrar."}</div></div>`;
    const d = E ? new Date(E.prazo) : new Date(Date.now() + D); if (!E) d.setMinutes(0);
    const iso = new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 16);
    return head(E ? "Editar tarefa" : "Nova tarefa", "", "home") + `<form class="main" id="fNova"><div class="field"><label for="nb">Bolsista</label><select id="nb">${bols.map(([id, b]) => `<option value="${id}" ${E && E.bol === id ? "selected" : ""}>${esc(b.nome)}</option>`).join("")}</select></div><div class="field"><label for="nt">Título</label><input id="nt" required maxlength="120" value="${E ? esc(E.tit) : ""}"></div><div class="field"><label for="nd">Descrição</label><textarea id="nd" rows="3" maxlength="2000">${E ? esc(E.desc) : ""}</textarea></div>
<div class="field"><span style="font-size:14px;font-weight:600;display:block;margin-bottom:6px">Prioridade</span><div class="pills" id="npri"><button type="button" data-np="normal" class="on">Normal</button><button type="button" data-np="am">Até amanhã</button><button type="button" data-np="urg">Urgente</button></div></div>
<div class="field" id="npw"><label for="np">Prazo</label><input id="np" type="datetime-local" value="${iso}"></div>
<div class="field" id="nhw" hidden><label for="nh">Até que horas amanhã?</label><input id="nh" type="time" value="08:00"></div>
<div class="field" id="nmw" hidden><span style="font-size:14px;font-weight:600;display:block;margin-bottom:6px">Entregar em</span><div class="pills" id="nmin">${[30, 60, 120].map((m) => `<button type="button" data-nm="${m}" class="${m === 60 ? "on" : ""}">${m < 60 ? m + " min" : m / 60 + " h"}</button>`).join("")}</div></div>
<div class="sub" id="nhint" style="margin:-4px 0 4px"></div>
<button class="btn">${E ? "Salvar alterações" : "Criar tarefa"}</button></form>`;
  },
  avisos() {
    const ns = [...notifs].sort((a, b) => b.em - a.em).slice(0, 60);
    const h = head("Avisos", "Notificações") + `<div class="main">${pushCard()}${ns.map((n) => `<button class="card" ${n.taskId ? `data-task="${esc(n.taskId)}"` : ""} style="display:flex;gap:10px;text-align:left;width:100%;cursor:pointer;${n.lida ? "" : "border-color:var(--pri)"}"><div class="dot"></div><div><b style="font-size:15px">${esc(n.tit)}</b><div style="font-size:14px">${esc(n.txt)}</div><div class="sub">${fmt(n.em)}</div></div></button>`).join("") || '<div class="card sub">Nenhuma notificação ainda.</div>'}</div>`;
    const novas = ns.filter((n) => !n.lida);
    if (novas.length && !V.marking) { V.marking = true; setTimeout(() => { const b = writeBatch(db); novas.forEach((n) => b.update(doc(db, "notifs", n.id), { lida: true })); b.commit().catch(() => {}).finally(() => (V.marking = false)); }, 300); }
    return h;
  },
  admin() {
    if (me.papel !== "admin") return V.home();
    const ps = Object.entries(users).filter(([id]) => id !== uid).sort((a, b) => a[1].nome.localeCompare(b[1].nome));
    const sups = Object.entries(users).filter(([, u]) => isSup(u) && u.ativo);
    return head("Equipe e contas", "Só o admin") + `<div class="main"><form class="card" id="fUser"><b style="display:block;margin-bottom:10px">Cadastrar pessoa</b><div class="field"><label for="un">Nome</label><input id="un" required maxlength="60"></div><div class="field"><label for="ue">E-mail</label><input id="ue" type="email" required></div><div class="field"><label for="us">Senha padrão</label><input id="us" value="zikabus2027" required minlength="6"></div><div class="field"><label for="up">Papel</label><select id="up"><option value="bol">Bolsista</option><option value="sup">Supervisor</option></select></div><div class="field" id="usupw"><label for="usup">Supervisor responsável</label><select id="usup">${sups.map(([id, s]) => `<option value="${id}">${esc(s.nome)}</option>`).join("")}</select></div><p class="err" id="uerr"></p><button class="btn">Criar conta</button><div class="sub" style="margin-top:8px">No primeiro acesso, o app pede pra pessoa criar a própria senha.</div></form>
<b>Pessoas</b><div class="card list">${ps.map(([id, u]) => `<div><div style="flex:1 1 100%"><b style="font-size:15px">${esc(u.nome)}</b><div class="sub">${esc(u.email)} · ${u.papel === "bol" ? "Bolsista" : "Supervisor(a)"}${u.ativo ? "" : " · desativado"}</div></div>${u.papel === "bol" ? `<label class="sub" style="flex:1 1 100%;margin:0;font-weight:400" for="sup-${id}">Supervisor responsável</label><select id="sup-${id}" data-supof="${id}" style="flex:1 1 100%;min-height:44px">${sups.map(([sid, s]) => `<option value="${sid}" ${sid === u.sup ? "selected" : ""}>${esc(s.nome)}</option>`).join("")}</select>` : ""}<button class="btn sec sm" style="flex:1" data-reset="${id}">Enviar e-mail de senha</button><button class="btn sec sm" style="flex:1" data-toggle="${id}">${u.ativo ? "Desativar" : "Ativar"}</button></div>`).join("") || '<div class="sub">Ninguém cadastrado ainda.</div>'}</div></div>`;
  },
  conta() {
    const hdr = me.troca ? head("Minha conta", "", null, true) : head("Minha conta", "", "home");
    return hdr + `<div class="main">${me.troca ? `<div class="alert am">Você entrou com a senha padrão. Crie a sua senha para continuar.</div>` : ""}<div class="card"><b>${esc(me.nome)}</b><div class="sub">${me.papel === "bol" ? "Bolsista · com " + esc(U(me.sup).nome) : me.papel === "admin" ? "Admin" : "Supervisor(a)"} · ${esc(me.email)}</div></div>
<form id="fPass"><div class="field"><label for="pa">Senha atual</label><input id="pa" type="password" required autocomplete="current-password" placeholder="A senha que a supervisão te passou"></div><div class="field"><label for="pn">Nova senha</label><input id="pn" type="password" minlength="6" required autocomplete="new-password" placeholder="Mínimo de 6 caracteres"></div><div class="field"><label for="pc">Repita a nova senha</label><input id="pc" type="password" required autocomplete="new-password"></div><p class="err" id="perr"></p><button class="btn">Salvar nova senha</button></form>
${!NATIVO && /android/i.test(navigator.userAgent) ? `<a class="btn sec" href="${APK_URL}" style="display:flex;align-items:center;justify-content:center;text-decoration:none">Baixar o app (APK Android)</a>` : ""}<button class="btn sec" id="logout" style="color:var(--urg)">Sair do app</button><div class="ver">Versão ${esc(verLabel())}${newVer ? ` · nova versão ${esc(newVer.version)} disponível` : " · atualizada"}</div><button class="btn sec" id="checkUpd">Procurar atualização</button></div>`;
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
  if (d.go) { if (d.go === "aviso") { avisoTipo = "urg"; avisoMin = 60; } if (d.go === "nova") { novaPri = "normal"; novaMin = 60; editId = d.edit || null; } delArm = false; go(d.go, d.sel ?? (d.go === "aviso" ? sel : null)); return; }
  if (d.task) { if (tasks.some((t) => t.id === d.task)) go("task", d.task); return; }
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
    if (b.id === "excluir") { if (!delArm) { delArm = true; b.textContent = "Toque de novo pra excluir"; return; } await deleteDoc(doc(db, "tasks", sel)); delArm = false; toast("Tarefa excluída", ""); go("home"); return; }
    if (b.id === "devolver") {
      const t = tasks.find((x) => x.id === sel); const m = document.getElementById("dv").value.trim().slice(0, 300);
      await updateDoc(doc(db, "tasks", t.id), { feito: deleteField(), link: deleteField(), obs: deleteField(), prazo: Math.max(t.prazo, amanha()) });
      notify(t.bol, "Tarefa devolvida por " + me.nome, t.tit + (m ? " · " + m : " · precisa de ajuste"), t.id);
      toast("Tarefa devolvida", "Voltou pra lista de pendentes de " + U(t.bol).nome + "."); go("home"); return;
    }
    if (d.reset) { const u = U(d.reset); await sendPasswordResetEmail(auth, u.email); toast("E-mail enviado", u.nome + " vai receber um link pra criar uma senha nova."); return; }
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
      toast("Tarefa concluída", "A supervisão foi notificada."); go("home"); return;
    }
    if (f.id === "fNova") {
      const prazo = novaPri === "urg" ? Date.now() + novaMin * 6e4 : novaPri === "am" ? amanha(v("nh")) : new Date(v("np")).getTime();
      if (!prazo) { toast("Falta o prazo", "Escolha a data e a hora de entrega."); return; }
      const data = { bol: v("nb"), tit: v("nt"), desc: v("nd"), prazo };
      const aviso = novaPri !== "normal" ? { tipo: novaPri, ate: prazo, msg: "", por: uid } : null;
      if (editId) {
        await updateDoc(doc(db, "tasks", editId), { ...data, aviso: aviso || deleteField() });
        notify(data.bol, "Tarefa alterada por " + me.nome, data.tit + " · prazo " + fmt(prazo), editId);
        const id = editId; editId = null; toast("Tarefa atualizada", "O bolsista foi avisado da mudança."); go("task", id); return;
      }
      const r = await addDoc(collection(db, "tasks"), { ...data, por: uid, criado: Date.now(), ...(aviso ? { aviso } : {}) });
      notify(data.bol, (novaPri === "urg" ? "Tarefa urgente de " : "Nova tarefa de ") + me.nome, data.tit + " · prazo " + fmt(prazo), r.id);
      toast("Tarefa criada", "Notificação enviada para " + U(data.bol).nome + "."); go("home"); return;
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
