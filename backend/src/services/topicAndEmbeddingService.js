import { supabaseAdmin, isSupabaseConfigured } from "../config/supabase.js";
import { localStore } from "./localStore.js";
import {
  embedTextsBatch,
  cosineSimilarity,
  normalizeBloomLevel,
  normalizeTopicList,
} from "./geminiService.js";

export function slugifyTopic(name) {
  return String(name || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 80) || "general-concepts";
}

export async function upsertAndLinkTopicsBatch(teacherId, entries = []) {
  // entries: [{ questionId, topics: string[], bloomLevel?: string, difficulty?: string }]
  if (!Array.isArray(entries) || entries.length === 0) return;

  if (!isSupabaseConfigured) {
    const allTopics = localStore.get("topics");
    const allLinks = localStore.get("question_topics");

    for (const entry of entries) {
      const cleanTopics = normalizeTopicList(entry.topics);
      const questionLinksWithoutCurrent = allLinks.filter((l) => l.question_id !== entry.questionId);
      allLinks.length = 0;
      allLinks.push(...questionLinksWithoutCurrent);

      for (const tName of cleanTopics) {
        const slug = slugifyTopic(tName);
        let topicRow = allTopics.find(
          (t) => t.teacher_id === teacherId && t.slug === slug
        );
        if (!topicRow) {
          topicRow = {
            id: `topic_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            teacher_id: teacherId,
            name: tName,
            slug,
            created_at: new Date().toISOString(),
          };
          allTopics.push(topicRow);
        }
        allLinks.push({
          question_id: entry.questionId,
          topic_id: topicRow.id,
          created_at: new Date().toISOString(),
        });
      }

      if (entry.bloomLevel) {
        localStore.update("questions", entry.questionId, {
          bloom_level: normalizeBloomLevel(entry.bloomLevel, entry.difficulty),
        });
      }
    }

    localStore.setCollection("topics", allTopics);
    localStore.setCollection("question_topics", allLinks);
    return;
  }

  // Supabase PostgreSQL normalized upsert
  const uniqueTopicsBySlug = new Map();
  for (const entry of entries) {
    const cleanTopics = normalizeTopicList(entry.topics);
    for (const tName of cleanTopics) {
      const slug = slugifyTopic(tName);
      if (!uniqueTopicsBySlug.has(slug)) {
        uniqueTopicsBySlug.set(slug, { teacher_id: teacherId, name: tName, slug });
      }
    }
  }

  if (uniqueTopicsBySlug.size > 0) {
    await supabaseAdmin
      .from("topics")
      .upsert(Array.from(uniqueTopicsBySlug.values()), { onConflict: "teacher_id,slug" });
  }

  const { data: topicRows } = await supabaseAdmin
    .from("topics")
    .select("id, name, slug")
    .eq("teacher_id", teacherId)
    .in("slug", Array.from(uniqueTopicsBySlug.keys()));

  const slugToId = new Map((topicRows || []).map((t) => [t.slug, t.id]));
  const questionIds = entries.map((e) => e.questionId).filter(Boolean);

  if (questionIds.length > 0) {
    await supabaseAdmin.from("question_topics").delete().in("question_id", questionIds);
  }

  const linkRows = [];
  for (const entry of entries) {
    const cleanTopics = normalizeTopicList(entry.topics);
    const seenIds = new Set();
    for (const tName of cleanTopics) {
      const tid = slugToId.get(slugifyTopic(tName));
      if (tid && !seenIds.has(tid)) {
        seenIds.add(tid);
        linkRows.push({ question_id: entry.questionId, topic_id: tid });
      }
    }
  }

  if (linkRows.length > 0) {
    await supabaseAdmin.from("question_topics").upsert(linkRows, { onConflict: "question_id,topic_id" });
  }
}

export async function attachTopicsToQuestions(teacherId, questions = []) {
  if (!Array.isArray(questions) || questions.length === 0) return questions;

  if (!isSupabaseConfigured) {
    const topics = localStore.get("topics").filter((t) => t.teacher_id === teacherId);
    const topicMap = new Map(topics.map((t) => [t.id, t.name]));
    const links = localStore.get("question_topics");

    const qTopicNames = new Map();
    for (const l of links) {
      const name = topicMap.get(l.topic_id);
      if (!name) continue;
      if (!qTopicNames.has(l.question_id)) qTopicNames.set(l.question_id, []);
      qTopicNames.get(l.question_id).push(name);
    }

    return questions.map((q) => {
      const linked = qTopicNames.get(q.id);
      return {
        ...q,
        bloom_level: q.bloom_level || normalizeBloomLevel(null, q.difficulty),
        topics: linked && linked.length > 0 ? linked : Array.isArray(q.topics) ? q.topics : [],
      };
    });
  }

  const qIds = questions.map((q) => q.id).filter(Boolean);
  if (qIds.length === 0) return questions;

  const { data: linkRows } = await supabaseAdmin
    .from("question_topics")
    .select("question_id, topics:topics(name)")
    .in("question_id", qIds);

  const qTopicNames = new Map();
  for (const r of linkRows || []) {
    const name = r.topics?.name;
    if (!name) continue;
    if (!qTopicNames.has(r.question_id)) qTopicNames.set(r.question_id, []);
    qTopicNames.get(r.question_id).push(name);
  }

  return questions.map((q) => ({
    ...q,
    bloom_level: q.bloom_level || normalizeBloomLevel(null, q.difficulty),
    topics: qTopicNames.get(q.id) || [],
  }));
}

export async function getTeacherTopicsSummary(teacherId) {
  if (!isSupabaseConfigured) {
    const topics = localStore.get("topics").filter((t) => t.teacher_id === teacherId);
    const questions = localStore.get("questions").filter((q) => q.teacher_id === teacherId);
    const qSet = new Set(questions.map((q) => q.id));
    const links = localStore.get("question_topics").filter((l) => qSet.has(l.question_id));

    const counts = new Map();
    for (const l of links) {
      counts.set(l.topic_id, (counts.get(l.topic_id) || 0) + 1);
    }

    return topics
      .map((t) => ({
        id: t.id,
        name: t.name,
        slug: t.slug,
        questionCount: counts.get(t.id) || 0,
      }))
      .sort((a, b) => b.questionCount - a.questionCount || a.name.localeCompare(b.name));
  }

  const { data: topics } = await supabaseAdmin
    .from("topics")
    .select("id, name, slug, question_topics(count)")
    .eq("teacher_id", teacherId)
    .order("name", { ascending: true });

  return (topics || []).map((t) => ({
    id: t.id,
    name: t.name,
    slug: t.slug,
    questionCount: t.question_topics?.[0]?.count || 0,
  }));
}

export function formatPgVector(arr) {
  return `[${arr.map((v) => Number(v) || 0).join(",")}]`;
}

/**
 * Computes batched 768-d embeddings and detects potential duplicates (> threshold, default 0.85)
 * BEFORE / DURING question save so flagged items are surfaced immediately to the teacher.
 */
export async function embedAndCheckDuplicates({
  teacherId,
  items = [], // [{ question_text, options, excludeId }]
  userId,
  threshold = 0.85,
}) {
  if (!Array.isArray(items) || items.length === 0) return { results: [], quota: null };

  const texts = items.map((it) => String(it.question_text || "").trim());
  const { embeddings, quota } = await embedTextsBatch(texts, { userId: userId || teacherId });

  if (!isSupabaseConfigured) {
    const existing = localStore.get("questions").filter((q) => q.teacher_id === teacherId);
    const missingExisting = existing.filter((q) => !Array.isArray(q.embedding) || q.embedding.length !== 768);

    if (missingExisting.length > 0) {
      const { embeddings: backfilled } = await embedTextsBatch(
        missingExisting.map((q) => q.question_text),
        { userId: userId || teacherId }
      );
      missingExisting.forEach((q, idx) => {
        q.embedding = backfilled[idx];
        localStore.update("questions", q.id, { embedding: backfilled[idx] });
      });
    }

    const results = items.map((it, idx) => {
      const vec = embeddings[idx];
      const matches = [];
      for (const ex of existing) {
        if (it.excludeId && ex.id === it.excludeId) continue;
        const sim = cosineSimilarity(vec, ex.embedding);
        if (sim > threshold) {
          matches.push({
            id: ex.id,
            question_text: ex.question_text,
            difficulty: ex.difficulty,
            status: ex.status,
            similarity: Number(sim.toFixed(4)),
            similarityPercent: Math.round(sim * 100),
          });
        }
      }
      // Also flag duplicates within the same incoming batch
      for (let prev = 0; prev < idx; prev++) {
        const sim = cosineSimilarity(vec, embeddings[prev]);
        if (sim > threshold) {
          matches.push({
            id: `batch_item_${prev}`,
            question_text: items[prev].question_text,
            difficulty: items[prev].difficulty || "Medium",
            status: "pending",
            similarity: Number(sim.toFixed(4)),
            similarityPercent: Math.round(sim * 100),
          });
        }
      }

      matches.sort((a, b) => b.similarity - a.similarity);
      const topMatches = matches.slice(0, 5);
      const maxSimilarity = topMatches.length > 0 ? topMatches[0].similarity : 0;

      return {
        embedding: vec,
        similarQuestions: topMatches,
        similarQuestionIds: topMatches.map((m) => m.id),
        maxSimilarity: topMatches.length > 0 ? maxSimilarity : null,
        isPotentialDuplicate: topMatches.length > 0,
      };
    });

    return { results, quota };
  }

  // Supabase pgvector similarity check using match_similar_questions RPC
  const results = [];
  for (let idx = 0; idx < items.length; idx++) {
    const it = items[idx];
    const vec = embeddings[idx];
    let matches = [];

    try {
      const { data: rpcMatches } = await supabaseAdmin.rpc("match_similar_questions", {
        p_teacher_id: teacherId,
        p_query_embedding: formatPgVector(vec),
        p_threshold: threshold,
        p_limit: 5,
        p_exclude_id: it.excludeId || null,
      });

      matches = (rpcMatches || [])
        .filter((m) => Number(m.similarity) > threshold)
        .map((m) => ({
          id: m.id,
          question_text: m.question_text,
          difficulty: m.difficulty,
          status: m.status,
          similarity: Number(Number(m.similarity).toFixed(4)),
          similarityPercent: Math.round(Number(m.similarity) * 100),
        }));
    } catch (err) {
      console.warn("[EmbeddingService] pgvector RPC fallback:", err.message);
    }

    // Intra-batch comparison
    for (let prev = 0; prev < idx; prev++) {
      const sim = cosineSimilarity(vec, embeddings[prev]);
      if (sim > threshold) {
        matches.push({
          id: `batch_item_${prev}`,
          question_text: items[prev].question_text,
          difficulty: items[prev].difficulty || "Medium",
          status: "pending",
          similarity: Number(sim.toFixed(4)),
          similarityPercent: Math.round(sim * 100),
        });
      }
    }

    matches.sort((a, b) => b.similarity - a.similarity);
    const topMatches = matches.slice(0, 5);
    results.push({
      embedding: vec,
      pgvectorString: formatPgVector(vec),
      similarQuestions: topMatches,
      similarQuestionIds: topMatches.map((m) => m.id),
      maxSimilarity: topMatches.length > 0 ? topMatches[0].similarity : null,
      isPotentialDuplicate: topMatches.length > 0,
    });
  }

  return { results, quota };
}

/**
 * Semantic similarity search for the "Find similar questions" bar/tool.
 */
export async function findSimilarQuestionsByQuery({
  teacherId,
  queryText = "",
  questionId = null,
  threshold = 0.35,
  limit = 10,
  userId,
}) {
  let targetText = String(queryText || "").trim();
  let excludeId = null;

  if (!targetText && questionId) {
    excludeId = questionId;
    if (!isSupabaseConfigured) {
      const q = localStore.findById("questions", questionId);
      if (q && q.teacher_id === teacherId) targetText = q.question_text;
    } else {
      const { data: q } = await supabaseAdmin
        .from("questions")
        .select("question_text")
        .eq("id", questionId)
        .eq("teacher_id", teacherId)
        .maybeSingle();
      if (q) targetText = q.question_text;
    }
  }

  if (!targetText) {
    return { matches: [], quota: null };
  }

  const { embeddings, quota } = await embedTextsBatch([targetText], { userId: userId || teacherId });
  const queryVec = embeddings[0];

  if (!isSupabaseConfigured) {
    const existing = localStore.get("questions").filter((q) => q.teacher_id === teacherId);
    const missing = existing.filter((q) => !Array.isArray(q.embedding) || q.embedding.length !== 768);
    if (missing.length > 0) {
      const { embeddings: backfilled } = await embedTextsBatch(
        missing.map((q) => q.question_text),
        { userId: userId || teacherId }
      );
      missing.forEach((q, i) => {
        q.embedding = backfilled[i];
        localStore.update("questions", q.id, { embedding: backfilled[i] });
      });
    }

    const scored = existing
      .filter((q) => !excludeId || q.id !== excludeId)
      .map((q) => {
        const sim = cosineSimilarity(queryVec, q.embedding);
        return {
          id: q.id,
          question_text: q.question_text,
          difficulty: q.difficulty,
          bloom_level: q.bloom_level || normalizeBloomLevel(null, q.difficulty),
          status: q.status,
          similarity: Number(sim.toFixed(4)),
          similarityPercent: Math.round(sim * 100),
          isDuplicateRisk: sim > 0.85,
        };
      })
      .filter((m) => m.similarity >= threshold)
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, limit);

    return { matches: scored, quota };
  }

  const { data: rpcMatches, error } = await supabaseAdmin.rpc("match_similar_questions", {
    p_teacher_id: teacherId,
    p_query_embedding: formatPgVector(queryVec),
    p_threshold: threshold,
    p_limit: limit,
    p_exclude_id: excludeId,
  });

  if (error) {
    throw new Error("Similarity search error: " + error.message);
  }

  const matches = (rpcMatches || []).map((m) => ({
    id: m.id,
    question_text: m.question_text,
    difficulty: m.difficulty,
    bloom_level: m.bloom_level || normalizeBloomLevel(null, m.difficulty),
    status: m.status,
    similarity: Number(Number(m.similarity).toFixed(4)),
    similarityPercent: Math.round(Number(m.similarity) * 100),
    isDuplicateRisk: Number(m.similarity) > 0.85,
  }));

  return { matches, quota };
}
