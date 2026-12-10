// Server-only. Spam limits for the public contact form.
//  - one solved captcha can be used twice at most (one send plus one retry)
//  - one visitor address can send 5 times an hour
//  - the whole form can send 40 times a day, so a flood cannot bury the inbox
// Counts live in memory and in Supabase, so they hold across server instances.
// If Supabase cannot be reached the form still works on the in-memory counts.
import { createHmac } from "node:crypto";

const RPC_URL = "https://yyfeymmjdlewvdxrzggn.supabase.co/rest/v1/rpc/form_guard_hit";
// Publishable key: designed to be public.
const PUBLIC_KEY = "sb_publishable_VzaFMMklCO7rLrkLOPvuOQ_b_dgVjK9";

const memory = new Map<string, { count: number; reset: number }>();

function memoryHit(key: string, max: number, windowSec: number) {
  const now = Date.now();
  let entry = memory.get(key);
  if (!entry || entry.reset <= now) {
    if (memory.size > 5000) memory.clear();
    entry = { count: 0, reset: now + windowSec * 1000 };
    memory.set(key, entry);
  }
  entry.count += 1;
  return entry.count <= max;
}

async function hit(secret: string, label: string, max: number, windowSec: number) {
  const key = createHmac("sha256", String(secret)).update(label).digest("hex");
  if (!memoryHit(key, max, windowSec)) return false;
  try {
    const res = await fetch(RPC_URL, {
      method: "POST",
      headers: { apikey: PUBLIC_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ p_key: key, p_max: max, p_window: windowSec }),
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) return true;
    return (await res.json()) !== false;
  } catch {
    return true;
  }
}

/** Call after the captcha has been verified and before sending the email. null means go ahead. */
export async function checkFormLimits({ site, secret, ip, token }: { site: string; secret: string; ip: string; token?: string }): Promise<null | "replayed" | "too_many"> {
  if (token && !(await hit(secret, `${site}:token:${captchaId(token)}`, 2, 900))) return "replayed";
  if (!(await hit(secret, `${site}:ip:${ip}`, 5, 3600))) return "too_many";
  if (!(await hit(secret, `${site}:day`, 40, 86400))) return "too_many";
  return null;
}

// The signature identifies a solved challenge however its JSON is re-encoded.
function captchaId(token: string) {
  try {
    const data = JSON.parse(Buffer.from(String(token), "base64").toString("utf8"));
    return String(data.signature).toLowerCase();
  } catch {
    return String(token);
  }
}
