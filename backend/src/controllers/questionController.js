import fs from "fs";
import path from "path";
import { supabaseAdmin, isSupabaseConfigured } from "../config/supabase.js";
import { generateMCQsFromPDF } from "../services/geminiService.js";
import { localStore } from "../services/localStore.js";

/**
 * Controller: Generate questions on demand for an existing study material.
 */
export async function generateQuestions(req, res) {
  const { materialId, count = 5, customInstructions, difficultyPreference = "Balanced" } = req.body;
  const teacherId = req.profile?.id || "default_teacher";

  try {
    let localPdfPath = "./sample.pdf"; // Fallback to sample if local

    if (isSupabaseConfigured && materialId) {
      // Find material in Supabase
      const { data: material, error: mError } = await supabaseAdmin
        .from("study_materials")
        .select("*")
        .eq("id", materialId)
        .eq("teacher_id", teacherId)
        .single();

      if (mError || !material) {
        return res.status(404).json({ success: false, message: "Study material not found." });
      }

      // Download temporary copy from Supabase Storage to feed to Gemini Files API
      if (material.storage_path) {
        const { data: fileBlob, error: downloadError } = await supabaseAdmin.storage
          .from("study-materials")
          .download(material.storage_path);

        if (!downloadError && fileBlob) {
          const tempDir = path.resolve("./temp");
          if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir, { recursive: true });
          localPdfPath = path.join(tempDir, `download_${Date.now()}.pdf`);
          const arrayBuffer = await fileBlob.arrayBuffer();
          fs.writeFileSync(localPdfPath, Buffer.from(arrayBuffer));
        }
      }
    } else if (!isSupabaseConfigured && materialId) {
      const mat = localStore.findById("materials", materialId);
      if (mat?.local_file_path && fs.existsSync(mat.local_file_path)) {
        localPdfPath = mat.local_file_path;
      }
    }

    // Call Gemini Service
    console.log(`[QuestionController] Generating ${count} MCQs via Gemini for material: ${materialId || "local"} (Tier: ${difficultyPreference})...`);
    const aiQuestions = await generateMCQsFromPDF(localPdfPath, {
      count: parseInt(count, 10) || 5,
      customInstructions,
      difficultyPreference,
    });

    // Cleanup temp download if created
    if (localPdfPath.includes("download_") && fs.existsSync(localPdfPath)) {
      try {
        fs.unlinkSync(localPdfPath);
      } catch (e) {}
    }

    // Save into questions table
    let savedQuestions = [];
    const rows = aiQuestions.map((q) => ({
      material_id: materialId || null,
      teacher_id: teacherId,
      question_text: q.question,
      options: q.options,
      correct_answer: q.correctAnswer,
      difficulty: q.difficulty,
      explanation: q.explanation,
      status: "pending",
    }));

    if (isSupabaseConfigured && materialId) {
      const { data, error } = await supabaseAdmin.from("questions").insert(rows).select();
      if (error) {
        return res.status(500).json({ success: false, message: "Database insert error: " + error.message });
      }
      savedQuestions = data;
    } else {
      savedQuestions = localStore.insertMany("questions", rows);
    }

    return res.json({
      success: true,
      message: `Successfully generated ${savedQuestions.length} questions.`,
      questions: savedQuestions,
    });
  } catch (error) {
    console.error("Generate questions error:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "Failed to generate questions with AI.",
    });
  }
}

/**
 * Controller: Get questions for teacher question bank with multi-field search and filters.
 */
export async function getQuestions(req, res) {
  const teacherId = req.profile?.id || "default_teacher";
  const { status, difficulty, materialId, search, page, limit } = req.query;

  try {
    let questions = [];

    if (!isSupabaseConfigured) {
      const allQuestions = localStore.get("questions").filter((q) => q.teacher_id === teacherId);
      const materials = localStore.get("materials");
      const matMap = new Map(materials.map((m) => [m.id, m]));

      questions = allQuestions.map((q) => ({
        ...q,
        study_materials: q.material_id ? { title: matMap.get(q.material_id)?.title } : null,
      }));
    } else {
      let query = supabaseAdmin
        .from("questions")
        .select("*, study_materials:study_materials!fk_questions_material(title)")
        .eq("teacher_id", teacherId)
        .order("created_at", { ascending: false });

      if (status && status !== "all") {
        query = query.eq("status", status);
      }
      if (difficulty && difficulty !== "all") {
        query = query.eq("difficulty", difficulty);
      }
      if (materialId && materialId !== "all") {
        query = query.eq("material_id", materialId);
      }

      const { data, error } = await query;
      if (error) {
        return res.status(500).json({ success: false, message: error.message });
      }
      questions = data || [];
    }

    // Apply filters in local mode
    if (!isSupabaseConfigured) {
      if (status && status !== "all") {
        questions = questions.filter((q) => q.status === status);
      }
      if (difficulty && difficulty !== "all") {
        questions = questions.filter((q) => q.difficulty === difficulty);
      }
      if (materialId && materialId !== "all") {
        questions = questions.filter((q) => q.material_id === materialId);
      }
    }

    // Multi-field search: question_text, explanation, options
    if (search && search.trim().length > 0) {
      const s = search.trim().toLowerCase();
      questions = questions.filter((q) => {
        const textMatch = (q.question_text || "").toLowerCase().includes(s);
        const expMatch = (q.explanation || "").toLowerCase().includes(s);
        const optMatch = Array.isArray(q.options) && q.options.some((opt) => String(opt).toLowerCase().includes(s));
        return textMatch || expMatch || optMatch;
      });
    }

    const total = questions.length;

    // Pagination if requested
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
        .select("status, difficulty")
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
    };

    return res.json({ success: true, stats });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
}

/**
 * Controller: Edit an existing question.
 */
export async function updateQuestion(req, res) {
  const { id } = req.params;
  const teacherId = req.profile?.id || "default_teacher";
  const { question_text, options, correct_answer, difficulty, explanation, status } = req.body;

  try {
    const updateFields = {
      updated_at: new Date().toISOString(),
    };

    if (question_text) updateFields.question_text = question_text.trim();
    if (options && Array.isArray(options)) updateFields.options = options;
    if (correct_answer) updateFields.correct_answer = correct_answer.trim();
    if (difficulty) updateFields.difficulty = difficulty;
    if (explanation) updateFields.explanation = explanation.trim();
    if (status) updateFields.status = status;

    if (!isSupabaseConfigured) {
      const q = localStore.findById("questions", id);
      if (!q || q.teacher_id !== teacherId) {
        return res.status(404).json({ success: false, message: "Question not found or unauthorized." });
      }
      const updated = localStore.update("questions", id, updateFields);
      return res.json({ success: true, message: "Question updated successfully.", question: updated });
    }

    const { data: updated, error } = await supabaseAdmin
      .from("questions")
      .update(updateFields)
      .eq("id", id)
      .eq("teacher_id", teacherId)
      .select()
      .single();

    if (error) {
      return res.status(500).json({ success: false, message: error.message });
    }

    return res.json({
      success: true,
      message: "Question updated successfully.",
      question: updated,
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
      return res.json({ success: true, message: `Question marked as ${status}.`, question: updated });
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
      question: updated,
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
 * Preserves completed student exam attempts by archiving rather than hard-deleting if answered.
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

      for (const id of ids) {
        const item = localStore.findById("questions", id);
        if (item && item.teacher_id === teacherId) {
          if (answeredIds.has(id)) {
            localStore.update("questions", id, { status: "rejected" });
            archivedCount++;
          } else {
            localStore.delete("questions", id);
            deletedCount++;
          }
        }
      }

      localStore.deleteWhere("quiz_questions", (qq) => ids.includes(qq.question_id));

      return res.json({
        success: true,
        message: `Processed ${ids.length} question(s) (${deletedCount} deleted, ${archivedCount} archived to preserve student exam records).`,
        deletedCount,
        archivedCount,
      });
    }

    // Check which questions have student answers in Supabase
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
 * Protects past student exam records if already answered.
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
      return res.json({ success: true, message: "Question deleted successfully." });
    }

    // Check if question has student answers in Supabase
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
