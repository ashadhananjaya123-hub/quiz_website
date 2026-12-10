import crypto from "crypto";
import { supabaseAdmin, isSupabaseConfigured } from "../config/supabase.js";
import { localStore } from "./localStore.js";

function todayIsoDate() {
  return new Date().toISOString().slice(0, 10);
}

export function getAiDailyLimit(overrideLimit = null) {
  if (overrideLimit && Number.isFinite(Number(overrideLimit)) && Number(overrideLimit) > 0) {
    return Math.floor(Number(overrideLimit));
  }
  const envVal = parseInt(process.env.AI_DAILY_LIMIT || "100", 10);
  return Number.isFinite(envVal) && envVal > 0 ? envVal : 100;
}

function stableStringify(val) {
  if (val === null || typeof val !== "object") return JSON.stringify(val);
  if (Array.isArray(val)) return `[${val.map(stableStringify).join(",")}]`;
  const keys = Object.keys(val).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(val[k])}`).join(",")}}`;
}

export function computeAiCacheKey(taskType, model, inputPayload) {
  const canonical = stableStringify({ taskType, model, inputPayload });
  const hash = crypto.createHash("sha256").update(canonical).digest("hex");
  return `${taskType}:${hash}`;
}

export async function getCachedAiOutput(cacheKey) {
  if (!cacheKey) return { hit: false, data: null };

  if (!isSupabaseConfigured) {
    const entries = localStore.get("ai_cache");
    const found = entries.find((e) => e.cache_key === cacheKey);
    if (!found) return { hit: false, data: null };
    found.hit_count = (found.hit_count || 0) + 1;
    found.last_accessed_at = new Date().toISOString();
    localStore.setCollection("ai_cache", entries);
    return { hit: true, data: found.response_json, taskType: found.task_type, model: found.model };
  }

  try {
    const { data, error } = await supabaseAdmin
      .from("ai_cache")
      .select("cache_key, task_type, model, response_json, hit_count")
      .eq("cache_key", cacheKey)
      .maybeSingle();

    if (error || !data) return { hit: false, data: null };

    // Best-effort hit counter bump
    supabaseAdmin
      .from("ai_cache")
      .update({
        hit_count: (data.hit_count || 0) + 1,
        last_accessed_at: new Date().toISOString(),
      })
      .eq("cache_key", cacheKey)
      .then(() => {})
      .catch(() => {});

    return { hit: true, data: data.response_json, taskType: data.task_type, model: data.model };
  } catch {
    return { hit: false, data: null };
  }
}

export async function setCachedAiOutput(cacheKey, taskType, model, responseJson) {
  if (!cacheKey || responseJson === undefined) return;
  const now = new Date().toISOString();

  if (!isSupabaseConfigured) {
    const entries = localStore.get("ai_cache").filter((e) => e.cache_key !== cacheKey);
    entries.push({
      cache_key: cacheKey,
      task_type: taskType,
      model,
      response_json: responseJson,
      hit_count: 0,
      created_at: now,
      last_accessed_at: now,
    });
    // Keep cache bounded to 1000 recent entries in local-db.json
    const trimmed = entries.length > 1000 ? entries.slice(-1000) : entries;
    localStore.setCollection("ai_cache", trimmed);
    return;
  }

  try {
    await supabaseAdmin.from("ai_cache").upsert(
      {
        cache_key: cacheKey,
        task_type: taskType,
        model,
        response_json: responseJson,
        last_accessed_at: now,
      },
      { onConflict: "cache_key" }
    );
  } catch (err) {
    console.warn("[AiGuard] Could not write ai_cache:", err.message);
  }
}

export async function getUserDailyAiUsage(userId, overrideLimit = null) {
  const uid = userId || "default_teacher";
  const date = todayIsoDate();
  const limit = getAiDailyLimit(overrideLimit);

  if (!isSupabaseConfigured) {
    const rows = localStore.get("ai_daily_usage");
    const entry = rows.find((r) => r.user_id === uid && r.usage_date === date);
    const used = entry?.call_count || 0;
    return {
      userId: uid,
      date,
      used,
      limit,
      remaining: Math.max(0, limit - used),
    };
  }

  try {
    const { data } = await supabaseAdmin
      .from("ai_daily_usage")
      .select("call_count")
      .eq("user_id", uid)
      .eq("usage_date", date)
      .maybeSingle();

    const used = data?.call_count || 0;
    return {
      userId: uid,
      date,
      used,
      limit,
      remaining: Math.max(0, limit - used),
    };
  } catch {
    return { userId: uid, date, used: 0, limit, remaining: limit };
  }
}

export async function consumeAiQuota(userId, overrideLimit = null) {
  const uid = userId || "default_teacher";
  const date = todayIsoDate();
  const limit = getAiDailyLimit(overrideLimit);

  if (!isSupabaseConfigured) {
    const rows = localStore.get("ai_daily_usage");
    let entry = rows.find((r) => r.user_id === uid && r.usage_date === date);
    if (!entry) {
      entry = {
        user_id: uid,
        usage_date: date,
        call_count: 0,
        updated_at: new Date().toISOString(),
      };
      rows.push(entry);
    }

    if (entry.call_count >= limit) {
      const err = new Error(`Daily AI call limit reached (${entry.call_count}/${limit}). Please try again tomorrow.`);
      err.status = 429;
      err.quota = { userId: uid, date, used: entry.call_count, limit, remaining: 0, allowed: false };
      throw err;
    }

    entry.call_count += 1;
    entry.updated_at = new Date().toISOString();
    localStore.setCollection("ai_daily_usage", rows);

    return {
      allowed: true,
      userId: uid,
      date,
      used: entry.call_count,
      limit,
      remaining: Math.max(0, limit - entry.call_count),
    };
  }

  // Try atomic RPC first
  try {
    const { data, error } = await supabaseAdmin.rpc("consume_ai_quota", {
      p_user_id: uid,
      p_daily_limit: limit,
    });

    if (!error && Array.isArray(data) && data.length > 0) {
      const row = data[0];
      const quota = {
        allowed: Boolean(row.allowed),
        userId: uid,
        date,
        used: row.used,
        limit: row.daily_limit,
        remaining: row.remaining,
      };
      if (!quota.allowed) {
        const err = new Error(`Daily AI call limit reached (${quota.used}/${quota.limit}). Please try again tomorrow.`);
        err.status = 429;
        err.quota = quota;
        throw err;
      }
      return quota;
    }
  } catch (err) {
    if (err.status === 429) throw err;
  }

  // Fallback table read/upsert if migration RPC wasn't applied yet
  const { data: existing } = await supabaseAdmin
    .from("ai_daily_usage")
    .select("call_count")
    .eq("user_id", uid)
    .eq("usage_date", date)
    .maybeSingle();

  const currentCount = existing?.call_count || 0;
  if (currentCount >= limit) {
    const err = new Error(`Daily AI call limit reached (${currentCount}/${limit}). Please try again tomorrow.`);
    err.status = 429;
    err.quota = { allowed: false, userId: uid, date, used: currentCount, limit, remaining: 0 };
    throw err;
  }

  const nextCount = currentCount + 1;
  await supabaseAdmin.from("ai_daily_usage").upsert(
    {
      user_id: uid,
      usage_date: date,
      call_count: nextCount,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "user_id,usage_date" }
  );

  return {
    allowed: true,
    userId: uid,
    date,
    used: nextCount,
    limit,
    remaining: Math.max(0, limit - nextCount),
  };
}

/**
 * Checks DB AI cache first; on miss, enforces per-user daily AI call limit,
 * invokes generatorFn(), and caches the result in DB.
 */
export async function withAiCacheAndQuota({
  userId,
  taskType,
  model,
  cacheInput,
  dailyLimit = null,
  bypassCache = false,
}, generatorFn) {
  const cacheKey = computeAiCacheKey(taskType, model, cacheInput);

  if (!bypassCache) {
    const cached = await getCachedAiOutput(cacheKey);
    if (cached.hit) {
      const quota = await getUserDailyAiUsage(userId, dailyLimit);
      return { data: cached.data, cached: true, cacheKey, quota };
    }
  }

  const quota = await consumeAiQuota(userId, dailyLimit);
  const data = await generatorFn();
  await setCachedAiOutput(cacheKey, taskType, model, data);

  return { data, cached: false, cacheKey, quota };
}
