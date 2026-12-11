// Saves the assistant (prompt, tools, server URLs, credential) to Vapi: creates it
// the first time, updates it after, and records its id in .env.local for the demo page.
// Rerun whenever the prompt, the shop data or the public URL changes.
// Usage: PUBLIC_BASE_URL=https://... pnpm agent:sync
import { readFileSync, writeFileSync } from "node:fs";
import { db } from "@/db/client";
import { loadShopProfile } from "@/db/shop-profile";
import { buildAssistant, PROMPT_VERSION } from "@/agent/assistant";
import { currentShopId } from "@/lib/shop";

const ENV_FILE = ".env.local";
const API = "https://api.vapi.ai";

function need(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
}

async function vapi(method: string, path: string, body?: unknown) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${need("VAPI_PRIVATE_KEY")}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Vapi ${method} ${path} failed: ${res.status} ${text}`);
  return text ? JSON.parse(text) : null;
}

function saveEnv(name: string, value: string) {
  const env = readFileSync(ENV_FILE, "utf8");
  const line = `${name}=${value}`;
  const re = new RegExp(`^${name}=.*$`, "m");
  writeFileSync(ENV_FILE, re.test(env) ? env.replace(re, line) : `${env.replace(/\n*$/, "\n")}${line}\n`);
}

const baseUrl = need("PUBLIC_BASE_URL");
if (!baseUrl.startsWith("https://")) throw new Error("PUBLIC_BASE_URL must be https");

const shop = await loadShopProfile(db, currentShopId());
await db.destroy();
const assistant = buildAssistant(shop, { serverBaseUrl: baseUrl, credentialId: need("VAPI_CREDENTIAL_ID") });

// Update the one we made before if it still exists; otherwise create it.
let id = process.env.VAPI_ASSISTANT_ID;
if (id) {
  try {
    await vapi("PATCH", `/assistant/${id}`, assistant);
  } catch (err) {
    if (!String(err).includes(" 404 ")) throw err;
    id = undefined;
  }
}
if (!id) {
  id = (await vapi("POST", "/assistant", assistant)).id as string;
  saveEnv("VAPI_ASSISTANT_ID", id);
}
saveEnv("PUBLIC_BASE_URL", baseUrl);
console.log(`Assistant ${id} synced: prompt ${PROMPT_VERSION}, server ${baseUrl}`);
