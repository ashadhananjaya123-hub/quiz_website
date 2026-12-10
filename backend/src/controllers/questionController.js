import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { supabaseAdmin, isSupabaseConfigured } from "../config/supabase.js";
import {
  generateMCQsFromPDF,
  generateMCQsFromText,
  improveQuestionWithAI,
  classifyQuestionsBatch,
  cosineSimilarity,
  normalizeBloomLevel,
  normalizeTopicList,
} from "../services/geminiService.js";
import { localStore } from "../services/localStore.js";
import { parseMaterialMeta, encodeMaterialTitle } from "./materialController.js";
import {
  upsertAndLinkTopicsBatch,
  attachTopicsToQuestions,
  getTeacherTopicsSummary,
  embedAndCheckDuplicates,
  findSimilarQuestionsByQuery,
  formatPgVector,
  slugifyTopic,
} from "../services/topicAndEmbeddingService.js";
import { buildLocalAnalyticsViews } from "../services/sqlAnalyticsService.js";
import { getUserDailyAiUsage } from "../services/aiGuardService.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BACKEND_ROOT = path.resolve(__dirname, "../..");

function sanitizeQuestionOutput(q) {
  if (!q) return q;
  const { embedding, ...rest } = q;
  return {
    ...rest,
    isPotentialDuplicate: Boolean(
      (Array.isArray(rest.similar_question_ids) && rest.similar_question_ids.length > 0) ||
        (rest.max_similarity && Number(rest.max_similarity) > 0.85)
    ),
  };
}

/**
 * Shared ingestion helper: classifies any missing topics/Bloom levels in batch,
 * computes batched 768-d embeddings, flags > 0.85 similarity matches, persists questions,
 * and upserts normalized topics + question_topics links.
 */
export async function saveQuestionsWithEmbeddingsAndTopics({
  teacherId,
  userId,
  items = [],
  materialId = null,
  materialMeta = null,
  statusValue = "pending",
  fallbackTopic = "",
}) {
  if (!Array.isArray(items) || items.length === 0) {
    return { savedQuestions: [], duplicateFlagsCount: 0, quota: await getUserDailyAiUsage(userId || teacherId) };
  }

  // Classify any items missing topics or bloomLevel in a single batch call
  const missingTagIndices = [];
  const missingTagInputs = [];
  items.forEach((item, idx) => {
    const hasTopics = Array.isArray(item.topics) && item.topics.length > 0;
    const hasBloom = Boolean(item.bloomLevel || item.bloom_level);
    if (!hasTopics || !hasBloom) {
      missingTagIndices.push(idx);
      missingTagInputs.push({
        question_text: item.question || item.question_text,
        difficulty: item.difficulty || "Medium",
      });
    }
  });

  if (missingTagInputs.length > 0) {
    const classified = await classifyQuestionsBatch(missingTagInputs, { userId: userId || teacherId });
    missingTagIndices.forEach((origIdx, k) => {
      const c = classified[k];
      if (!c) return;
      if (!items[origIdx].bloomLevel && !items[origIdx].bloom_level) {
        items[origIdx].bloomLevel = c.bloomLevel;
      }
      if (!Array.isArray(items[origIdx].topics) || items[origIdx].topics.length === 0) {
        items[origIdx].topics = c.topics;
      }
    });
  }

  // Embed batch & check cosine similarity > 0.85 before saving
  const embedCheck = await embedAndCheckDuplicates({
    teacherId,
    userId: userId || teacherId,
    threshold: 0.85,
    items: items.map((q) => ({
      question_text: q.question || q.question_text,
      difficulty: q.difficulty || "Medium",
    })),
  });

  const rows = items.map((q, idx) => {
    const dupInfo = embedCheck.results[idx] || {};
    const bloom = normalizeBloomLevel(q.bloomLevel || q.bloom_level, q.difficulty);
    const baseRow = {
      material_id: materialId || null,
      teacher_id: teacherId,
      question_text: String(q.question || q.question_text || "").trim(),
      options: q.options,
      correct_answer: String(q.correctAnswer || q.correct_answer || "").trim(),
      difficulty: q.difficulty || "Medium",
      bloom_level: bloom,
      explanation: String(q.explanation || "").trim(),
      status: q.status || statusValue,
      similar_question_ids: dupInfo.similarQuestionIds || [],
      max_similarity: dupInfo.maxSimilarity ?? null,
    };

    if (isSupabaseConfigured && dupInfo.pgvectorString) {
      baseRow.embedding = dupInfo.pgvectorString;
    } else if (!isSupabaseConfigured && dupInfo.embedding) {
      baseRow.embedding = dupInfo.embedding;
    }
    return baseRow;
  });

  let insertedRows = [];
  if (isSupabaseConfigured) {
    const { data, error } = await supabaseAdmin.from("questions").insert(rows).select();
    if (error) {
      throw new Error("Database insert error: " + error.message);
    }
    insertedRows = data || [];
  } else {
    insertedRows = localStore.insertMany("questions", rows);
  }

  // Persist normalized topics & question_topics join rows
  const topicEntries = insertedRows.map((saved, idx) => {
    const rawTopics = items[idx]?.topics || [];
    const normalizedTopics = fallbackTopic
      ? normalizeTopicList([...rawTopics, fallbackTopic])
      : normalizeTopicList(rawTopics);
    return {
      questionId: saved.id,
      topics: normalizedTopics,
      bloomLevel: saved.bloom_level,
      difficulty: saved.difficulty,
    };
  });

  await upsertAndLinkTopicsBatch(teacherId, topicEntries);

  let duplicateFlagsCount = 0;
  const enriched = insertedRows.map((saved, idx) => {
    const dupInfo = embedCheck.results[idx] || {};
    if (dupInfo.isPotentialDuplicate) duplicateFlagsCount++;
    return sanitizeQuestionOutput({
      ...saved,
      topics: topicEntries[idx]?.topics || [],
      similarQuestions: dupInfo.similarQuestions || [],
      isPotentialDuplicate: Boolean(dupInfo.isPotentialDuplicate),
      study_materials: materialMeta
        ? { id: materialMeta.id, title: materialMeta.title, folder: materialMeta.folder || "General" }
        : null,
    });
  });

  return {
    savedQuestions: enriched,
    duplicateFlagsCount,
    quota: embedCheck.quota,
  };
}

/**
 * Controller: Generate questions on demand for an existing study material.
 */
export async function generateQuestions(req, res) {
  const { materialId, count = 5, customInstructions, difficultyPreference = "Balanced" } = req.body;
  const teacherId = req.profile?.id || "default_teacher";

  try {
    let localPdfPath = path.join(BACKEND_ROOT, "sample.pdf");
    let materialMeta = null;

    if (isSupabaseConfigured && materialId) {
      const { data: material, error: mError } = await supabaseAdmin
        .from("study_materials")
        .select("*")
        .eq("id", materialId)
        .eq("teacher_id", teacherId)
        .single();

      if (mError || !material) {
        return res.status(404).json({ success: false, message: "Study material not found." });
      }
      materialMeta = parseMaterialMeta(material);

      if (material.storage_path) {
        const { data: fileBlob, error: downloadError } = await supabaseAdmin.storage
          .from("study-materials")
          .download(material.storage_path);

        if (!downloadError && fileBlob) {
          const tempDir = path.join(BACKEND_ROOT, "temp");
          if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir, { recursive: true });
          localPdfPath = path.join(tempDir, `download_${Date.now()}.pdf`);
          const arrayBuffer = await fileBlob.arrayBuffer();
          fs.writeFileSync(localPdfPath, Buffer.from(arrayBuffer));
        }
      }
    } else if (!isSupabaseConfigured && materialId) {
      const mat = localStore.findById("materials", materialId);
      if (mat) {
        materialMeta = parseMaterialMeta(mat);
        if (mat.local_file_path && fs.existsSync(mat.local_file_path)) {
          localPdfPath = mat.local_file_path;
        }
      }
    }

    const aiQuestions = await generateMCQsFromPDF(localPdfPath, {
      count: parseInt(count, 10) || 5,
      customInstructions,
      difficultyPreference,
      userId: teacherId,
    });

    if (localPdfPath.includes("download_") && fs.existsSync(localPdfPath)) {
      try {
        fs.unlinkSync(localPdfPath);
      } catch {}
    }

    const { savedQuestions, duplicateFlagsCount, quota } = await saveQuestionsWithEmbeddingsAndTopics({
      teacherId,
      userId: teacherId,
      items: aiQuestions,
      materialId: materialId || null,
      materialMeta,
      statusValue: "pending",
    });

    return res.json({
      success: true,
      message: `Successfully generated ${savedQuestions.length} questions.${duplicateFlagsCount > 0 ? ` (${duplicateFlagsCount} flagged as similar >85%)` : ""}`,
      questions: savedQuestions,
      duplicateFlagsCount,
      quota,
    });
  } catch (error) {
    console.error("Generate questions error:", error);
    const status = error.status === 429 ? 429 : 500;
    return res.status(status).json({
      success: false,
      message: error.message || "Failed to generate questions with AI.",
      quota: error.quota,
    });
  }
}

/**
 * Controller: Get questions for teacher question bank with topic, Bloom, folder, and multi-field filters.
 */
export async function getQuestions(req, res) {
  const teacherId = req.profile?.id || "default_teacher";
  const { status, difficulty, materialId, folder, topic, bloom, search, page, limit } = req.query;

  try {
    let questions = [];

    if (!isSupabaseConfigured) {
      const allQuestions = localStore
        .get("questions")
        .filter((q) => q.teacher_id === teacherId)
        .slice()
        .reverse();
      const materials = localStore.get("materials").map(parseMaterialMeta);
      const matMap = new Map(materials.map((m) => [m.id, m]));

      questions = allQuestions.map((q) => {
        const m = q.material_id ? matMap.get(q.material_id) : null;
        return {
          ...q,
          study_materials: m ? { id: m.id, title: m.title, folder: m.folder } : null,
        };
      });
    } else {
      let query = supabaseAdmin
        .from("questions")
        .select(
          "id, material_id, teacher_id, question_text, options, correct_answer, difficulty, bloom_level, explanation, status, similar_question_ids, max_similarity, created_at, updated_at, study_materials:study_materials!fk_questions_material(id, title)"
        )
        .eq("teacher_id", teacherId)
        .order("created_at", { ascending: false });

      if (status && status !== "all") query = query.eq("status", status);
      if (difficulty && difficulty !== "all") query = query.eq("difficulty", difficulty);
      if (bloom && bloom !== "all") query = query.eq("bloom_level", bloom);
      if (materialId && materialId !== "all") query = query.eq("material_id", materialId);

      const { data, error } = await query;
      if (error) {
        return res.status(500).json({ success: false, message: error.message });
      }
      questions = (data || []).map((q) => {
        const parsedMat = q.study_materials ? parseMaterialMeta(q.study_materials) : null;
        return {
          ...q,
          study_materials: parsedMat ? { id: parsedMat.id, title: parsedMat.title, folder: parsedMat.folder } : null,
        };
      });
    }

    // Attach normalized topics and Bloom levels
    questions = await attachTopicsToQuestions(teacherId, questions);

    if (!isSupabaseConfigured) {
      if (status && status !== "all") {
        questions = questions.filter((q) => q.status === status);
      }
      if (difficulty && difficulty !== "all") {
        questions = questions.filter((q) => q.difficulty === difficulty);
      }
      if (bloom && bloom !== "all") {
        questions = questions.filter((q) => (q.bloom_level || "Understand") === bloom);
      }
      if (materialId && materialId !== "all") {
        questions = questions.filter((q) => q.material_id === materialId);
      }
    }

    if (folder && folder !== "all") {
      questions = questions.filter((q) => (q.study_materials?.folder || "General") === folder);
    }

    if (topic && topic !== "all") {
      const targetSlug = slugifyTopic(topic);
      const targetLower = String(topic).trim().toLowerCase();
      questions = questions.filter((q) =>
        (q.topics || []).some(
          (t) => slugifyTopic(t) === targetSlug || String(t).trim().toLowerCase() === targetLower
        )
      );
    }

    if (search && search.trim().length > 0) {
      const s = search.trim().toLowerCase();
      questions = questions.filter((q) => {
        const textMatch = (q.question_text || "").toLowerCase().includes(s);
        const expMatch = (q.explanation || "").toLowerCase().includes(s);
        const optMatch = Array.isArray(q.options) && q.options.some((opt) => String(opt).toLowerCase().includes(s));
        const topicMatch = Array.isArray(q.topics) && q.topics.some((t) => String(t).toLowerCase().includes(s));
        return textMatch || expMatch || optMatch || topicMatch;
      });
    }

    questions = questions.map(sanitizeQuestionOutput);
    const total = questions.length;

    if (page && limit && limit !== "all") {
      const p = Math.max(1, parseInt(page, 10) || 1);
      const l = Math.max(1, parseInt(limit, 10) || 10);
      const startIdx = (p - 1) * l;
      const paginated = questions.slice(startIdx, startIdx + l);

      return res.json({
        success: true,
        questions: paginated,
        total,
        page: p,
        limit: l,
        totalPages: Math.ceil(total / l),
      });
    }

    return res.json({
      success: true,
      questions,
      total,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
}

/**
 * Controller: Get summary statistics for the teacher's Question Bank.
 */
export async function getQuestionBankStats(req, res) {
  const teacherId = req.profile?.id || "default_teacher";

  try {
    let questions = [];

    if (!isSupabaseConfigured) {
      questions = localStore.get("questions").filter((q) => q.teacher_id === teacherId);
    } else {
      const { data, error } = await supabaseAdmin
        .from("questions")
        .select("status, difficulty, max_similarity")
        .eq("teacher_id", teacherId);

      if (error) {
        return res.status(500).json({ success: false, message: error.message });
      }
      questions = data || [];
    }

    const stats = {
      total: questions.length,
      approved: questions.filter((q) => q.status === "approved").length,
      pending: questions.filter((q) => q.status === "pending").length,
      rejected: questions.filter((q) => q.status === "rejected").length,
      easy: questions.filter((q) => q.difficulty === "Easy" && q.status === "approved").length,
      medium: questions.filter((q) => q.difficulty === "Medium" && q.status === "approved").length,
      hard: questions.filter((q) => q.difficulty === "Hard" && q.status === "approved").length,
      flaggedSimilar: questions.filter((q) => q.max_similarity && Number(q.max_similarity) > 0.85).length,
    };

    return res.json({ success: true, stats });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
}

/**
 * Controller: Get normalized topic list for Question Bank filters.
 */
export async function getTopicsList(req, res) {
  const teacherId = req.profile?.id || "default_teacher";
  try {
    const topics = await getTeacherTopicsSummary(teacherId);
    return res.json({ success: true, topics });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
}

/**
 * Controller: Edit an existing question (re-embeds if stem changed & updates normalized topics).
 */
export async function updateQuestion(req, res) {
  const { id } = req.params;
  const teacherId = req.profile?.id || "default_teacher";
  const { question_text, options, correct_answer, difficulty, bloom_level, topics, explanation, status } = req.body;

  try {
    const updateFields = {
      updated_at: new Date().toISOString(),
    };

    if (question_text) updateFields.question_text = question_text.trim();
    if (options && Array.isArray(options)) updateFields.options = options;
    if (correct_answer) updateFields.correct_answer = correct_answer.trim();
    if (difficulty) updateFields.difficulty = difficulty;
    if (bloom_level) updateFields.bloom_level = normalizeBloomLevel(bloom_level, difficulty);
    if (explanation) updateFields.explanation = explanation.trim();
    if (status) updateFields.status = status;

    if (question_text && question_text.trim()) {
      try {
        const dupCheck = await embedAndCheckDuplicates({
          teacherId,
          userId: teacherId,
          threshold: 0.85,
          items: [{ question_text: question_text.trim(), difficulty, excludeId: id }],
        });
        const dup = dupCheck.results[0];
        if (dup) {
          updateFields.similar_question_ids = dup.similarQuestionIds || [];
          updateFields.max_similarity = dup.maxSimilarity ?? null;
          updateFields.embedding = isSupabaseConfigured ? dup.pgvectorString : dup.embedding;
        }
      } catch (embErr) {
        console.warn("[QuestionController] Update re-embed notice:", embErr.message);
      }
    }

    let updatedRow = null;
    if (!isSupabaseConfigured) {
      const q = localStore.findById("questions", id);
      if (!q || q.teacher_id !== teacherId) {
        return res.status(404).json({ success: false, message: "Question not found or unauthorized." });
      }
      updatedRow = localStore.update("questions", id, updateFields);
    } else {
      const { data: updated, error } = await supabaseAdmin
        .from("questions")
        .update(updateFields)
        .eq("id", id)
        .eq("teacher_id", teacherId)
        .select()
        .single();

      if (error || !updated) {
        return res.status(404).json({ success: false, message: error?.message || "Question not found." });
      }
      updatedRow = updated;
    }

    if (Array.isArray(topics) && topics.length > 0) {
      await upsertAndLinkTopicsBatch(teacherId, [
        {
          questionId: updatedRow.id,
          topics,
          bloomLevel: updatedRow.bloom_level,
          difficulty: updatedRow.difficulty,
        },
      ]);
    }

    const [withTopics] = await attachTopicsToQuestions(teacherId, [updatedRow]);
    return res.json({
      success: true,
      message: "Question updated successfully.",
      question: sanitizeQuestionOutput(withTopics),
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
}

/**
 * Controller: Single question status change (Approve, Reject, Pending).
 */
export async function updateQuestionStatus(req, res) {
  const { id } = req.params;
  const teacherId = req.profile?.id || "default_teacher";
  const { status } = req.body;

  if (!["approved", "rejected", "pending"].includes(status)) {
    return res.status(400).json({ success: false, message: "Status must be 'approved', 'rejected', or 'pending'." });
  }

  try {
    if (!isSupabaseConfigured) {
      const q = localStore.findById("questions", id);
      if (!q || q.teacher_id !== teacherId) {
        return res.status(404).json({ success: false, message: "Question not found or unauthorized." });
      }
      const updated = localStore.update("questions", id, { status });
      return res.json({ success: true, message: `Question marked as ${status}.`, question: sanitizeQuestionOutput(updated) });
    }

    const { data: updated, error } = await supabaseAdmin
      .from("questions")
      .update({ status, updated_at: new Date().toISOString() })
      .eq("id", id)
      .eq("teacher_id", teacherId)
      .select()
      .single();

    if (error) {
      return res.status(500).json({ success: false, message: error.message });
    }

    return res.json({
      success: true,
      message: `Question marked as ${status}.`,
      question: sanitizeQuestionOutput(updated),
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
}

/**
 * Controller: Bulk update question status (Approve, Reject, Pending).
 */
export async function bulkUpdateQuestionStatus(req, res) {
  const teacherId = req.profile?.id || "default_teacher";
  const ids = req.body.ids || req.body.question_ids;
  const status = req.body.status;

  if (!Array.isArray(ids) || ids.length === 0) {
    return res.status(400).json({ success: false, message: "A non-empty array of question IDs is required." });
  }

  if (!["approved", "rejected", "pending"].includes(status)) {
    return res.status(400).json({ success: false, message: "Status must be 'approved', 'rejected', or 'pending'." });
  }

  try {
    if (!isSupabaseConfigured) {
      let updatedCount = 0;
      for (const id of ids) {
        const item = localStore.findById("questions", id);
        if (item && item.teacher_id === teacherId) {
          localStore.update("questions", id, { status });
          updatedCount++;
        }
      }
      return res.json({
        success: true,
        message: `Updated ${updatedCount} question(s) to ${status}.`,
        updatedCount,
      });
    }

    const { data, error } = await supabaseAdmin
      .from("questions")
      .update({ status, updated_at: new Date().toISOString() })
      .in("id", ids)
      .eq("teacher_id", teacherId)
      .select();

    if (error) {
      return res.status(500).json({ success: false, message: error.message });
    }

    return res.json({
      success: true,
      message: `Updated ${(data || []).length} question(s) to ${status}.`,
      updatedCount: (data || []).length,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
}

/**
 * Controller: Bulk delete questions.
 */
export async function bulkDeleteQuestions(req, res) {
  const teacherId = req.profile?.id || "default_teacher";
  const ids = req.body.ids || req.body.question_ids;

  if (!Array.isArray(ids) || ids.length === 0) {
    return res.status(400).json({ success: false, message: "A non-empty array of question IDs is required." });
  }

  try {
    if (!isSupabaseConfigured) {
      const studentAnswers = localStore.get("student_answers");
      const answeredIds = new Set(studentAnswers.map((a) => a.question_id));

      let deletedCount = 0;
      let archivedCount = 0;
      const hardDeletedIds = [];

      for (const id of ids) {
        const item = localStore.findById("questions", id);
        if (item && item.teacher_id === teacherId) {
          if (answeredIds.has(id)) {
            localStore.update("questions", id, { status: "rejected" });
            archivedCount++;
          } else {
            localStore.delete("questions", id);
            hardDeletedIds.push(id);
            deletedCount++;
          }
        }
      }

      localStore.deleteWhere("quiz_questions", (qq) => ids.includes(qq.question_id));
      if (hardDeletedIds.length > 0) {
        localStore.deleteWhere("question_topics", (qt) => hardDeletedIds.includes(qt.question_id));
      }

      return res.json({
        success: true,
        message: `Processed ${ids.length} question(s) (${deletedCount} deleted, ${archivedCount} archived to preserve student exam records).`,
        deletedCount,
        archivedCount,
      });
    }

    const { data: answeredRows } = await supabaseAdmin
      .from("student_answers")
      .select("question_id")
      .in("question_id", ids);

    const answeredIds = new Set((answeredRows || []).map((r) => r.question_id));
    const safeToDelete = ids.filter((id) => !answeredIds.has(id));
    const mustArchive = ids.filter((id) => answeredIds.has(id));

    if (mustArchive.length > 0) {
      await supabaseAdmin
        .from("questions")
        .update({ status: "rejected", updated_at: new Date().toISOString() })
        .in("id", mustArchive)
        .eq("teacher_id", teacherId);
    }

    if (safeToDelete.length > 0) {
      await supabaseAdmin
        .from("questions")
        .delete()
        .in("id", safeToDelete)
        .eq("teacher_id", teacherId);
    }

    await supabaseAdmin.from("quiz_questions").delete().in("question_id", ids);

    return res.json({
      success: true,
      message: `Processed ${ids.length} question(s) (${safeToDelete.length} deleted, ${mustArchive.length} archived to protect student exam records).`,
      deletedCount: safeToDelete.length,
      archivedCount: mustArchive.length,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
}

/**
 * Controller: Delete a single question.
 */
export async function deleteQuestion(req, res) {
  const { id } = req.params;
  const teacherId = req.profile?.id || "default_teacher";

  try {
    if (!isSupabaseConfigured) {
      const q = localStore.findById("questions", id);
      if (!q || q.teacher_id !== teacherId) {
        return res.status(404).json({ success: false, message: "Question not found or unauthorized." });
      }

      const studentAnswers = localStore.get("student_answers");
      const hasAnswers = studentAnswers.some((a) => a.question_id === id);

      if (hasAnswers) {
        localStore.update("questions", id, { status: "rejected" });
        localStore.deleteWhere("quiz_questions", (qq) => qq.question_id === id);
        return res.json({
          success: true,
          message: "Question has student exam submissions. It has been removed from active quizzes while preserving student records.",
        });
      }

      localStore.delete("questions", id);
      localStore.deleteWhere("quiz_questions", (qq) => qq.question_id === id);
      localStore.deleteWhere("question_topics", (qt) => qt.question_id === id);
      return res.json({ success: true, message: "Question deleted successfully." });
    }

    const { count: answersCount } = await supabaseAdmin
      .from("student_answers")
      .select("*", { count: "exact", head: true })
      .eq("question_id", id);

    if (answersCount > 0) {
      await supabaseAdmin
        .from("questions")
        .update({ status: "rejected", updated_at: new Date().toISOString() })
        .eq("id", id)
        .eq("teacher_id", teacherId);

      await supabaseAdmin.from("quiz_questions").delete().eq("question_id", id);

      return res.json({
        success: true,
        message: "Question has student exam submissions. It has been removed from active quizzes while preserving student records.",
      });
    }

    const { error } = await supabaseAdmin
      .from("questions")
      .delete()
      .eq("id", id)
      .eq("teacher_id", teacherId);

    if (error) {
      return res.status(500).json({ success: false, message: error.message });
    }

    await supabaseAdmin.from("quiz_questions").delete().eq("question_id", id);

    return res.json({ success: true, message: "Question deleted successfully." });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
}

/**
 * Controller: Generate questions directly from a topic or pasted lecture notes.
 */
export async function generateQuestionsFromTopic(req, res) {
  const {
    topic = "",
    content = "",
    folder = "General",
    count = 5,
    difficultyPreference = "Balanced",
    customInstructions = "",
    autoApprove = false,
  } = req.body;
  const teacherId = req.profile?.id || "default_teacher";

  if (!String(topic).trim() && !String(content).trim()) {
    return res.status(400).json({
      success: false,
      message: "Please provide a topic title or paste study notes.",
    });
  }

  try {
    const safeCount = Math.min(25, Math.max(1, parseInt(count, 10) || 5));
    const aiQuestions = await generateMCQsFromText({
      topic: String(topic).trim(),
      content: String(content).trim(),
      count: safeCount,
      difficultyPreference,
      customInstructions: String(customInstructions || "").trim(),
      userId: teacherId,
    });

    let materialId = null;
    const matTitle = String(topic).trim() || "Topic & Notes Generation";
    const cleanFolder = String(folder || "General").trim() || "General";

    if (isSupabaseConfigured) {
      const { data: mat } = await supabaseAdmin
        .from("study_materials")
        .insert({
          teacher_id: teacherId,
          title: encodeMaterialTitle(matTitle, cleanFolder, 0),
          file_name: "topic-notes.txt",
          file_url: "",
          storage_path: "",
          file_size: Buffer.byteLength(String(content || topic), "utf8"),
        })
        .select()
        .single();
      materialId = mat?.id || null;
    } else {
      if (cleanFolder !== "General") {
        const exists = localStore
          .get("folders")
          .find((f) => f.teacher_id === teacherId && f.name.toLowerCase() === cleanFolder.toLowerCase());
        if (!exists) localStore.insert("folders", { teacher_id: teacherId, name: cleanFolder });
      }
      const localMat = localStore.insert("materials", {
        teacher_id: teacherId,
        title: matTitle,
        folder: cleanFolder,
        sort_order: 0,
        file_name: "topic-notes.txt",
        file_url: "",
        storage_path: "",
        file_size: Buffer.byteLength(String(content || topic), "utf8"),
      });
      materialId = localMat.id;
    }

    const statusValue = autoApprove ? "approved" : "pending";
    const { savedQuestions, duplicateFlagsCount, quota } = await saveQuestionsWithEmbeddingsAndTopics({
      teacherId,
      userId: teacherId,
      items: aiQuestions,
      materialId,
      materialMeta: { id: materialId, title: matTitle, folder: cleanFolder },
      statusValue,
      fallbackTopic: String(topic).trim(),
    });

    return res.status(201).json({
      success: true,
      message: `Generated ${savedQuestions.length} MCQs in "${cleanFolder}" from "${matTitle}".${duplicateFlagsCount > 0 ? ` (${duplicateFlagsCount} similarity warning >85%)` : ""}`,
      material: { id: materialId, title: matTitle, folder: cleanFolder },
      questions: savedQuestions,
      duplicateFlagsCount,
      quota,
    });
  } catch (error) {
    const status = error.status === 429 ? 429 : 500;
    return res.status(status).json({
      success: false,
      message: error.message,
      quota: error.quota,
    });
  }
}

/**
 * Controller: Manually create a single question (embeds, checks cosine similarity > 0.85, links topics & Bloom).
 */
export async function createManualQuestion(req, res) {
  const teacherId = req.profile?.id || "default_teacher";
  const {
    question_text,
    options,
    correct_answer,
    difficulty = "Medium",
    bloom_level,
    topics,
    explanation = "",
    material_id = null,
    status = "approved",
  } = req.body;

  if (!question_text || typeof question_text !== "string" || !question_text.trim()) {
    return res.status(400).json({ success: false, message: "Question text is required." });
  }
  if (!Array.isArray(options) || options.length !== 4 || options.some((o) => !String(o).trim())) {
    return res.status(400).json({ success: false, message: "Exactly 4 non-empty options are required." });
  }
  const cleanOptions = options.map((o) => String(o).trim());
  if (new Set(cleanOptions).size !== 4) {
    return res.status(400).json({ success: false, message: "All 4 options must be distinct." });
  }
  const matchedCorrect = cleanOptions.find((o) => o === String(correct_answer || "").trim());
  if (!matchedCorrect) {
    return res.status(400).json({ success: false, message: "Correct answer must match one of the 4 options." });
  }
  const validDifficulty = ["Easy", "Medium", "Hard"].includes(difficulty) ? difficulty : "Medium";
  const validStatus = ["approved", "pending", "rejected"].includes(status) ? status : "approved";

  try {
    const topicList = Array.isArray(topics)
      ? topics
      : typeof topics === "string" && topics.trim()
      ? topics.split(",").map((t) => t.trim()).filter(Boolean)
      : [];

    const { savedQuestions, duplicateFlagsCount, quota } = await saveQuestionsWithEmbeddingsAndTopics({
      teacherId,
      userId: teacherId,
      materialId: material_id || null,
      statusValue: validStatus,
      items: [
        {
          question: question_text.trim(),
          options: cleanOptions,
          correctAnswer: matchedCorrect,
          difficulty: validDifficulty,
          bloomLevel: bloom_level || null,
          topics: topicList,
          explanation: String(explanation || "").trim() || "Instructor-authored question.",
          status: validStatus,
        },
      ],
    });

    const created = savedQuestions[0];
    return res.status(201).json({
      success: true,
      message: duplicateFlagsCount > 0
        ? "Question saved and flagged: similar question (>85% match) exists in your bank."
        : "Question created.",
      question: created,
      isPotentialDuplicate: Boolean(created?.isPotentialDuplicate),
      similarQuestions: created?.similarQuestions || [],
      quota,
    });
  } catch (error) {
    const code = error.status === 429 ? 429 : 500;
    return res.status(code).json({ success: false, message: error.message, quota: error.quota });
  }
}

/**
 * Controller: Semantic / pgvector Duplicate Question Scanner (> 0.85 cosine similarity).
 */
export async function findDuplicateQuestions(req, res) {
  const teacherId = req.profile?.id || "default_teacher";

  try {
    let questions = [];
    if (!isSupabaseConfigured) {
      questions = localStore.get("questions").filter((q) => q.teacher_id === teacherId);
    } else {
      const { data, error } = await supabaseAdmin
        .from("questions")
        .select("id, question_text, difficulty, bloom_level, status, embedding, created_at")
        .eq("teacher_id", teacherId);
      if (error) return res.status(500).json({ success: false, message: error.message });
      questions = data || [];
    }

    // Backfill any questions missing embeddings in one batch
    const missing = questions.filter((q) => {
      if (Array.isArray(q.embedding)) return q.embedding.length !== 768;
      if (typeof q.embedding === "string") return !q.embedding.startsWith("[");
      return true;
    });

    if (missing.length > 0) {
      const check = await embedAndCheckDuplicates({
        teacherId,
        userId: teacherId,
        items: missing.map((q) => ({ question_text: q.question_text, excludeId: q.id })),
      });
      for (let i = 0; i < missing.length; i++) {
        const resEmb = check.results[i];
        if (!resEmb) continue;
        missing[i].embedding = resEmb.embedding;
        if (!isSupabaseConfigured) {
          localStore.update("questions", missing[i].id, { embedding: resEmb.embedding });
        } else if (resEmb.pgvectorString) {
          await supabaseAdmin
            .from("questions")
            .update({ embedding: formatPgVector(resEmb.embedding) })
            .eq("id", missing[i].id);
        }
      }
    }

    const parseVec = (emb) => {
      if (Array.isArray(emb)) return emb;
      if (typeof emb === "string" && emb.startsWith("[")) {
        try {
          return JSON.parse(emb);
        } catch {}
      }
      return null;
    };

    const pairs = [];
    const vectors = questions.map((q) => parseVec(q.embedding));

    for (let i = 0; i < questions.length; i++) {
      const vA = vectors[i];
      if (!vA) continue;
      for (let j = i + 1; j < questions.length; j++) {
        const vB = vectors[j];
        if (!vB) continue;
        const sim = cosineSimilarity(vA, vB);
        if (sim > 0.85) {
          pairs.push({
            similarity: Math.round(sim * 100),
            cosineSimilarity: Number(sim.toFixed(4)),
            primary: sanitizeQuestionOutput(questions[i]),
            duplicate: sanitizeQuestionOutput(questions[j]),
          });
        }
      }
    }

    pairs.sort((a, b) => b.cosineSimilarity - a.cosineSimilarity);

    return res.json({
      success: true,
      threshold: 0.85,
      duplicatesCount: pairs.length,
      pairs: pairs.slice(0, 50),
    });
  } catch (error) {
    const code = error.status === 429 ? 429 : 500;
    return res.status(code).json({ success: false, message: error.message, quota: error.quota });
  }
}

/**
 * Controller: "Find similar questions" semantic search using embeddings.
 * POST /api/questions/similar { query, questionId, threshold, limit }
 * GET  /api/questions/similar?query=...&questionId=...
 */
export async function searchSimilarQuestions(req, res) {
  const teacherId = req.profile?.id || "default_teacher";
  const query = req.body?.query ?? req.query?.query ?? "";
  const questionId = req.body?.questionId ?? req.query?.questionId ?? null;
  const threshold = Number(req.body?.threshold ?? req.query?.threshold ?? 0.35);
  const limit = Math.min(25, Math.max(1, parseInt(req.body?.limit ?? req.query?.limit ?? 10, 10) || 10));

  if (!String(query).trim() && !questionId) {
    return res.status(400).json({
      success: false,
      message: "Provide a search 'query' or 'questionId' to find similar questions.",
    });
  }

  try {
    const { matches, quota } = await findSimilarQuestionsByQuery({
      teacherId,
      queryText: String(query).trim(),
      questionId,
      threshold: Number.isFinite(threshold) ? threshold : 0.35,
      limit,
      userId: teacherId,
    });

    const withTopics = await attachTopicsToQuestions(teacherId, matches);
    return res.json({
      success: true,
      query: String(query).trim(),
      matches: withTopics,
      total: withTopics.length,
      quota,
    });
  } catch (error) {
    const code = error.status === 429 ? 429 : 500;
    return res.status(code).json({ success: false, message: error.message, quota: error.quota });
  }
}

/**
 * Controller: AI-assisted question & distractor improvement preview (requires teacher approval to save).
 * POST /api/questions/:id/improve
 */
export async function improveQuestionSuggestion(req, res) {
  const { id } = req.params;
  const teacherId = req.profile?.id || "default_teacher";

  try {
    let questionObj = null;
    let itemStats = { timesAnswered: 0, difficultyIndex: null, discriminationIndex: null };

    if (!isSupabaseConfigured) {
      const q = localStore.findById("questions", id);
      if (!q || q.teacher_id !== teacherId) {
        return res.status(404).json({ success: false, message: "Question not found or unauthorized." });
      }
      questionObj = sanitizeQuestionOutput(q);
      const { v_question_stats } = buildLocalAnalyticsViews(teacherId);
      const stat = v_question_stats.find((s) => s.question_id === id);
      if (stat) {
        itemStats = {
          timesAnswered: stat.times_answered,
          difficultyIndex: stat.difficulty_index,
          discriminationIndex: stat.discrimination_index,
        };
      }
    } else {
      const { data: q, error } = await supabaseAdmin
        .from("questions")
        .select("id, teacher_id, question_text, options, correct_answer, difficulty, bloom_level, explanation, status")
        .eq("id", id)
        .eq("teacher_id", teacherId)
        .single();

      if (error || !q) {
        return res.status(404).json({ success: false, message: "Question not found or unauthorized." });
      }
      questionObj = q;

      const { data: stat } = await supabaseAdmin
        .from("v_item_analysis")
        .select("times_answered, difficulty_index, discrimination_index")
        .eq("question_id", id)
        .maybeSingle();

      if (stat) {
        itemStats = {
          timesAnswered: stat.times_answered || 0,
          difficultyIndex: stat.difficulty_index,
          discriminationIndex: stat.discrimination_index,
        };
      }
    }

    const aiRes = await improveQuestionWithAI(questionObj, itemStats, { userId: teacherId });

    return res.json({
      success: true,
      questionId: id,
      original: {
        question_text: questionObj.question_text,
        options: questionObj.options,
        correct_answer: questionObj.correct_answer,
        explanation: questionObj.explanation,
        difficulty: questionObj.difficulty,
        bloom_level: normalizeBloomLevel(questionObj.bloom_level, questionObj.difficulty),
      },
      suggestion: aiRes.data,
      itemStats,
      cached: Boolean(aiRes.cached),
      quota: aiRes.quota,
    });
  } catch (error) {
    const code = error.status === 429 ? 429 : 500;
    return res.status(code).json({
      success: false,
      message: error.message || "Failed to generate question improvement.",
      quota: error.quota,
    });
  }
}
