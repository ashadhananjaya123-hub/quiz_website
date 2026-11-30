/**
 * Fisher-Yates array shuffle.
 */
export function shuffleArray(array) {
  const arr = [...array];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * Validates that an eligible pool has sufficient approved questions
 * for the requested difficulty distribution, without silent substitutions.
 *
 * @param {Array} eligibleQuestions - Available approved questions in the pool
 * @param {object} quotas - { easy_count, medium_count, hard_count, total_questions, selection_strategy, manual_question_ids }
 * @returns {{ valid: boolean, error?: string, counts: { easy: number, medium: number, hard: number, total: number } }}
 */
export function validateDifficultyQuotas(eligibleQuestions, quotas = {}) {
  const manualIds = new Set(quotas.manual_question_ids || []);
  const strategy = quotas.selection_strategy || "random";

  // For hybrid mode, random quotas are drawn from (eligible - manual)
  const poolForRandom = strategy === "hybrid"
    ? eligibleQuestions.filter((q) => !manualIds.has(q.id))
    : eligibleQuestions;

  const availableEasy = poolForRandom.filter((q) => q.difficulty === "Easy").length;
  const availableMedium = poolForRandom.filter((q) => q.difficulty === "Medium").length;
  const availableHard = poolForRandom.filter((q) => q.difficulty === "Hard").length;
  const availableTotal = poolForRandom.length;

  const targetEasy = parseInt(quotas.easy_count, 10) || 0;
  const targetMedium = parseInt(quotas.medium_count, 10) || 0;
  const targetHard = parseInt(quotas.hard_count, 10) || 0;
  const manualCount = strategy === "manual" ? (quotas.manual_question_ids || []).length : (strategy === "hybrid" ? manualIds.size : 0);
  const targetTotal = parseInt(quotas.total_questions, 10) || (strategy === "manual" ? manualCount : targetEasy + targetMedium + targetHard + manualCount);

  if (strategy === "manual") {
    if (manualCount !== targetTotal) {
      return {
        valid: false,
        error: `Selected ${manualCount} manual questions, but quiz total is configured for ${targetTotal}.`,
        counts: { easy: availableEasy, medium: availableMedium, hard: availableHard, total: availableTotal },
      };
    }
    return {
      valid: true,
      counts: { easy: availableEasy, medium: availableMedium, hard: availableHard, total: availableTotal },
    };
  }

  // Random or Hybrid mode
  if (strategy === "hybrid" && manualCount + targetEasy + targetMedium + targetHard !== targetTotal) {
    return {
      valid: false,
      error: `Manual questions (${manualCount}) + Random quotas (${targetEasy + targetMedium + targetHard}) must equal total questions (${targetTotal}).`,
      counts: { easy: availableEasy, medium: availableMedium, hard: availableHard, total: availableTotal },
    };
  }

  if (strategy === "random" && targetEasy + targetMedium + targetHard !== targetTotal) {
    return {
      valid: false,
      error: `Sum of Easy (${targetEasy}), Medium (${targetMedium}), and Hard (${targetHard}) questions (${targetEasy + targetMedium + targetHard}) does not match total questions (${targetTotal}).`,
      counts: { easy: availableEasy, medium: availableMedium, hard: availableHard, total: availableTotal },
    };
  }

  if (targetEasy > availableEasy) {
    return {
      valid: false,
      error: `Only ${availableEasy} Easy question(s) are available in your selected pool, but ${targetEasy} were requested. Please adjust distribution or add more questions.`,
      counts: { easy: availableEasy, medium: availableMedium, hard: availableHard, total: availableTotal },
    };
  }

  if (targetMedium > availableMedium) {
    return {
      valid: false,
      error: `Only ${availableMedium} Medium question(s) are available in your selected pool, but ${targetMedium} were requested. Please adjust distribution or add more questions.`,
      counts: { easy: availableEasy, medium: availableMedium, hard: availableHard, total: availableTotal },
    };
  }

  if (targetHard > availableHard) {
    return {
      valid: false,
      error: `Only ${availableHard} Hard question(s) are available in your selected pool, but ${targetHard} were requested. Please adjust distribution or add more questions.`,
      counts: { easy: availableEasy, medium: availableMedium, hard: availableHard, total: availableTotal },
    };
  }

  return {
    valid: true,
    counts: { easy: availableEasy, medium: availableMedium, hard: availableHard, total: availableTotal },
  };
}

/**
 * Randomly selects questions from an approved pool strictly adhering
 * to the quiz's difficulty distribution (Easy, Medium, Hard).
 * NEVER silently substitutes missing difficulties.
 *
 * @param {object} quiz - { easy_count, medium_count, hard_count, total_questions, selection_strategy, manual_question_ids }
 * @param {Array} approvedQuestions - Full list of approved questions available for this quiz
 * @returns {Array<string>} Array of question IDs in randomized sequence
 */
export function selectRandomQuestionsWithDistribution(quiz, approvedQuestions) {
  const strategy = quiz.selection_strategy || "random";
  const manualIds = Array.isArray(quiz.manual_question_ids) ? quiz.manual_question_ids : [];

  if (strategy === "manual") {
    // In manual mode, the quiz questions are the manually picked questions
    const questionPool = manualIds.length > 0
      ? approvedQuestions.filter((q) => manualIds.includes(q.id))
      : approvedQuestions;

    if (questionPool.length === 0) {
      throw new Error("No approved questions found for this manual quiz.");
    }
    return shuffleArray(questionPool.map((q) => q.id));
  }

  // Validate quotas first to ensure no shortages
  const validation = validateDifficultyQuotas(approvedQuestions, quiz);
  if (!validation.valid) {
    throw new Error(validation.error);
  }

  const manualSet = new Set(manualIds);
  const eligiblePool = strategy === "hybrid"
    ? approvedQuestions.filter((q) => !manualSet.has(q.id))
    : approvedQuestions;

  const easyPool = eligiblePool.filter((q) => q.difficulty === "Easy");
  const mediumPool = eligiblePool.filter((q) => q.difficulty === "Medium");
  const hardPool = eligiblePool.filter((q) => q.difficulty === "Hard");

  const targetEasy = parseInt(quiz.easy_count, 10) || 0;
  const targetMedium = parseInt(quiz.medium_count, 10) || 0;
  const targetHard = parseInt(quiz.hard_count, 10) || 0;

  // Shuffle pools before sampling
  const shuffledEasy = shuffleArray(easyPool);
  const shuffledMedium = shuffleArray(mediumPool);
  const shuffledHard = shuffleArray(hardPool);

  const selectedQuestions = [];

  // Pick exact required counts from each tier without substitutions
  selectedQuestions.push(...shuffledEasy.slice(0, targetEasy));
  selectedQuestions.push(...shuffledMedium.slice(0, targetMedium));
  selectedQuestions.push(...shuffledHard.slice(0, targetHard));

  // If hybrid mode, include manual questions
  if (strategy === "hybrid" && manualIds.length > 0) {
    const manualQuestions = approvedQuestions.filter((q) => manualSet.has(q.id));
    selectedQuestions.push(...manualQuestions);
  }

  // Shuffle final test sequence
  const finalSequence = shuffleArray(selectedQuestions);
  return finalSequence.map((q) => q.id);
}

/**
 * Strips sensitive answer keys and explanations from questions before sending to student.
 * @param {Array} questions
 * @returns {Array} Sanitized questions
 */
export function sanitizeQuestionsForStudent(questions) {
  return questions.map((q) => ({
    id: q.id,
    question_text: q.question_text,
    options: shuffleArray(q.options), // Shuffle options per attempt for exam integrity
    difficulty: q.difficulty,
  }));
}

/**
 * Backend evaluation of student answers against the question key.
 *
 * @param {Array} originalQuestions - Questions with correct_answer and explanation
 * @param {object} submittedAnswers - Map of { [questionId]: selectedOptionString }
 * @returns {object} { score, total, percentage, answersRecord, review }
 */
export function evaluateAttempt(originalQuestions, submittedAnswers = {}) {
  let score = 0;
  const answersRecord = [];
  const review = [];

  const questionsMap = new Map();
  originalQuestions.forEach((q) => questionsMap.set(q.id, q));

  for (const q of originalQuestions) {
    const studentChoice = submittedAnswers[q.id] || null;
    const isCorrect = Boolean(studentChoice && studentChoice.trim() === q.correct_answer.trim());

    if (isCorrect) {
      score += 1;
    }

    answersRecord.push({
      question_id: q.id,
      selected_option: studentChoice,
      is_correct: isCorrect,
    });

    review.push({
      id: q.id,
      question_text: q.question_text,
      options: q.options,
      selected_option: studentChoice,
      correct_answer: q.correct_answer,
      is_correct: isCorrect,
      difficulty: q.difficulty,
      explanation: q.explanation,
    });
  }

  const total = originalQuestions.length;
  const percentage = total > 0 ? Math.round((score / total) * 100) : 0;

  return {
    score,
    total,
    percentage,
    answersRecord,
    review,
  };
}
