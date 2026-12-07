import "dotenv/config";
import { createClient } from "@supabase/supabase-js";

let supabaseUrl = process.env.SUPABASE_URL;
if (!supabaseUrl && process.env.SUPABASE_PROJECT_ID) {
  supabaseUrl = `https://${process.env.SUPABASE_PROJECT_ID}.supabase.co`;
}
const supabaseAnonKey = process.env.SUPABASE_ANON_KEY;
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || supabaseAnonKey;

function isValidHttpUrl(value) {
  if (!value || typeof value !== "string") return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export let isSupabaseConfigured = Boolean(isValidHttpUrl(supabaseUrl) && supabaseAnonKey);

if (!isSupabaseConfigured) {
  console.warn(
    "⚠️ Warning: SUPABASE_URL or SUPABASE_ANON_KEY is not configured. Running in Local Mode (local-db.json)."
  );
}

// Client for general operations (uses anon key)
export let supabase = isSupabaseConfigured
  ? createClient(supabaseUrl, supabaseAnonKey, {
      auth: { persistSession: false },
    })
  : null;

// Privileged client for server-side evaluation & administration
export let supabaseAdmin = isSupabaseConfigured
  ? createClient(supabaseUrl, supabaseServiceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
  : null;

export function disableSupabaseFallback(reason) {
  if (!isSupabaseConfigured) return;
  isSupabaseConfigured = false;
  supabase = null;
  supabaseAdmin = null;
  console.warn(`⚠️ Supabase unavailable (${reason}). Falling back to Local Mode (local-db.json).`);
}

export async function verifySupabaseConnectivity() {
  if (!isSupabaseConfigured) return false;
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2500);
    const res = await fetch(`${supabaseUrl.replace(/\/$/, "")}/auth/v1/settings`, {
      headers: { apikey: supabaseAnonKey },
      signal: controller.signal,
    });
    clearTimeout(timeout);
    if (!res.ok && (res.status === 401 || res.status === 403 || res.status >= 500)) {
      disableSupabaseFallback(`HTTP ${res.status}`);
      return false;
    }
    return true;
  } catch (err) {
    disableSupabaseFallback(err?.message || "connection error");
    return false;
  }
}

/**
 * Creates an authenticated Supabase client using a user's JWT Bearer token
 * This respects Row Level Security (RLS) as that user.
 * @param {string} token
 */
export function createAuthenticatedClient(token) {
  if (!isSupabaseConfigured) return null;
  return createClient(supabaseUrl, supabaseAnonKey, {
    global: {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
    auth: { persistSession: false },
  });
}
