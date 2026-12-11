// Prints the Vapi assistant config built from the current prompt and the shop in the database.
// Usage: pnpm agent:print [--prompt]   (--prompt prints only the system prompt)
import { db } from "@/db/client";
import { loadShopProfile } from "@/db/shop-profile";
import { buildAssistant } from "@/agent/assistant";
import { currentShopId } from "@/lib/shop";

const shop = await loadShopProfile(db, currentShopId());
const assistant = buildAssistant(shop, {
  serverBaseUrl: process.env.PUBLIC_BASE_URL ?? "https://example.invalid",
  credentialId: process.env.VAPI_CREDENTIAL_ID,
});
console.log(process.argv.includes("--prompt") ? assistant.model.messages[0].content : JSON.stringify(assistant, null, 2));
await db.destroy();
