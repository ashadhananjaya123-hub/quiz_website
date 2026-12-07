import { supabaseAdmin, isSupabaseConfigured } from "../config/supabase.js";
import { localStore } from "../services/localStore.js";

function sanitizeCsvCell(val) {
  let str = String(val ?? "");
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Controller: Overall analytics for Teacher Dashboard (with per-quiz & score bucket distributions).
 */
export async function getTeacherAnalytics(req, res) {
  const teacherId = req.profile?.id || "default_teacher";

  try {
    if (!isSupabaseConfigured) {
      const quizzes = localStore.get("quizzes").filter((q) => q.teacher_id === teacherId);
      const questions = localStore.get("questions").filter((q) => q.teacher_id === teacherId);
      const quizIdSet = new Set(quizzes.map((q) => q.id));
      const attempts = localStore.get("quiz_attempts").filter((a) => quizIdSet.has(a.quiz_id));

      const completed = attempts.filter((a) => a.status === "completed");
      const avgScore =
        completed.length > 0
          ? Math.round(
              completed.reduce((acc, a) => acc + (a.score / (a.total_questions || 1)) * 100, 0) /
                completed.length
            )
          : 0;

      const scoreBuckets = { "0-49": 0, "50-69": 0, "70-89": 0, "90-100": 0 };
      completed.forEach((a) => {
        const pct = Math.round((a.score / (a.total_questions || 1)) * 100);
        if (pct < 50) scoreBuckets["0-49"]++;
        else if (pct < 70) scoreBuckets["50-69"]++;
        else if (pct < 90) scoreBuckets["70-89"]++;
        else scoreBuckets["90-100"]++;
      });

      const quizPerformance = quizzes.map((qz) => {
        const qCompleted = completed.filter((a) => a.quiz_id === qz.id);
        const qAvg =
          qCompleted.length > 0
            ? Math.round(
                qCompleted.reduce((acc, a) => acc + (a.score / (a.total_questions || 1)) * 100, 0) /
                  qCompleted.length
              )
            : 0;
        const passCount = qCompleted.filter((a) => (a.score / (a.total_questions || 1)) * 100 >= 50).length;
        return {
          quizId: qz.id,
          title: qz.title,
          completedCount: qCompleted.length,
          averageScore: qAvg,
          passRate: qCompleted.length > 0 ? Math.round((passCount / qCompleted.length) * 100) : 0,
        };
      });

      const recentActivity = attempts.slice(-10).reverse().map((a) => {
        const q = quizzes.find((qz) => qz.id === a.quiz_id);
        return {
          attemptId: a.id,
          quizId: a.quiz_id,
          studentName: a.student_id === "00000000-0000-0000-0000-000000000002" ? "Alex Student" : "Student",
          quizTitle: q?.title || "Quiz",
          score: a.score,
          total: a.total_questions,
          percentage: a.total_questions > 0 ? Math.round((a.score / a.total_questions) * 100) : 0,
          status: a.status,
          date: a.completed_at || a.started_at,
        };
      });

      return res.json({
        success: true,
        summary: {
          totalQuizzes: quizzes.length,
          totalQuestions: questions.length,
          approvedQuestions: questions.filter((q) => q.status === "approved").length,
          totalStudents: new Set(attempts.map((a) => a.student_id)).size || 0,
          totalAttempts: attempts.length,
          averageScorePercentage: avgScore,
        },
        difficultyBreakdown: {
          Easy: questions.filter((q) => q.difficulty === "Easy" && q.status === "approved").length,
          Medium: questions.filter((q) => q.difficulty === "Medium" && q.status === "approved").length,
          Hard: questions.filter((q) => q.difficulty === "Hard" && q.status === "approved").length,
        },
        scoreBuckets,
        quizPerformance,
        recentActivity,
      });
    }

    const { count: totalQuizzes } = await supabaseAdmin
      .from("quizzes")
      .select("*", { count: "exact", head: true })
      .eq("teacher_id", teacherId);

    const { data: questions } = await supabaseAdmin
      .from("questions")
      .select("status, difficulty")
      .eq("teacher_id", teacherId);

    const totalQuestions = questions?.length || 0;
    const approvedQuestions = questions?.filter((q) => q.status === "approved").length || 0;

    const difficultyBreakdown = {
      Easy: questions?.filter((q) => q.difficulty === "Easy" && q.status === "approved").length || 0,
      Medium: questions?.filter((q) => q.difficulty === "Medium" && q.status === "approved").length || 0,
      Hard: questions?.filter((q) => q.difficulty === "Hard" && q.status === "approved").length || 0,
    };

    const { data: teacherQuizzes } = await supabaseAdmin
      .from("quizzes")
      .select("id, title")
      .eq("teacher_id", teacherId);

    const quizIds = (teacherQuizzes || []).map((q) => q.id);

    let totalAttempts = 0;
    let completedAttempts = [];
    let recentActivity = [];
    let uniqueStudentsCount = 0;
    const scoreBuckets = { "0-49": 0, "50-69": 0, "70-89": 0, "90-100": 0 };
    let quizPerformance = [];

    if (quizIds.length > 0) {
      const { data: attempts } = await supabaseAdmin
        .from("quiz_attempts")
        .select(`
          id, quiz_id, score, total_questions, status, started_at, completed_at, student_id,
          profiles:profiles!fk_quiz_attempts_student(full_name, email),
          quizzes:quizzes!fk_quiz_attempts_quiz(title)
        `)
        .in("quiz_id", quizIds)
        .order("started_at", { ascending: false });

      if (attempts) {
        totalAttempts = attempts.length;
        completedAttempts = attempts.filter((a) => a.status === "completed");
        uniqueStudentsCount = new Set(attempts.map((a) => a.student_id)).size;

        completedAttempts.forEach((a) => {
          const pct = Math.round((a.score / (a.total_questions || 1)) * 100);
          if (pct < 50) scoreBuckets["0-49"]++;
          else if (pct < 70) scoreBuckets["50-69"]++;
          else if (pct < 90) scoreBuckets["70-89"]++;
          else scoreBuckets["90-100"]++;
        });

        quizPerformance = (teacherQuizzes || []).map((qz) => {
          const qCompleted = completedAttempts.filter((a) => a.quiz_id === qz.id);
          const qAvg =
            qCompleted.length > 0
              ? Math.round(
                  qCompleted.reduce((acc, a) => acc + (a.score / (a.total_questions || 1)) * 100, 0) /
                    qCompleted.length
                )
              : 0;
          const passCount = qCompleted.filter((a) => (a.score / (a.total_questions || 1)) * 100 >= 50).length;
          return {
            quizId: qz.id,
            title: qz.title,
            completedCount: qCompleted.length,
            averageScore: qAvg,
            passRate: qCompleted.length > 0 ? Math.round((passCount / qCompleted.length) * 100) : 0,
          };
        });

        recentActivity = attempts.slice(0, 10).map((a) => ({
          attemptId: a.id,
          quizId: a.quiz_id,
          studentName: a.profiles?.full_name || a.profiles?.email || "Student",
          quizTitle: a.quizzes?.title || "Quiz",
          score: a.score,
          total: a.total_questions,
          percentage: a.total_questions > 0 ? Math.round((a.score / a.total_questions) * 100) : 0,
          status: a.status,
          date: a.completed_at || a.started_at,
        }));
      }
    }

    const averageScorePercentage =
      completedAttempts.length > 0
        ? Math.round(
            completedAttempts.reduce((acc, a) => acc + (a.score / (a.total_questions || 1)) * 100, 0) /
              completedAttempts.length
          )
        : 0;

    return res.json({
      success: true,
      summary: {
        totalQuizzes: totalQuizzes || 0,
        totalQuestions,
        approvedQuestions,
        totalStudents: uniqueStudentsCount,
        totalAttempts,
        averageScorePercentage,
      },
      difficultyBreakdown,
      scoreBuckets,
      quizPerformance,
      recentActivity,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
}

/**
 * Controller: Deep-dive analytics for a specific quiz (Teacher), including question-level accuracy.
 */
export async function getQuizAnalytics(req, res) {
  const { quizId } = req.params;
  const teacherId = req.profile?.id || "default_teacher";

  try {
    if (!isSupabaseConfigured) {
      const quiz = localStore.findById("quizzes", quizId);
      if (!quiz || quiz.teacher_id !== teacherId) {
        return res.status(404).json({ success: false, message: "Quiz not found or unauthorized." });
      }
      const attempts = localStore
        .get("quiz_attempts")
        .filter((a) => a.quiz_id === quizId && a.status === "completed");
      const scores = attempts.map((a) => (a.score / (a.total_questions || 1)) * 100);

      const averageScore = scores.length > 0 ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : 0;
      const highestScore = scores.length > 0 ? Math.round(Math.max(...scores)) : 0;
      const lowestScore = scores.length > 0 ? Math.round(Math.min(...scores)) : 0;

      const attemptIds = new Set(attempts.map((a) => a.id));
      const allAnswers = localStore.get("student_answers").filter((sa) => attemptIds.has(sa.attempt_id));
      const qMap = new Map(localStore.get("questions").map((q) => [q.id, q]));

      const statsByQ = new Map();
      for (const ans of allAnswers) {
        if (!statsByQ.has(ans.question_id)) {
          statsByQ.set(ans.question_id, { total: 0, correct: 0 });
        }
        const entry = statsByQ.get(ans.question_id);
        entry.total++;
        if (ans.is_correct) entry.correct++;
      }

      const questionPerformance = Array.from(statsByQ.entries())
        .map(([qId, st]) => {
          const q = qMap.get(qId);
          return {
            questionId: qId,
            questionText: q?.question_text || "Archived Question",
            difficulty: q?.difficulty || "Medium",
            timesAnswered: st.total,
            accuracyPercentage: st.total > 0 ? Math.round((st.correct / st.total) * 100) : 0,
          };
        })
        .sort((a, b) => a.accuracyPercentage - b.accuracyPercentage);

      return res.json({
        success: true,
        quiz: {
          id: quiz.id,
          title: quiz.title,
          durationMinutes: quiz.duration_minutes,
          totalQuestions: quiz.total_questions,
        },
        stats: {
          totalCompleted: attempts.length,
          averageScore,
          highestScore,
          lowestScore,
        },
        questionPerformance,
        studentSubmissions: attempts.map((a) => ({
          attemptId: a.id,
          studentName: a.student_id === "00000000-0000-0000-0000-000000000002" ? "Alex Student" : "Student",
          score: a.score,
          total: a.total_questions,
          percentage: Math.round((a.score / (a.total_questions || 1)) * 100),
          completedAt: a.completed_at,
        })),
      });
    }

    const { data: quiz, error: qErr } = await supabaseAdmin
      .from("quizzes")
      .select("*")
      .eq("id", quizId)
      .eq("teacher_id", teacherId)
      .single();

    if (qErr || !quiz) {
      return res.status(404).json({ success: false, message: "Quiz not found or unauthorized." });
    }

    const { data: attempts } = await supabaseAdmin
      .from("quiz_attempts")
      .select(`
        id, score, total_questions, started_at, completed_at,
        profiles:profiles!fk_quiz_attempts_student(full_name, email),
        student_answers:student_answers!fk_student_answers_attempt(question_id, is_correct, selected_option)
      `)
      .eq("quiz_id", quizId)
      .eq("status", "completed");

    const totalCompleted = attempts?.length || 0;
    const scores = (attempts || []).map((a) => (a.score / (a.total_questions || 1)) * 100);

    const averageScore = totalCompleted > 0 ? Math.round(scores.reduce((a, b) => a + b, 0) / totalCompleted) : 0;
    const highestScore = totalCompleted > 0 ? Math.round(Math.max(...scores)) : 0;
    const lowestScore = totalCompleted > 0 ? Math.round(Math.min(...scores)) : 0;

    // Aggregate question-level accuracy
    const statsByQ = new Map();
    for (const att of attempts || []) {
      for (const ans of att.student_answers || []) {
        if (!statsByQ.has(ans.question_id)) {
          statsByQ.set(ans.question_id, { total: 0, correct: 0 });
        }
        const entry = statsByQ.get(ans.question_id);
        entry.total++;
        if (ans.is_correct) entry.correct++;
      }
    }

    let questionPerformance = [];
    const qIds = Array.from(statsByQ.keys());
    if (qIds.length > 0) {
      const { data: qRows } = await supabaseAdmin
        .from("questions")
        .select("id, question_text, difficulty")
        .in("id", qIds);
      const qMap = new Map((qRows || []).map((q) => [q.id, q]));
      questionPerformance = qIds
        .map((qId) => {
          const st = statsByQ.get(qId);
          const q = qMap.get(qId);
          return {
            questionId: qId,
            questionText: q?.question_text || "Archived Question",
            difficulty: q?.difficulty || "Medium",
            timesAnswered: st.total,
            accuracyPercentage: st.total > 0 ? Math.round((st.correct / st.total) * 100) : 0,
          };
        })
        .sort((a, b) => a.accuracyPercentage - b.accuracyPercentage);
    }

    return res.json({
      success: true,
      quiz: {
        id: quiz.id,
        title: quiz.title,
        durationMinutes: quiz.duration_minutes,
        totalQuestions: quiz.total_questions,
      },
      stats: {
        totalCompleted,
        averageScore,
        highestScore,
        lowestScore,
      },
      questionPerformance,
      studentSubmissions: (attempts || []).map((a) => ({
        attemptId: a.id,
        studentName: a.profiles?.full_name || a.profiles?.email || "Student",
        score: a.score,
        total: a.total_questions,
        percentage: Math.round((a.score / (a.total_questions || 1)) * 100),
        completedAt: a.completed_at,
      })),
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
}

/**
 * Controller: Export student grades for a quiz as CSV (Teacher).
 */
export async function exportQuizCsv(req, res) {
  const { quizId } = req.params;
  const teacherId = req.profile?.id || "default_teacher";

  try {
    let title = "quiz-results";
    let rows = [];

    if (!isSupabaseConfigured) {
      const quiz = localStore.findById("quizzes", quizId);
      if (!quiz || quiz.teacher_id !== teacherId) {
        return res.status(404).json({ success: false, message: "Quiz not found or unauthorized." });
      }
      title = quiz.title || "quiz-results";
      const attempts = localStore
        .get("quiz_attempts")
        .filter((a) => a.quiz_id === quizId && a.status === "completed");
      rows = attempts.map((a) => ({
        student: a.student_id === "00000000-0000-0000-0000-000000000002" ? "Alex Student" : a.student_id,
        score: a.score,
        total: a.total_questions,
        percentage: Math.round((a.score / (a.total_questions || 1)) * 100),
        status: a.status,
        submittedAt: a.completed_at || a.started_at,
      }));
    } else {
      const { data: quiz, error } = await supabaseAdmin
        .from("quizzes")
        .select("id, title")
        .eq("id", quizId)
        .eq("teacher_id", teacherId)
        .single();
      if (error || !quiz) {
        return res.status(404).json({ success: false, message: "Quiz not found or unauthorized." });
      }
      title = quiz.title || "quiz-results";
      const { data: attempts } = await supabaseAdmin
        .from("quiz_attempts")
        .select("score, total_questions, status, completed_at, started_at, profiles:profiles!fk_quiz_attempts_student(full_name, email)")
        .eq("quiz_id", quizId)
        .eq("status", "completed");
      rows = (attempts || []).map((a) => ({
        student: a.profiles?.full_name || a.profiles?.email || "Student",
        score: a.score,
        total: a.total_questions,
        percentage: Math.round((a.score / (a.total_questions || 1)) * 100),
        status: a.status,
        submittedAt: a.completed_at || a.started_at,
      }));
    }

    const header = ["Student", "Score", "Total Questions", "Percentage (%)", "Status", "Submitted At"];
    const csvLines = [
      header.join(","),
      ...rows.map((r) =>
        [
          sanitizeCsvCell(r.student),
          r.score,
          r.total,
          r.percentage,
          sanitizeCsvCell(r.status),
          sanitizeCsvCell(r.submittedAt),
        ].join(",")
      ),
    ];

    const safeFile = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "grades";
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${safeFile}-grades.csv"`);
    return res.send(csvLines.join("\n"));
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
}

/**
 * Controller: Analytics, difficulty mastery, and attempt history for Student.
 */
export async function getStudentAnalytics(req, res) {
  const studentId = req.profile?.id || "default_student";

  try {
    if (!isSupabaseConfigured) {
      const attempts = localStore.get("quiz_attempts").filter((a) => a.student_id === studentId);
      const quizzes = localStore.get("quizzes");
      const qMap = new Map(quizzes.map((q) => [q.id, q]));
      const questionsMap = new Map(localStore.get("questions").map((q) => [q.id, q]));

      const completed = attempts.filter((a) => a.status === "completed");
      const percentages = completed.map((a) => (a.score / (a.total_questions || 1)) * 100);

      const averageScore = percentages.length > 0 ? Math.round(percentages.reduce((a, b) => a + b, 0) / percentages.length) : 0;
      const highestScore = percentages.length > 0 ? Math.round(Math.max(...percentages)) : 0;

      const attemptIdSet = new Set(completed.map((a) => a.id));
      const studentAnswers = localStore.get("student_answers").filter((sa) => attemptIdSet.has(sa.attempt_id));
      const mastery = {
        Easy: { correct: 0, total: 0, accuracy: 0 },
        Medium: { correct: 0, total: 0, accuracy: 0 },
        Hard: { correct: 0, total: 0, accuracy: 0 },
      };
      for (const sa of studentAnswers) {
        const q = questionsMap.get(sa.question_id);
        const tier = q?.difficulty && mastery[q.difficulty] ? q.difficulty : "Medium";
        mastery[tier].total++;
        if (sa.is_correct) mastery[tier].correct++;
      }
      Object.keys(mastery).forEach((k) => {
        mastery[k].accuracy = mastery[k].total > 0 ? Math.round((mastery[k].correct / mastery[k].total) * 100) : 0;
      });

      const history = attempts.slice().reverse().map((a) => ({
        attemptId: a.id,
        quizId: a.quiz_id,
        quizTitle: qMap.get(a.quiz_id)?.title || "Quiz",
        score: a.score,
        total: a.total_questions,
        percentage: a.status === "completed" && a.total_questions > 0 ? Math.round((a.score / a.total_questions) * 100) : null,
        status: a.status,
        startedAt: a.started_at,
        completedAt: a.completed_at,
      }));

      return res.json({
        success: true,
        stats: {
          totalAttempts: attempts.length,
          completedAttempts: completed.length,
          averageScore,
          highestScore,
        },
        difficultyMastery: mastery,
        history,
      });
    }

    const { data: attempts, error } = await supabaseAdmin
      .from("quiz_attempts")
      .select(`
        id, quiz_id, score, total_questions, status, started_at, completed_at,
        quizzes:quizzes!fk_quiz_attempts_quiz(title, duration_minutes)
      `)
      .eq("student_id", studentId)
      .order("started_at", { ascending: false });

    if (error) return res.status(500).json({ success: false, message: error.message });

    const completed = (attempts || []).filter((a) => a.status === "completed");
    const percentages = completed.map((a) => (a.score / (a.total_questions || 1)) * 100);

    const averageScore = percentages.length > 0 ? Math.round(percentages.reduce((a, b) => a + b, 0) / percentages.length) : 0;
    const highestScore = percentages.length > 0 ? Math.round(Math.max(...percentages)) : 0;

    const mastery = {
      Easy: { correct: 0, total: 0, accuracy: 0 },
      Medium: { correct: 0, total: 0, accuracy: 0 },
      Hard: { correct: 0, total: 0, accuracy: 0 },
    };

    const completedIds = completed.map((a) => a.id);
    if (completedIds.length > 0) {
      const { data: ansRows } = await supabaseAdmin
        .from("student_answers")
        .select("is_correct, questions:questions(difficulty)")
        .in("attempt_id", completedIds);
      for (const row of ansRows || []) {
        const tier = row.questions?.difficulty && mastery[row.questions.difficulty] ? row.questions.difficulty : "Medium";
        mastery[tier].total++;
        if (row.is_correct) mastery[tier].correct++;
      }
      Object.keys(mastery).forEach((k) => {
        mastery[k].accuracy = mastery[k].total > 0 ? Math.round((mastery[k].correct / mastery[k].total) * 100) : 0;
      });
    }

    const history = (attempts || []).map((a) => ({
      attemptId: a.id,
      quizId: a.quiz_id,
      quizTitle: a.quizzes?.title || "Quiz",
      score: a.score,
      total: a.total_questions,
      percentage: a.status === "completed" && a.total_questions > 0 ? Math.round((a.score / a.total_questions) * 100) : null,
      status: a.status,
      startedAt: a.started_at,
      completedAt: a.completed_at,
    }));

    return res.json({
      success: true,
      stats: {
        totalAttempts: (attempts || []).length,
        completedAttempts: completed.length,
        averageScore,
        highestScore,
      },
      difficultyMastery: mastery,
      history,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
}
