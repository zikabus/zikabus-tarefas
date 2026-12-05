// Configuração pública do app. Nada aqui é segredo: quem protege os dados são as regras do Firestore.
export const firebaseConfig = {
  apiKey: "AIzaSyB5Xm-naQhCCBWgsGnBc06NQ5Pbo1acxtI",
  authDomain: "zikabus-tarefas.firebaseapp.com",
  projectId: "zikabus-tarefas",
  storageBucket: "zikabus-tarefas.firebasestorage.app",
  messagingSenderId: "1527336607",
  appId: "1:1527336607:web:9d56914f8026166b0c5caa"
};

// Chave pública de notificação (Cloud Messaging → Certificados push da Web).
export const VAPID_KEY = "BM4pWVBnwvzkMwGWha63grZs8TTAnG1bimByfQvOXa87m074I8rgVCmM3_pK1-gqYhTi9-Tq1mbdBURsgQwatNc";

// Servidor gratuito (Cloudflare Worker) que dispara as notificações.
export const PUSH_URL = "https://zikabus-push.zikabusufpr.workers.dev/";

// E-mail de login do admin (o único que pode criar contas). Tem que ser igual ao de firestore.rules.
export const ADMIN_EMAIL = "ctnsatano@gmail.com";

// Preenchido sozinho a cada publicação (GitHub Actions). Não precisa mexer.
export const APP_VERSION = "__VERSION__";
