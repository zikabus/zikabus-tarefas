# ZikaBus Tarefas

App de celular (PWA) pra gestão das tarefas dos bolsistas do LabMóvel ZikaBus.

- **App:** https://zikabus.github.io/zikabus-tarefas/ (pasta `app/`, publicado no GitHub Pages)
- **Banco e login:** Firebase, plano gratuito Spark (projeto `zikabus-tarefas`)
- **Notificações:** servidor gratuito no Cloudflare Workers (pasta `worker/`)
- **Regras de segurança do banco:** `firestore.rules`

Todo envio pra branch `main` publica tudo sozinho pelo GitHub Actions (`.github/workflows/deploy.yml`).

Segredos (só no GitHub, em Settings → Secrets → Actions): `CLOUDFLARE_API_TOKEN` e `FIREBASE_SERVICE_ACCOUNT`.
