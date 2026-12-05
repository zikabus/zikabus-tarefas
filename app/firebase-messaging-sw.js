// Service worker: recebe as notificações com o app fechado e guarda o app pra abrir rápido.
// Sempre busca a versão nova na internet primeiro; só usa a cópia guardada se estiver sem sinal.
importScripts("https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js");
importScripts("https://www.gstatic.com/firebasejs/10.14.1/firebase-messaging-compat.js");

firebase.initializeApp({
  apiKey: "AIzaSyB5Xm-naQhCCBWgsGnBc06NQ5Pbo1acxtI",
  authDomain: "zikabus-tarefas.firebaseapp.com",
  projectId: "zikabus-tarefas",
  storageBucket: "zikabus-tarefas.firebasestorage.app",
  messagingSenderId: "1527336607",
  appId: "1:1527336607:web:9d56914f8026166b0c5caa",
});
firebase.messaging();

const CACHE = "zbt-__VERSION__";
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET" || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith(
    fetch(req, { cache: "no-cache" })
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
        return res;
      })
      .catch(() => caches.match(req).then((r) => r || caches.match("./index.html")))
  );
});
