// Publica firestore.rules no projeto usando a chave da conta de serviço (sem firebase-tools).
import { readFileSync } from "node:fs";
import { createSign } from "node:crypto";

let sa = {};
try { sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || "{}"); } catch { console.error("O secret FIREBASE_SERVICE_ACCOUNT não é o arquivo .json da conta de serviço do Firebase."); process.exit(1); }
if (!sa.client_email) { console.error("FIREBASE_SERVICE_ACCOUNT ausente"); process.exit(1); }
const project = sa.project_id;
const b64 = (s) => Buffer.from(s).toString("base64url");

const now = Math.floor(Date.now() / 1000);
const unsigned = b64(JSON.stringify({ alg: "RS256", typ: "JWT" })) + "." + b64(JSON.stringify({
  iss: sa.client_email, scope: "https://www.googleapis.com/auth/cloud-platform https://www.googleapis.com/auth/firebase",
  aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600,
}));
const sig = createSign("RSA-SHA256").update(unsigned).sign(sa.private_key).toString("base64url");
const tr = await fetch("https://oauth2.googleapis.com/token", {
  method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${unsigned}.${sig}` }),
});
const { access_token } = await tr.json();
if (!access_token) { console.error("Não consegui acesso ao Google"); process.exit(1); }
const H = { Authorization: `Bearer ${access_token}`, "Content-Type": "application/json" };
const API = `https://firebaserules.googleapis.com/v1/projects/${project}`;

const content = readFileSync(new URL("../firestore.rules", import.meta.url), "utf8");
const rs = await fetch(`${API}/rulesets`, { method: "POST", headers: H, body: JSON.stringify({ source: { files: [{ name: "firestore.rules", content }] } }) });
const ruleset = await rs.json();
if (!rs.ok) { console.error("Erro nas regras:", JSON.stringify(ruleset)); process.exit(1); }

const relName = `projects/${project}/releases/cloud.firestore`;
let r = await fetch(`${API}/releases/cloud.firestore`, { method: "PATCH", headers: H, body: JSON.stringify({ release: { name: relName, rulesetName: ruleset.name } }) });
if (r.status === 404) r = await fetch(`${API}/releases`, { method: "POST", headers: H, body: JSON.stringify({ name: relName, rulesetName: ruleset.name }) });
if (!r.ok) { console.error("Erro ao publicar:", await r.text()); process.exit(1); }
console.log("Regras publicadas:", ruleset.name);
