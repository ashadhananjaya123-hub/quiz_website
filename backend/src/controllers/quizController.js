import { supabaseAdmin, isSupabaseConfigured } from "../config/supabase.js";
import {
  selectRandomQuestionsWithDistribution,
  validateDifficultyQuotas,
  sanitizeQuestionsForStudent,
  evaluateAttempt,
  shuffleArray,
} from "../services/quizService.js";
import { generateWeakAreaPractice } from "../services/geminiService.js";
import { localStore } from "../services/localStore.js";
import { parseMaterialMeta } from "./materialController.js";

function enrichQuestionsWithMaterialMeta(questions = [], teacherId = null) {
  let localMatMap = null;
  if (!isSupabaseConfigured) {
    const mats = teacherId
      ? localStore.query("materials", (m) => m.teacher_id === teacherId).map(parseMaterialMeta)
      : localStore.get("materials").map(parseMaterialMeta);
    localMatMap = new Map(mats.map((m) => [m.id, { id: m.id, title: m.title, folder: m.folder || "General" }]));
  }

  return (questions || []).map((q) => {
    if (!q) return q;
    if (!isSupabaseConfigured && localMatMap) {
      return {
        ...q,
        study_materials: q.material_id ? localMatMap.get(q.material_id) || null : null,
      };
    }
    if (q.study_materials && q.study_materials.title) {
      const parsed = parseMaterialMeta({ id: q.material_id, title: q.study_materials.title });
      return {
        ...q,
        study_materials: {
          ...q.study_materials,
          title: parsed.title,
          folder: parsed.folder,
        },
      };
    }
    return q;
  });
}

function deriveAccessCode(id) {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const src = String(id || Math.random().toString(36).slice(2));
  let hash = 0;
  for (let i = 0; i < src.length; i++) {
    hash = (hash * 31 + src.charCodeAt(i)) >>> 0;
  }
  let code = "";
  for (let i = 0; i < 6; i++) {
    code += alphabet[(hash + i * 7) % alphabet.length];
    hash = Math.floor(hash / 3) ^ (i * 17 + 13);
  }
  return code;
}

function generateRandomAccessCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "";
  for (let i = 0; i < 6; i++) {
    out += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return out;
}

/**
 * Extracts clean user description and quiz metadata (strategy, manual IDs)
 * from stored description string.
 */
export function parseQuizMeta(quiz) {
  if (!quiz) return quiz;
  let cleanDesc = quiz.description || "";
  let meta = {};

  const match = cleanDesc.match(/^<!--quiz-meta:(.*?)-->([\s\S]*)$/);
  if (match) {
    try {
      meta = JSON.parse(match[1]);
      cleanDesc = match[2];
    } catch (e) {}
  }

  return {
    ...quiz,
    description: cleanDesc,
    selection_strategy: quiz.selection_strategy || meta.selection_strategy || "random",
    manual_question_ids: quiz.manual_question_ids || meta.manual_question_ids || [],
    access_code: quiz.access_code || meta.access_code || deriveAccessCode(quiz.id),
  };
}

/**
 * Controller: Preview / validate quiz question selection before final creation.
 * Used by Step 4 of the Quiz Creation Wizard and supports "Re-randomize".
 */
export async function previewQuiz(req, res) {
  const teacherId = req.profile?.id || "default_teacher";
  const {
    selection_strategy = "random",
    manual_question_ids = [],
    eligible_question_ids = [],
    material_ids,
    easy_count = 0,
    medium_count = 0,
    hard_count = 0,
    total_questions = 10,
  } = req.body;

  try {
    let teacherApprovedQuestions = [];
    if (!isSupabaseConfigured) {
      teacherApprovedQuestions = localStore
        .get("questions")
        .filter((q) => q.teacher_id === teacherId && q.status === "approved");
    } else {
      const { data, error } = await supabaseAdmin
        .from("questions")
        .select("*, study_materials:study_materials!fk_questions_material(title)")
        .eq("teacher_id", teacherId)
        .eq("status", "approved");

      if (error) return res.status(500).json({ success: false, message: error.message });
      teacherApprovedQuestions = data || [];
    }

    const qMap = new Map(teacherApprovedQuestions.map((q) => [q.id, q]));
    let eligible = [];

    if (Array.isArray(eligible_question_ids) && eligible_question_ids.length > 0) {
      eligible = eligible_question_ids.map((id) => qMap.get(id)).filter(Boolean);
    } else if (Array.isArray(material_ids) && material_ids.length > 0) {
      const matSet = new Set(material_ids);
      eligible = teacherApprovedQuestions.filter((q) => matSet.has(q.material_id));
    } else if (selection_strategy === "manual") {
      eligible = (manual_question_ids || []).map((id) => qMap.get(id)).filter(Boolean);
    } else {
      eligible = teacherApprovedQuestions;
    }

    // Ensure manual questions are included in eligible
    const manualSet = new Set(manual_question_ids || []);
    for (const mId of manualSet) {
      if (qMap.has(mId) && !eligible.some((q) => q.id === mId)) {
        eligible.push(qMap.get(mId));
      }
    }

    const easyNum = parseInt(easy_count, 10) || 0;
    const medNum = parseInt(medium_count, 10) || 0;
    const hardNum = parseInt(hard_count, 10) || 0;
    const totalNum = parseInt(total_questions, 10) || (selection_strategy === "manual" ? manualSet.size : easyNum + medNum + hardNum);

    const validation = validateDifficultyQuotas(eligible, {
      easy_count: easyNum,
      medium_count: medNum,
      hard_count: hardNum,
      total_questions: totalNum,
      selection_strategy,
      manual_question_ids: Array.from(manualSet),
    });

    if (!validation.valid) {
      return res.status(400).json({
        success: false,
        message: validation.error,
        counts: validation.counts,
      });
    }

    const sampleIds = selectRandomQuestionsWithDistribution(
      {
        easy_count: easyNum,
        medium_count: medNum,
        hard_count: hardNum,
        total_questions: totalNum,
        selection_strategy,
        manual_question_ids: Array.from(manualSet),
      },
      eligible
    );

    const rawSample = sampleIds.map((id) => qMap.get(id)).filter(Boolean);
    const sampleQuestions = enrichQuestionsWithMaterialMeta(rawSample, teacherId);

    return res.json({
      success: true,
      eligiblePoolSize: eligible.length,
      sampleQuestions,
      questions: sampleQuestions,
      availableCounts: validation.counts,
    });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
}

/**
 * Controller: Create a new Quiz (Teacher).
 * Strictly links exact chosen eligible pool and enforces difficulty distribution.
 */
export async function createQuiz(req, res) {
  const teacherId = req.profile?.id || "default_teacher";
  const {
    title,
    description,
    duration_minutes = 15,
    easy_count = 0,
    medium_count = 0,
    hard_count = 0,
    total_questions,
    selection_strategy = "random",
    manual_question_ids = [],
    eligible_question_ids = [],
    material_ids,
    is_published = false,
  } = req.body;

  if (!title || title.trim().length === 0) {
    return res.status(400).json({ success: false, message: "Quiz title is required." });
  }

  const durationNum = parseInt(duration_minutes, 10) || 15;
  const easyNum = parseInt(easy_count, 10) || 0;
  const medNum = parseInt(medium_count, 10) || 0;
  const hardNum = parseInt(hard_count, 10) || 0;
  const manualIds = Array.isArray(manual_question_ids) ? manual_question_ids : [];

  let finalTotal = parseInt(total_questions, 10);
  if (selection_strategy === "manual") {
    finalTotal = manualIds.length;
    if (finalTotal === 0) {
      return res.status(400).json({ success: false, message: "Manual quiz requires selecting at least 1 question." });
    }
  } else if (selection_strategy === "hybrid") {
    finalTotal = manualIds.length + easyNum + medNum + hardNum;
    if (finalTotal === 0) {
      return res.status(400).json({ success: false, message: "Hybrid quiz must contain at least 1 question." });
    }
  } else {
    finalTotal = easyNum + medNum + hardNum;
    if (finalTotal === 0) {
      return res.status(400).json({
        success: false,
        message: "Total questions must be greater than 0. Specify Easy, Medium, or Hard counts.",
      });
    }
  }

  // Retrieve teacher approved questions
  let teacherApprovedQuestions = [];
  if (!isSupabaseConfigured) {
    teacherApprovedQuestions = localStore
      .get("questions")
      .filter((q) => q.teacher_id === teacherId && q.status === "approved");
  } else {
    const { data: approvedData, error: aErr } = await supabaseAdmin
      .from("questions")
      .select("*")
      .eq("teacher_id", teacherId)
      .eq("status", "approved");

    if (aErr) {
      return res.status(500).json({ success: false, message: "Failed to verify questions: " + aErr.message });
    }
    teacherApprovedQuestions = approvedData || [];
  }

  const teacherMap = new Map(teacherApprovedQuestions.map((q) => [q.id, q]));
  let eligibleQuestions = [];

  if (Array.isArray(eligible_question_ids) && eligible_question_ids.length > 0) {
    eligibleQuestions = eligible_question_ids.map((id) => teacherMap.get(id)).filter(Boolean);
  } else if (Array.isArray(material_ids) && material_ids.length > 0) {
    const matSet = new Set(material_ids);
    eligibleQuestions = teacherApprovedQuestions.filter((q) => matSet.has(q.material_id));
  } else if (selection_strategy === "manual") {
    eligibleQuestions = manualIds.map((id) => teacherMap.get(id)).filter(Boolean);
  } else {
    eligibleQuestions = teacherApprovedQuestions;
  }

  // Ensure all manual questions belong to teacher and are included in eligible
  for (const mId of manualIds) {
    if (!teacherMap.has(mId)) {
      return res.status(400).json({ success: false, message: `Manual question ${mId} is invalid or not approved.` });
    }
    if (!eligibleQuestions.some((q) => q.id === mId)) {
      eligibleQuestions.push(teacherMap.get(mId));
    }
  }

  if (eligibleQuestions.length === 0) {
    return res.status(400).json({ success: false, message: "The selected question pool contains no approved questions." });
  }

  // Calculate difficulty counts for manual mode
  let finalEasy = easyNum;
  let finalMed = medNum;
  let finalHard = hardNum;

  if (selection_strategy === "manual") {
    finalEasy = eligibleQuestions.filter((q) => q.difficulty === "Easy").length;
    finalMed = eligibleQuestions.filter((q) => q.difficulty === "Medium").length;
    finalHard = eligibleQuestions.filter((q) => q.difficulty === "Hard").length;
  }

  // Validate quotas
  const validation = validateDifficultyQuotas(eligibleQuestions, {
    easy_count: finalEasy,
    medium_count: finalMed,
    hard_count: finalHard,
    total_questions: finalTotal,
    selection_strategy,
    manual_question_ids: manualIds,
  });

  if (!validation.valid) {
    return res.status(400).json({
      success: false,
      message: validation.error,
      counts: validation.counts,
    });
  }

  const accessCode = generateRandomAccessCode();
  const cleanDescription = (description || "").trim();
  const rawDescription = `<!--quiz-meta:${JSON.stringify({
    selection_strategy,
    manual_question_ids: manualIds,
    access_code: accessCode,
  })}-->${cleanDescription}`;

  try {
    if (!isSupabaseConfigured) {
      const quiz = localStore.insert("quizzes", {
        teacher_id: teacherId,
        title: title.trim(),
        description: rawDescription,
        duration_minutes: durationNum,
        total_questions: finalTotal,
        easy_count: finalEasy,
        medium_count: finalMed,
        hard_count: finalHard,
        selection_strategy,
        manual_question_ids: manualIds,
        access_code: accessCode,
        is_published: Boolean(is_published),
      });

      // Link eligible questions into quiz_questions
      const links = eligibleQuestions.map((q) => ({
        quiz_id: quiz.id,
        question_id: q.id,
      }));
      localStore.insertMany("quiz_questions", links);

      return res.status(201).json({
        success: true,
        message: "Quiz created successfully.",
        quiz: {
          ...quiz,
          description: cleanDescription,
          selection_strategy,
          manual_question_ids: manualIds,
          poolSize: eligibleQuestions.length,
        },
      });
    }

    // Insert Quiz into Supabase
    const { data: quiz, error: quizError } = await supabaseAdmin
      .from("quizzes")
      .insert({
        teacher_id: teacherId,
        title: title.trim(),
        description: rawDescription,
        duration_minutes: durationNum,
        total_questions: finalTotal,
        easy_count: finalEasy,
        medium_count: finalMed,
        hard_count: finalHard,
        is_published: Boolean(is_published),
      })
      .select()
      .single();

    if (quizError) {
      return res.status(500).json({ success: false, message: quizError.message });
    }

    // Link EXACT eligible questions to quiz_questions junction
    const links = eligibleQuestions.map((q) => ({
      quiz_id: quiz.id,
      question_id: q.id,
    }));

    if (links.length > 0) {
      const { error: linkError } = await supabaseAdmin.from("quiz_questions").insert(links);

      if (linkError) {
        // Rollback quiz insert if junction link fails
        await supabaseAdmin.from("quizzes").delete().eq("id", quiz.id);
        return res.status(500).json({ success: false, message: "Failed to link quiz questions: " + linkError.message });
      }
    }

    return res.status(201).json({
      success: true,
      message: "Quiz created successfully.",
      quiz: {
        ...quiz,
        description: cleanDescription,
        selection_strategy,
        manual_question_ids: manualIds,
        poolSize: eligibleQuestions.length,
      },
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
}

/**
 * Controller: Get quizzes created by logged-in teacher.
 */
export async function getTeacherQuizzes(req, res) {
  const teacherId = req.profile?.id || "default_teacher";

  try {
    if (!isSupabaseConfigured) {
      const quizzes = localStore.get("quizzes").filter((q) => q.teacher_id === teacherId);
      const attempts = localStore.get("quiz_attempts");
      const quizQuestions = localStore.get("quiz_questions");

      const enriched = quizzes.map((rawQ) => {
        const q = parseQuizMeta(rawQ);
        const qAttempts = attempts.filter((a) => a.quiz_id === q.id);
        const completed = qAttempts.filter((a) => a.status === "completed");
        const avgScore =
          completed.length > 0
            ? Math.round(
                completed.reduce((acc, a) => acc + (a.score / q.total_questions) * 100, 0) / completed.length
              )
            : null;

        const poolLinks = quizQuestions.filter((qq) => qq.quiz_id === q.id);

        return {
          ...q,
          attemptsCount: qAttempts.length,
          completedCount: completed.length,
          averageScorePercentage: avgScore,
          poolSize: poolLinks.length,
        };
      });

      return res.json({ success: true, quizzes: enriched });
    }

    const { data: quizzes, error } = await supabaseAdmin
      .from("quizzes")
      .select(`
        *,
        quiz_attempts:quiz_attempts!fk_quiz_attempts_quiz(id, score, status),
        quiz_questions:quiz_questions(count)
      `)
      .eq("teacher_id", teacherId)
      .order("created_at", { ascending: false });

    if (error) return res.status(500).json({ success: false, message: error.message });

    const enriched = (quizzes || []).map((rawQ) => {
      const q = parseQuizMeta(rawQ);
      const completedAttempts = q.quiz_attempts?.filter((a) => a.status === "completed") || [];
      const totalAttempts = q.quiz_attempts?.length || 0;
      const avgScore =
        completedAttempts.length > 0
          ? Math.round(
              completedAttempts.reduce((acc, a) => acc + (a.score / q.total_questions) * 100, 0) /
                completedAttempts.length
            )
          : null;

      return {
        ...q,
        attemptsCount: totalAttempts,
        completedCount: completedAttempts.length,
        averageScorePercentage: avgScore,
        poolSize: q.quiz_questions?.[0]?.count || 0,
      };
    });

    return res.json({ success: true, quizzes: enriched });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
}

/**
 * Controller: Get the full question pool linked to a specific quiz.
 */
export async function getQuizPool(req, res) {
  const { id } = req.params;
  const teacherId = req.profile?.id || "default_teacher";

  try {
    if (!isSupabaseConfigured) {
      const quiz = localStore.findById("quizzes", id);
      if (!quiz || quiz.teacher_id !== teacherId) {
        return res.status(404).json({ success: false, message: "Quiz not found or unauthorized." });
      }

      const links = localStore.query("quiz_questions", (qq) => qq.quiz_id === id);
      const allQuestions = localStore.get("questions");
      const qMap = new Map(allQuestions.map((q) => [q.id, q]));
      const rawQuestions = links.map((l) => qMap.get(l.question_id)).filter(Boolean);
      const questions = enrichQuestionsWithMaterialMeta(rawQuestions, teacherId);

      return res.json({ success: true, questions });
    }

    // Verify ownership
    const { data: quiz, error: qErr } = await supabaseAdmin
      .from("quizzes")
      .select("id, teacher_id")
      .eq("id", id)
      .eq("teacher_id", teacherId)
      .single();

    if (qErr || !quiz) {
      return res.status(404).json({ success: false, message: "Quiz not found or unauthorized." });
    }

    const { data: poolData, error: pErr } = await supabaseAdmin
      .from("quiz_questions")
      .select("question_id, questions:questions(*, study_materials:study_materials!fk_questions_material(title))")
      .eq("quiz_id", id);

    if (pErr) return res.status(500).json({ success: false, message: pErr.message });

    const rawQuestions = (poolData || []).map((entry) => entry.questions).filter(Boolean);
    const questions = enrichQuestionsWithMaterialMeta(rawQuestions, teacherId);
    return res.json({ success: true, questions });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
}

/**
 * Controller: Get published quizzes for students.
 */
export async function getStudentQuizzes(req, res) {
  const studentId = req.profile?.id || "default_student";

  try {
    if (!isSupabaseConfigured) {
      const quizzes = localStore.get("quizzes").filter((q) => q.is_published);
      const attempts = localStore.get("quiz_attempts");

      const formatted = quizzes.map((rawQ) => {
        const q = parseQuizMeta(rawQ);
        const studentAttempts = attempts.filter((a) => a.quiz_id === q.id && a.student_id === studentId);
        const latestAttempt = studentAttempts[studentAttempts.length - 1] || null;

        return {
          id: q.id,
          title: q.title,
          description: q.description,
          durationMinutes: q.duration_minutes,
          totalQuestions: q.total_questions,
          distribution: {
            easy: q.easy_count,
            medium: q.medium_count,
            hard: q.hard_count,
          },
          teacherName: "Instructor",
          accessCode: q.access_code,
          latestAttempt,
        };
      });

      return res.json({ success: true, quizzes: formatted });
    }

    const { data: quizzes, error } = await supabaseAdmin
      .from("quizzes")
      .select(`
        id, title, description, duration_minutes, total_questions, easy_count, medium_count, hard_count, created_at,
        profiles:profiles!fk_quizzes_teacher(full_name),
        attempts:quiz_attempts!fk_quiz_attempts_quiz(id, status, score, completed_at, student_id)
      `)
      .eq("is_published", true)
      .order("created_at", { ascending: false });

    if (error) return res.status(500).json({ success: false, message: error.message });

    const formatted = (quizzes || []).map((rawQ) => {
      const q = parseQuizMeta(rawQ);
      const studentAttempts = (rawQ.attempts || []).filter((a) => a.student_id === studentId);
      const latestAttempt = studentAttempts[studentAttempts.length - 1] || null;

      return {
        id: q.id,
        title: q.title,
        description: q.description,
        durationMinutes: q.duration_minutes,
        totalQuestions: q.total_questions,
        distribution: {
          easy: q.easy_count,
          medium: q.medium_count,
          hard: q.hard_count,
        },
        teacherName: q.profiles?.full_name || "Instructor",
        accessCode: q.access_code,
        latestAttempt,
      };
    });

    return res.json({ success: true, quizzes: formatted });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
}

/**
 * Controller: Toggle publish status or update quiz.
 */
export async function updateQuiz(req, res) {
  const { id } = req.params;
  const teacherId = req.profile?.id || "default_teacher";
  const { is_published, title, description, duration_minutes } = req.body;

  try {
    const updates = {};
    if (typeof is_published === "boolean") updates.is_published = is_published;
    if (title) updates.title = title.trim();
    if (duration_minutes) updates.duration_minutes = parseInt(duration_minutes, 10);

    if (!isSupabaseConfigured) {
      const existing = localStore.findById("quizzes", id);
      if (!existing || existing.teacher_id !== teacherId) {
        return res.status(404).json({ success: false, message: "Quiz not found or unauthorized." });
      }

      if (description !== undefined) {
        const parsed = parseQuizMeta(existing);
        const metaStr = `<!--quiz-meta:${JSON.stringify({
          selection_strategy: parsed.selection_strategy,
          manual_question_ids: parsed.manual_question_ids,
        })}-->`;
        updates.description = `${metaStr}${(description || "").trim()}`;
      }

      const updated = localStore.update("quizzes", id, updates);
      return res.json({ success: true, quiz: parseQuizMeta(updated) });
    }

    if (description !== undefined) {
      const { data: existing } = await supabaseAdmin.from("quizzes").select("description").eq("id", id).single();
      const parsed = parseQuizMeta(existing || {});
      const metaStr = `<!--quiz-meta:${JSON.stringify({
        selection_strategy: parsed.selection_strategy,
        manual_question_ids: parsed.manual_question_ids,
      })}-->`;
      updates.description = `${metaStr}${(description || "").trim()}`;
    }

    const { data, error } = await supabaseAdmin
      .from("quizzes")
      .update(updates)
      .eq("id", id)
      .eq("teacher_id", teacherId)
      .select()
      .single();

    if (error) return res.status(500).json({ success: false, message: error.message });

    return res.json({ success: true, quiz: parseQuizMeta(data) });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
}

/**
 * Controller: Delete quiz.
 */
export async function deleteQuiz(req, res) {
  const { id } = req.params;
  const teacherId = req.profile?.id || "default_teacher";

  try {
    if (!isSupabaseConfigured) {
      const quiz = localStore.findById("quizzes", id);
      if (!quiz || quiz.teacher_id !== teacherId) {
        return res.status(404).json({ success: false, message: "Quiz not found or unauthorized." });
      }
      localStore.delete("quizzes", id);
      localStore.deleteWhere("quiz_questions", (qq) => qq.quiz_id === id);
      localStore.deleteWhere("quiz_attempts", (qa) => qa.quiz_id === id);
      return res.json({ success: true, message: "Quiz deleted." });
    }

    const { error } = await supabaseAdmin
      .from("quizzes")
      .delete()
      .eq("id", id)
      .eq("teacher_id", teacherId);

    if (error) return res.status(500).json({ success: false, message: error.message });

    return res.json({ success: true, message: "Quiz deleted successfully." });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
}

/**
 * Controller: Start a Quiz Attempt (Student).
 * Implements SECURE BACKEND RANDOMIZATION DRAWN ONLY FROM THIS SPECIFIC QUIZ'S ELIGIBLE POOL.
 * Enforces difficulty quotas with zero silent substitutions.
 */
export async function startQuizAttempt(req, res) {
  const { quizId } = req.body;
  const studentId = req.profile?.id || "default_student";

  try {
    let quiz = null;
    let approvedPool = [];

    if (!isSupabaseConfigured) {
      const rawQuiz = localStore.findById("quizzes", quizId);
      if (!rawQuiz) return res.status(404).json({ success: false, message: "Quiz not found." });
      quiz = parseQuizMeta(rawQuiz);

      // Check active attempt
      const attempts = localStore.get("quiz_attempts");
      const active = attempts.find(
        (a) => a.quiz_id === quizId && a.student_id === studentId && a.status === "in_progress"
      );

      // Fetch ONLY questions linked to this quiz via quiz_questions
      const links = localStore.query("quiz_questions", (qq) => qq.quiz_id === quizId);
      const linkedIds = new Set(links.map((l) => l.question_id));
      const allQs = localStore.get("questions");
      approvedPool = allQs.filter((q) => linkedIds.has(q.id) && q.status === "approved");

      if (active) {
        const assignedIds = active.assigned_question_ids;
        const qMap = new Map(allQs.map((q) => [q.id, q]));
        const ordered = assignedIds.map((id) => qMap.get(id)).filter(Boolean);

        const elapsedSeconds = Math.floor((Date.now() - new Date(active.started_at).getTime()) / 1000);
        const totalSeconds = quiz.duration_minutes * 60;
        const remainingSeconds = Math.max(0, totalSeconds - elapsedSeconds);

        return res.json({
          success: true,
          isResumed: true,
          attemptId: active.id,
          quiz: {
            id: quiz.id,
            title: quiz.title,
            description: quiz.description,
            durationMinutes: quiz.duration_minutes,
            remainingSeconds,
            totalQuestions: ordered.length,
          },
          questions: sanitizeQuestionsForStudent(ordered),
        });
      }

      if (approvedPool.length === 0) {
        return res.status(400).json({
          success: false,
          message: "No approved questions are linked to this quiz. Please contact your instructor.",
        });
      }

      let assignedQuestionIds = [];
      try {
        assignedQuestionIds = selectRandomQuestionsWithDistribution(quiz, approvedPool);
      } catch (distErr) {
        return res.status(400).json({
          success: false,
          message: distErr.message,
        });
      }

      const newAttempt = localStore.insert("quiz_attempts", {
        quiz_id: quiz.id,
        student_id: studentId,
        assigned_question_ids: assignedQuestionIds,
        total_questions: assignedQuestionIds.length,
        status: "in_progress",
        started_at: new Date().toISOString(),
      });

      const qMap = new Map(approvedPool.map((q) => [q.id, q]));
      const studentQuestionList = assignedQuestionIds.map((id) => qMap.get(id)).filter(Boolean);

      return res.json({
        success: true,
        isResumed: false,
        attemptId: newAttempt.id,
        quiz: {
          id: quiz.id,
          title: quiz.title,
          description: quiz.description,
          durationMinutes: quiz.duration_minutes,
          remainingSeconds: quiz.duration_minutes * 60,
          totalQuestions: studentQuestionList.length,
        },
        questions: sanitizeQuestionsForStudent(studentQuestionList),
      });
    }

    // SUPABASE MODE:
    // 1. Fetch Quiz details
    const { data: rawSbQuiz, error: quizErr } = await supabaseAdmin
      .from("quizzes")
      .select("*")
      .eq("id", quizId)
      .single();

    if (quizErr || !rawSbQuiz) {
      return res.status(404).json({ success: false, message: "Quiz not found." });
    }
    quiz = parseQuizMeta(rawSbQuiz);

    // 2. Check for an ACTIVE in-progress attempt for this student
    const { data: activeAttempt } = await supabaseAdmin
      .from("quiz_attempts")
      .select("*")
      .eq("quiz_id", quizId)
      .eq("student_id", studentId)
      .eq("status", "in_progress")
      .maybeSingle();

    if (activeAttempt) {
      const assignedIds = activeAttempt.assigned_question_ids;
      const { data: rawQuestions } = await supabaseAdmin
        .from("questions")
        .select("id, question_text, options, difficulty")
        .in("id", assignedIds);

      const questionMap = new Map((rawQuestions || []).map((q) => [q.id, q]));
      const orderedQuestions = assignedIds.map((id) => questionMap.get(id)).filter(Boolean);

      const elapsedSeconds = Math.floor((Date.now() - new Date(activeAttempt.started_at).getTime()) / 1000);
      const totalSecondsAllowed = quiz.duration_minutes * 60;
      const remainingSeconds = Math.max(0, totalSecondsAllowed - elapsedSeconds);

      return res.json({
        success: true,
        isResumed: true,
        attemptId: activeAttempt.id,
        quiz: {
          id: quiz.id,
          title: quiz.title,
          description: quiz.description,
          durationMinutes: quiz.duration_minutes,
          remainingSeconds,
          totalQuestions: orderedQuestions.length,
        },
        questions: sanitizeQuestionsForStudent(orderedQuestions),
      });
    }

    // 3. New Attempt: Fetch ONLY questions linked to THIS quiz via quiz_questions
    const { data: poolLinks, error: pError } = await supabaseAdmin
      .from("quiz_questions")
      .select("question_id, questions:questions(*)")
      .eq("quiz_id", quizId);

    if (pError) {
      return res.status(500).json({ success: false, message: "Failed to load quiz question pool: " + pError.message });
    }

    approvedPool = (poolLinks || [])
      .map((entry) => entry.questions)
      .filter((q) => q && q.status === "approved" && q.teacher_id === quiz.teacher_id);

    if (approvedPool.length === 0) {
      return res.status(400).json({
        success: false,
        message: "No approved questions are linked to this quiz. Please contact your instructor.",
      });
    }

    let assignedQuestionIds = [];
    try {
      assignedQuestionIds = selectRandomQuestionsWithDistribution(quiz, approvedPool);
    } catch (distErr) {
      return res.status(400).json({
        success: false,
        message: distErr.message,
      });
    }

    const { data: newAttempt, error: attemptError } = await supabaseAdmin
      .from("quiz_attempts")
      .insert({
        quiz_id: quiz.id,
        student_id: studentId,
        assigned_question_ids: assignedQuestionIds,
        total_questions: assignedQuestionIds.length,
        status: "in_progress",
      })
      .select()
      .single();

    if (attemptError) {
      return res.status(500).json({ success: false, message: attemptError.message });
    }

    const questionMap = new Map(approvedPool.map((q) => [q.id, q]));
    const studentQuestionList = assignedQuestionIds.map((id) => questionMap.get(id)).filter(Boolean);

    return res.json({
      success: true,
      isResumed: false,
      attemptId: newAttempt.id,
      quiz: {
        id: quiz.id,
        title: quiz.title,
        description: quiz.description,
        durationMinutes: quiz.duration_minutes,
        remainingSeconds: quiz.duration_minutes * 60,
        totalQuestions: studentQuestionList.length,
      },
      questions: sanitizeQuestionsForStudent(studentQuestionList),
    });
  } catch (error) {
    console.error("Start quiz error:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
}

/**
 * Controller: Submit Quiz Attempt and Evaluate (Student).
 */
export async function submitQuizAttempt(req, res) {
  const { attemptId, answers = {} } = req.body;
  const studentId = req.profile?.id || "default_student";

  try {
    if (!isSupabaseConfigured) {
      const attempt = localStore.findById("quiz_attempts", attemptId);
      if (!attempt) return res.status(404).json({ success: false, message: "Attempt not found." });
      if (attempt.student_id !== studentId) {
        return res.status(403).json({ success: false, message: "Unauthorized attempt access." });
      }
      if (attempt.status === "completed") {
        return res.status(400).json({ success: false, message: "This attempt has already been submitted." });
      }

      const rawQuiz = localStore.findById("quizzes", attempt.quiz_id);
      const quiz = parseQuizMeta(rawQuiz);
      const allQs = localStore.get("questions");
      const assignedIds = attempt.assigned_question_ids;
      const qMap = new Map(allQs.map((q) => [q.id, q]));
      const orderedQuestions = assignedIds.map((id) => qMap.get(id)).filter(Boolean);

      const evaluation = evaluateAttempt(orderedQuestions, answers);

      // Record answers in student_answers for historical tracking
      const answersToInsert = evaluation.answersRecord.map((item) => ({
        attempt_id: attempt.id,
        question_id: item.question_id,
        selected_option: item.selected_option,
        is_correct: item.is_correct,
      }));
      localStore.insertMany("student_answers", answersToInsert);

      localStore.update("quiz_attempts", attempt.id, {
        status: "completed",
        score: evaluation.score,
        completed_at: new Date().toISOString(),
      });

      return res.json({
        success: true,
        message: "Quiz submitted and evaluated successfully.",
        result: {
          attemptId: attempt.id,
          quizTitle: quiz?.title || "Quiz",
          score: evaluation.score,
          total: evaluation.total,
          percentage: evaluation.percentage,
          review: evaluation.review,
        },
      });
    }

    // 1. Fetch attempt from Supabase
    const { data: attempt, error: aErr } = await supabaseAdmin
      .from("quiz_attempts")
      .select("*, quizzes:quizzes!fk_quiz_attempts_quiz(*)")
      .eq("id", attemptId)
      .eq("student_id", studentId)
      .single();

    if (aErr || !attempt) {
      return res.status(404).json({ success: false, message: "Attempt not found or unauthorized." });
    }

    if (attempt.status === "completed") {
      return res.status(400).json({ success: false, message: "This attempt has already been submitted." });
    }

    const assignedIds = attempt.assigned_question_ids;
    const { data: questions, error: qErr } = await supabaseAdmin
      .from("questions")
      .select("id, question_text, options, correct_answer, difficulty, explanation")
      .in("id", assignedIds);

    if (qErr || !questions) {
      return res.status(500).json({ success: false, message: "Could not fetch question answer keys." });
    }

    const qMap = new Map(questions.map((q) => [q.id, q]));
    const orderedQuestions = assignedIds.map((id) => qMap.get(id)).filter(Boolean);

    const evaluation = evaluateAttempt(orderedQuestions, answers);

    const answersToInsert = evaluation.answersRecord.map((item) => ({
      attempt_id: attempt.id,
      question_id: item.question_id,
      selected_option: item.selected_option,
      is_correct: item.is_correct,
    }));

    if (answersToInsert.length > 0) {
      await supabaseAdmin.from("student_answers").insert(answersToInsert);
    }

    await supabaseAdmin
      .from("quiz_attempts")
      .update({
        status: "completed",
        score: evaluation.score,
        completed_at: new Date().toISOString(),
      })
      .eq("id", attempt.id);

    return res.json({
      success: true,
      message: "Quiz submitted and evaluated successfully.",
      result: {
        attemptId: attempt.id,
        quizTitle: attempt.quizzes?.title,
        score: evaluation.score,
        total: evaluation.total,
        percentage: evaluation.percentage,
        review: evaluation.review,
      },
    });
  } catch (error) {
    console.error("Submit quiz error:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
}

/**
 * Controller: Get results / review of a completed attempt.
 */
export async function getAttemptResult(req, res) {
  const { attemptId } = req.params;
  const user = req.user;

  try {
    if (!isSupabaseConfigured) {
      const attempt = localStore.findById("quiz_attempts", attemptId);
      if (!attempt) return res.status(404).json({ success: false, message: "Attempt not found." });

      const rawQuiz = localStore.findById("quizzes", attempt.quiz_id);
      const quiz = parseQuizMeta(rawQuiz);
      const allQs = localStore.get("questions");
      const assignedIds = attempt.assigned_question_ids;
      const qMap = new Map(allQs.map((q) => [q.id, q]));

      // Get stored student answers
      const studentAnswers = localStore.query("student_answers", (sa) => sa.attempt_id === attemptId);
      const answerMap = new Map(studentAnswers.map((a) => [a.question_id, a]));

      const review = assignedIds.map((qid) => {
        const q = qMap.get(qid);
        const ans = answerMap.get(qid);
        return {
          id: qid,
          question_text: q?.question_text,
          options: q?.options || [],
          correct_answer: q?.correct_answer,
          difficulty: q?.difficulty,
          explanation: q?.explanation,
          selected_option: ans?.selected_option || null,
          is_correct: ans?.is_correct || false,
        };
      });

      const total = attempt.total_questions;
      const score = attempt.score;
      const percentage = total > 0 ? Math.round((score / total) * 100) : 0;

      return res.json({
        success: true,
        result: {
          attemptId: attempt.id,
          quizTitle: quiz?.title || "Quiz",
          startedAt: attempt.started_at,
          completedAt: attempt.completed_at,
          score,
          total,
          percentage,
          review,
        },
      });
    }

    const { data: attempt, error } = await supabaseAdmin
      .from("quiz_attempts")
      .select(`
        *,
        quizzes:quizzes!fk_quiz_attempts_quiz(title, description, duration_minutes),
        student_answers:student_answers!fk_student_answers_attempt(question_id, selected_option, is_correct)
      `)
      .eq("id", attemptId)
      .single();

    if (error || !attempt) {
      return res.status(404).json({ success: false, message: "Attempt not found." });
    }

    const assignedIds = attempt.assigned_question_ids;
    const { data: questions } = await supabaseAdmin
      .from("questions")
      .select("id, question_text, options, correct_answer, difficulty, explanation")
      .in("id", assignedIds);

    const answerMap = new Map((attempt.student_answers || []).map((a) => [a.question_id, a]));
    const qMap = new Map((questions || []).map((q) => [q.id, q]));

    const review = assignedIds.map((qid) => {
      const q = qMap.get(qid);
      const ans = answerMap.get(qid);
      return {
        id: qid,
        question_text: q?.question_text,
        options: q?.options || [],
        correct_answer: q?.correct_answer,
        difficulty: q?.difficulty,
        explanation: q?.explanation,
        selected_option: ans?.selected_option || null,
        is_correct: ans?.is_correct || false,
      };
    });

    const total = attempt.total_questions;
    const score = attempt.score;
    const percentage = total > 0 ? Math.round((score / total) * 100) : 0;

    return res.json({
      success: true,
      result: {
        attemptId: attempt.id,
        quizTitle: attempt.quizzes?.title,
        startedAt: attempt.started_at,
        completedAt: attempt.completed_at,
        score,
        total,
        percentage,
        review,
      },
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
}

/**
 * Controller: Join a published quiz by its 6-character access code (Student).
 */
export async function joinQuizByCode(req, res) {
  const code = String(req.body?.code || "").trim().toUpperCase();
  if (!code || code.length < 4) {
    return res.status(400).json({ success: false, message: "Please enter a valid quiz access code." });
  }

  try {
    let quizzes = [];
    if (!isSupabaseConfigured) {
      quizzes = localStore.get("quizzes").filter((q) => q.is_published);
    } else {
      const { data, error } = await supabaseAdmin
        .from("quizzes")
        .select("*")
        .eq("is_published", true);
      if (error) return res.status(500).json({ success: false, message: error.message });
      quizzes = data || [];
    }

    const matched = quizzes.map(parseQuizMeta).find((q) => q.access_code.toUpperCase() === code);
    if (!matched) {
      return res.status(404).json({
        success: false,
        message: `No published quiz found with code "${code}".`,
      });
    }

    return res.json({
      success: true,
      quiz: {
        id: matched.id,
        title: matched.title,
        durationMinutes: matched.duration_minutes,
        totalQuestions: matched.total_questions,
        accessCode: matched.access_code,
      },
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
}

/**
 * Controller: Export quiz + linked questions for printable exam sheet / answer key (Teacher).
 */
export async function exportQuizForPrint(req, res) {
  const { id } = req.params;
  const teacherId = req.profile?.id || "default_teacher";

  try {
    let quiz = null;
    let questions = [];

    if (!isSupabaseConfigured) {
      const raw = localStore.findById("quizzes", id);
      if (!raw || raw.teacher_id !== teacherId) {
        return res.status(404).json({ success: false, message: "Quiz not found or unauthorized." });
      }
      quiz = parseQuizMeta(raw);
      const links = localStore.query("quiz_questions", (qq) => qq.quiz_id === id);
      const qMap = new Map(localStore.get("questions").map((q) => [q.id, q]));
      questions = links.map((l) => qMap.get(l.question_id)).filter(Boolean);
    } else {
      const { data: raw, error: qErr } = await supabaseAdmin
        .from("quizzes")
        .select("*")
        .eq("id", id)
        .eq("teacher_id", teacherId)
        .single();
      if (qErr || !raw) {
        return res.status(404).json({ success: false, message: "Quiz not found or unauthorized." });
      }
      quiz = parseQuizMeta(raw);
      const { data: poolData } = await supabaseAdmin
        .from("quiz_questions")
        .select("question_id, questions:questions(*)")
        .eq("quiz_id", id);
      questions = (poolData || []).map((p) => p.questions).filter(Boolean);
    }

    return res.json({
      success: true,
      quiz: {
        id: quiz.id,
        title: quiz.title,
        description: quiz.description,
        durationMinutes: quiz.duration_minutes,
        totalQuestions: quiz.total_questions,
        accessCode: quiz.access_code,
      },
      questions,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
}

/**
 * Controller: Generate a targeted weak-area practice drill / flashcards from missed questions (Student).
 */
export async function generateWeakPractice(req, res) {
  const studentId = req.profile?.id || "default_student";
  const { attemptId = null, count = 5 } = req.body || {};

  try {
    let missedQuestions = [];

    if (!isSupabaseConfigured) {
      const allQs = localStore.get("questions");
      const qMap = new Map(allQs.map((q) => [q.id, q]));
      const studentAttempts = localStore
        .get("quiz_attempts")
        .filter((a) => a.student_id === studentId && a.status === "completed");

      const targetAttemptIds = attemptId
        ? [attemptId]
        : studentAttempts.slice(-5).map((a) => a.id);

      const answers = localStore
        .get("student_answers")
        .filter((sa) => targetAttemptIds.includes(sa.attempt_id) && !sa.is_correct);

      missedQuestions = answers.map((a) => qMap.get(a.question_id)).filter(Boolean);
    } else {
      let targetAttemptIds = [];
      if (attemptId) {
        targetAttemptIds = [attemptId];
      } else {
        const { data: recent } = await supabaseAdmin
          .from("quiz_attempts")
          .select("id")
          .eq("student_id", studentId)
          .eq("status", "completed")
          .order("completed_at", { ascending: false })
          .limit(5);
        targetAttemptIds = (recent || []).map((a) => a.id);
      }

      if (targetAttemptIds.length > 0) {
        const { data: wrongAnswers } = await supabaseAdmin
          .from("student_answers")
          .select("question_id, questions:questions(id, question_text, correct_answer, explanation, difficulty)")
          .in("attempt_id", targetAttemptIds)
          .eq("is_correct", false);
        missedQuestions = (wrongAnswers || []).map((w) => w.questions).filter(Boolean);
      }
    }

    const practiceQuestions = await generateWeakAreaPractice({
      missedQuestions,
      count: Math.min(8, Math.max(3, parseInt(count, 10) || 5)),
    });

    return res.json({
      success: true,
      basedOnMissedCount: missedQuestions.length,
      practiceQuestions,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
}

