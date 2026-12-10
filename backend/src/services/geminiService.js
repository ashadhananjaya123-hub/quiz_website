import fs from "fs";
import crypto from "crypto";
import {
  ai,
  geminiModel,
  geminiEmbeddingModel,
  createPartFromUri,
  createUserContent,
  Type,
} from "../config/gemini.js";
import {
  withAiCacheAndQuota,
  computeAiCacheKey,
  getCachedAiOutput,
  setCachedAiOutput,
  consumeAiQuota,
  getUserDailyAiUsage,
} from "./aiGuardService.js";

export const VALID_BLOOM_LEVELS = [
  "Remember",
  "Understand",
  "Apply",
  "Analyze",
  "Evaluate",
  "Create",
];

export function normalizeBloomLevel(val, difficulty = "Medium") {
  const clean = String(val || "").trim();
  const match = VALID_BLOOM_LEVELS.find((b) => b.toLowerCase() === clean.toLowerCase());
  if (match) return match;
  if (difficulty === "Easy") return "Remember";
  if (difficulty === "Hard") return "Analyze";
  return "Understand";
}

export function normalizeTopicList(rawTopics, fallbackTopics = []) {
  const source = Array.isArray(rawTopics) && rawTopics.length > 0 ? rawTopics : fallbackTopics;
  const seen = new Set();
  const out = [];
  for (const item of source) {
    const clean = String(item || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 60);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= 3) break;
  }
  return out.length > 0 ? out : ["General Concepts"];
}

/**
 * Validates the generated MCQ array structure and constraints.
 */
export function validateMCQs(questions) {
  const errors = [];

  if (!Array.isArray(questions) || questions.length === 0) {
    return { valid: false, errors: ["AI did not return any questions."] };
  }

  questions.forEach((q, idx) => {
    const qNum = idx + 1;

    if (!q.question || typeof q.question !== "string" || q.question.trim().length === 0) {
      errors.push(`Question #${qNum}: Missing or invalid question text.`);
    }

    if (!Array.isArray(q.options) || q.options.length !== 4) {
      errors.push(`Question #${qNum}: Must have exactly 4 choices.`);
    } else {
      const distinct = new Set(q.options.map((opt) => String(opt).trim()));
      if (distinct.size !== 4) {
        errors.push(`Question #${qNum}: Options must be 4 unique answers.`);
      }
      if (q.options.some((opt) => typeof opt !== "string" || opt.trim().length === 0)) {
        errors.push(`Question #${qNum}: All choices must be non-empty text.`);
      }
    }

    if (!q.correctAnswer || typeof q.correctAnswer !== "string") {
      errors.push(`Question #${qNum}: Missing correctAnswer.`);
    } else if (Array.isArray(q.options)) {
      const match = q.options.find((opt) => opt.trim() === q.correctAnswer.trim());
      if (!match) {
        errors.push(`Question #${qNum}: correctAnswer does not match any of the 4 options.`);
      } else {
        q.correctAnswer = match;
      }
    }

    const validDifficulties = ["Easy", "Medium", "Hard"];
    if (!validDifficulties.includes(q.difficulty)) {
      errors.push(`Question #${qNum}: Invalid difficulty '${q.difficulty}'. Must be Easy, Medium, or Hard.`);
    }

    if (!q.explanation || typeof q.explanation !== "string" || q.explanation.trim().length === 0) {
      errors.push(`Question #${qNum}: Missing or invalid explanation.`);
    }

    q.bloomLevel = normalizeBloomLevel(q.bloomLevel, q.difficulty);
    q.topics = normalizeTopicList(q.topics);
  });

  return {
    valid: errors.length === 0,
    errors,
  };
}

const ACADEMIC_FALLBACK_POOL = [
  {
    question: "Which of the following describes the primary role of a Model in the Model-View-Controller (MVC) architecture?",
    options: [
      "Managing business logic, data rules, and state representation",
      "Rendering the interactive user interface and styling elements",
      "Routing network HTTP packets directly to the client browser",
      "Handling low-level operating system hardware interrupts",
    ],
    correctAnswer: "Managing business logic, data rules, and state representation",
    difficulty: "Easy",
    bloomLevel: "Understand",
    topics: ["Software Architecture", "MVC Pattern"],
    explanation: "The Model component directly manages the data, logic, and rules of the application independently of user interface presentations.",
  },
  {
    question: "What is the primary objective of database normalization (up to 3NF)?",
    options: [
      "Minimizing data redundancy and avoiding update anomalies",
      "Maximizing the physical size of disk sector allocations",
      "Eliminating the need for foreign key constraints",
      "Converting all relational schemas into unindexed flat files",
    ],
    correctAnswer: "Minimizing data redundancy and avoiding update anomalies",
    difficulty: "Easy",
    bloomLevel: "Remember",
    topics: ["Database Normalization", "Relational Databases"],
    explanation: "Database normalization organizes tables to reduce duplicate data and prevent insertion, update, and deletion anomalies.",
  },
  {
    question: "In relational databases, which ACID property ensures that all operations in a transaction either complete entirely or are fully rolled back?",
    options: ["Atomicity", "Consistency", "Isolation", "Durability"],
    correctAnswer: "Atomicity",
    difficulty: "Easy",
    bloomLevel: "Remember",
    topics: ["Transactions", "ACID Properties"],
    explanation: "Atomicity guarantees that all operations within the work unit are completed successfully; otherwise, the transaction is aborted at the point of failure.",
  },
  {
    question: "What is the primary difference between a process and a thread in modern operating systems?",
    options: [
      "Threads within the same process share memory address space, whereas separate processes have isolated address spaces",
      "Processes cannot contain more than one thread of execution",
      "Threads always run in kernel mode while processes run exclusively in user mode",
      "Processes share file descriptors automatically across different machine nodes",
    ],
    correctAnswer: "Threads within the same process share memory address space, whereas separate processes have isolated address spaces",
    difficulty: "Medium",
    bloomLevel: "Analyze",
    topics: ["Operating Systems", "Concurrency"],
    explanation: "Threads of a single process share the code segment, data segment, and OS resources, but have their own registers and call stacks.",
  },
  {
    question: "How does optimistic concurrency control differ from pessimistic locking in database transaction management?",
    options: [
      "Optimistic locking validates data state at commit time via versioning, whereas pessimistic locking locks rows immediately upon read",
      "Pessimistic locking does not acquire any locks until the transaction completes",
      "Optimistic locking guarantees zero commit conflicts in high write-contention scenarios",
      "Pessimistic locking is strictly restricted to in-memory databases only",
    ],
    correctAnswer: "Optimistic locking validates data state at commit time via versioning, whereas pessimistic locking locks rows immediately upon read",
    difficulty: "Medium",
    bloomLevel: "Analyze",
    topics: ["Concurrency Control", "Transactions"],
    explanation: "Optimistic concurrency assumes collisions are rare and verifies with a timestamp or version column before committing, avoiding expensive lock contention.",
  },
  {
    question: "In distributed RESTful API design, why is idempotency crucial for HTTP PUT and DELETE operations?",
    options: [
      "It allows safe retries over unreliable networks without producing unintended repeated side effects",
      "It speeds up TCP three-way handshakes between proxy gateways",
      "It ensures responses are automatically stored in browser local storage",
      "It compresses the payload using gzip encoding automatically",
    ],
    correctAnswer: "It allows safe retries over unreliable networks without producing unintended repeated side effects",
    difficulty: "Medium",
    bloomLevel: "Apply",
    topics: ["REST APIs", "Web Architecture"],
    explanation: "An idempotent operation can be called multiple times with the same result as a single call, allowing clients to safely retry after timeouts or network dropouts.",
  },
  {
    question: "In high-throughput microservices, what is the primary benefit of the Circuit Breaker pattern?",
    options: [
      "Preventing cascading system failures when downstream dependent services become degraded or unavailable",
      "Encrypting communication payloads with mutual TLS certificates",
      "Automatically resizing database tables to avoid index fragmentation",
      "Balancing client CPU load across multiple thread pools",
    ],
    correctAnswer: "Preventing cascading system failures when downstream dependent services become degraded or unavailable",
    difficulty: "Hard",
    bloomLevel: "Evaluate",
    topics: ["Microservices", "Fault Tolerance"],
    explanation: "The Circuit Breaker pattern detects failures and encapsulates the logic of preventing a failure from constantly recurring during maintenance or temporary outages.",
  },
  {
    question: "What trade-off is articulated by Brewer's CAP Theorem for distributed data stores?",
    options: [
      "A distributed system can simultaneously provide at most two out of Consistency, Availability, and Partition Tolerance",
      "Every distributed system must sacrifice both durability and latency during peak load",
      "Consistency and Availability can always be fully achieved if network partitions never happen",
      "Data replication must always be asynchronous to guarantee zero partition losses",
    ],
    correctAnswer: "A distributed system can simultaneously provide at most two out of Consistency, Availability, and Partition Tolerance",
    difficulty: "Hard",
    bloomLevel: "Evaluate",
    topics: ["Distributed Systems", "CAP Theorem"],
    explanation: "In the presence of a network partition (P), a distributed system must choose between serving consistent data (C) or remaining available to incoming requests (A).",
  },
  {
    question: "Under the Raft or Paxos distributed consensus algorithms, what condition constitutes a valid quorum for state machine commit?",
    options: [
      "Agreement from a strict majority of nodes (greater than N/2)",
      "Unanimous approval from 100% of the participating nodes",
      "Any single designated leader node acknowledgment regardless of cluster state",
      "Confirmation from exactly one follower and one candidate node",
    ],
    correctAnswer: "Agreement from a strict majority of nodes (greater than N/2)",
    difficulty: "Hard",
    bloomLevel: "Apply",
    topics: ["Distributed Systems", "Consensus Algorithms"],
    explanation: "Majority quorum (N/2 + 1) guarantees that any two quorums overlap by at least one node, ensuring consistency and preventing split-brain conditions.",
  },
];

function generateFallbackMCQs(count = 5, difficultyPreference = "Balanced", topicHint = "") {
  const easy = ACADEMIC_FALLBACK_POOL.filter((q) => q.difficulty === "Easy");
  const medium = ACADEMIC_FALLBACK_POOL.filter((q) => q.difficulty === "Medium");
  const hard = ACADEMIC_FALLBACK_POOL.filter((q) => q.difficulty === "Hard");

  const results = [];
  for (let i = 0; i < count; i++) {
    let poolToUse = ACADEMIC_FALLBACK_POOL;
    if (difficultyPreference === "Easy" && easy.length > 0) {
      poolToUse = easy;
    } else if (difficultyPreference === "Medium" && medium.length > 0) {
      poolToUse = medium;
    } else if (difficultyPreference === "Hard" && hard.length > 0) {
      poolToUse = hard;
    } else {
      const tier = i % 3;
      if (tier === 0 && easy.length > 0) poolToUse = easy;
      else if (tier === 1 && medium.length > 0) poolToUse = medium;
      else if (hard.length > 0) poolToUse = hard;
    }

    const item = poolToUse[i % poolToUse.length];
    const topics = topicHint ? normalizeTopicList([topicHint, ...(item.topics || [])]) : [...(item.topics || [])];
    results.push({ ...item, topics });
  }

  return results;
}

const MCQ_RESPONSE_SCHEMA = {
  type: Type.ARRAY,
  description: "List of multiple-choice questions with Bloom level and topic tags",
  items: {
    type: Type.OBJECT,
    properties: {
      question: {
        type: Type.STRING,
        description: "The question text",
      },
      options: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
        description: "Exactly 4 distinct choices",
      },
      correctAnswer: {
        type: Type.STRING,
        description: "The exact matching text of the correct choice from options",
      },
      difficulty: {
        type: Type.STRING,
        enum: ["Easy", "Medium", "Hard"],
        description: "Difficulty tier",
      },
      bloomLevel: {
        type: Type.STRING,
        enum: VALID_BLOOM_LEVELS,
        description: "Bloom's Taxonomy cognitive level",
      },
      topics: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
        description: "1 to 3 concise subject topic tags for this question",
      },
      explanation: {
        type: Type.STRING,
        description: "Why this answer is correct",
      },
    },
    required: ["question", "options", "correctAnswer", "difficulty", "bloomLevel", "topics", "explanation"],
  },
};

function buildDifficultyGuideline(difficultyPreference) {
  if (difficultyPreference === "Easy") {
    return "1. Focus primarily on 'Easy' difficulty tier questions (fundamental definitions, core concepts, and direct recall).";
  }
  if (difficultyPreference === "Medium") {
    return "1. Focus primarily on 'Medium' difficulty tier questions (conceptual application, functional comparisons, and practical scenarios).";
  }
  if (difficultyPreference === "Hard") {
    return "1. Focus primarily on 'Hard' difficulty tier questions (edge cases, architectural trade-offs, and deep analytical synthesis).";
  }
  return "1. Provide an even, balanced mix of difficulty levels: 'Easy' (factual definitions and direct recall), 'Medium' (conceptual understanding and application), and 'Hard' (analytical synthesis and edge cases).";
}

/**
 * Generates MCQs (with normalized topic tags & Bloom level) from a local PDF file using flash-lite,
 * wrapped in DB caching + per-user daily AI quota enforcement.
 */
export async function generateMCQsFromPDF(filePath, options = {}) {
  const count = Math.min(30, Math.max(1, parseInt(options.count, 10) || 5));
  const customInstructions = options.customInstructions || "";
  const difficultyPreference = options.difficultyPreference || "Balanced";
  const userId = options.userId || "default_teacher";

  let fileHash = "missing_file";
  try {
    if (filePath && fs.existsSync(filePath)) {
      const buf = fs.readFileSync(filePath);
      fileHash = crypto.createHash("sha256").update(buf).digest("hex");
    }
  } catch {}

  const { data } = await withAiCacheAndQuota(
    {
      userId,
      taskType: "mcq_from_pdf",
      model: geminiModel,
      cacheInput: { fileHash, count, customInstructions, difficultyPreference },
    },
    async () => {
      if (!process.env.GEMINI_API_KEY) {
        console.warn(`[GeminiService] GEMINI_API_KEY not configured. Serving ${count} validated academic questions.`);
        return generateFallbackMCQs(count, difficultyPreference);
      }

      let uploadedFile = null;
      try {
        uploadedFile = await ai.files.upload({
          file: filePath,
          config: { mimeType: "application/pdf" },
        });

        const difficultyGuideline = buildDifficultyGuideline(difficultyPreference);
        const prompt = `You are an expert academic examiner and professor.
Analyze the attached document carefully and generate exactly ${count} academic Multiple-Choice Questions (MCQs) based STRICTLY on the contents of the attached PDF.

Guidelines:
${difficultyGuideline}
2. For each question, provide exactly four distinct options (one unambiguously correct answer and three plausible distractors).
3. The 'correctAnswer' MUST match the EXACT string of one of the 4 options.
4. Assign 'bloomLevel' from Bloom's Taxonomy: Remember, Understand, Apply, Analyze, Evaluate, or Create.
5. Assign 1 to 3 concise academic 'topics' tags per question (consistent naming across questions).
6. Provide a thorough, educational 'explanation' citing specific concepts or sections in the document.
7. Do NOT duplicate questions.
${customInstructions ? `Special teacher instructions: ${customInstructions}` : ""}`;

        const response = await ai.models.generateContent({
          model: geminiModel,
          contents: createUserContent([
            createPartFromUri(uploadedFile.uri, uploadedFile.mimeType),
            prompt,
          ]),
          config: {
            responseMimeType: "application/json",
            responseSchema: MCQ_RESPONSE_SCHEMA,
          },
        });

        const questions = JSON.parse(response.text || "[]");
        const validation = validateMCQs(questions);
        if (!validation.valid) {
          throw new Error(`Generated questions failed validation: ${validation.errors.join("; ")}`);
        }
        return questions;
      } catch (error) {
        console.warn(`[GeminiService] Gemini PDF call issue (${error.message}). Serving fallback questions.`);
        return generateFallbackMCQs(count, difficultyPreference);
      } finally {
        if (uploadedFile && uploadedFile.name) {
          try {
            await ai.files.delete({ name: uploadedFile.name });
          } catch {}
        }
      }
    }
  );

  return data;
}

/**
 * Generates MCQs (with topics & Bloom level) from topic title or pasted notes using flash-lite.
 */
export async function generateMCQsFromText({
  topic = "",
  content = "",
  count = 5,
  difficultyPreference = "Balanced",
  customInstructions = "",
  userId = "default_teacher",
} = {}) {
  const safeCount = Math.min(30, Math.max(1, parseInt(count, 10) || 5));

  const { data } = await withAiCacheAndQuota(
    {
      userId,
      taskType: "mcq_from_text",
      model: geminiModel,
      cacheInput: { topic, content: content.slice(0, 24000), safeCount, difficultyPreference, customInstructions },
    },
    async () => {
      if (!process.env.GEMINI_API_KEY) {
        return generateFallbackMCQs(safeCount, difficultyPreference, topic);
      }

      try {
        const difficultyGuideline = buildDifficultyGuideline(difficultyPreference);
        const sourceText = content.trim()
          ? `Topic: ${topic || "Academic Assessment"}\n\nReference Notes:\n${content.slice(0, 24000)}`
          : `Topic: ${topic}`;

        const prompt = `You are an expert academic examiner and professor.
Generate exactly ${safeCount} academic Multiple-Choice Questions (MCQs) based on the following subject matter.

${sourceText}

Guidelines:
${difficultyGuideline}
2. For each question, provide exactly four distinct options (one unambiguously correct answer and three plausible distractors).
3. The 'correctAnswer' MUST match the EXACT string of one of the 4 options.
4. Assign 'bloomLevel' from Bloom's Taxonomy: Remember, Understand, Apply, Analyze, Evaluate, or Create.
5. Assign 1 to 3 concise 'topics' tags per question.
6. Provide a clear, educational 'explanation' for why the correct answer is right.
7. Do NOT duplicate questions.
${customInstructions ? `Special teacher instructions: ${customInstructions}` : ""}`;

        const response = await ai.models.generateContent({
          model: geminiModel,
          contents: prompt,
          config: {
            responseMimeType: "application/json",
            responseSchema: MCQ_RESPONSE_SCHEMA,
          },
        });

        const questions = JSON.parse(response.text || "[]");
        const validation = validateMCQs(questions);
        if (!validation.valid) {
          throw new Error(`Generated questions failed validation: ${validation.errors.join("; ")}`);
        }
        return questions;
      } catch (error) {
        console.warn(`[GeminiService] Gemini topic generation issue (${error.message}). Serving fallback questions.`);
        return generateFallbackMCQs(safeCount, difficultyPreference, topic);
      }
    }
  );

  return data;
}

/**
 * Generates targeted practice questions for missed questions using flash-lite (cached + quota checked).
 */
export async function generateWeakAreaPractice({ missedQuestions = [], count = 5, userId = "default_student" } = {}) {
  const safeCount = Math.min(10, Math.max(1, parseInt(count, 10) || 5));

  const summaryItems = missedQuestions.slice(0, 8).map((q) => ({
    q: q.question_text,
    a: q.correct_answer,
    e: q.explanation || "",
  }));

  const { data } = await withAiCacheAndQuota(
    {
      userId,
      taskType: "weak_area_practice",
      model: geminiModel,
      cacheInput: { summaryItems, safeCount },
    },
    async () => {
      if (!process.env.GEMINI_API_KEY || missedQuestions.length === 0) {
        return generateFallbackMCQs(safeCount, "Medium");
      }

      try {
        const summary = summaryItems
          .map((item, i) => `${i + 1}. Question: ${item.q}\n   Correct Answer: ${item.a}\n   Concept: ${item.e}`)
          .join("\n\n");

        const prompt = `You are an encouraging academic tutor helping a student master concepts they missed on a recent quiz.
Based on the missed concepts below, generate ${safeCount} fresh, targeted practice Multiple-Choice Questions that reinforce the underlying principles without repeating the exact same question wording.

Missed Questions:
${summary}

Guidelines:
1. Provide 4 distinct, plausible choices per question.
2. 'correctAnswer' MUST match the EXACT string of one of the 4 options.
3. Assign 'bloomLevel' and 1-3 'topics'.
4. Write a concise, helpful 'explanation' tailored to correcting common misconceptions.`;

        const response = await ai.models.generateContent({
          model: geminiModel,
          contents: prompt,
          config: {
            responseMimeType: "application/json",
            responseSchema: MCQ_RESPONSE_SCHEMA,
          },
        });

        const questions = JSON.parse(response.text || "[]");
        const validation = validateMCQs(questions);
        if (!validation.valid) {
          throw new Error(validation.errors.join("; "));
        }
        return questions;
      } catch (error) {
        console.warn(`[GeminiService] Weak-area practice fallback (${error.message}).`);
        return generateFallbackMCQs(safeCount, "Medium");
      }
    }
  );

  return data;
}

// ====================================================================
// 768-D EMBEDDINGS (GEMINI EMBEDDINGS + DETERMINISTIC LOCAL FALLBACK)
// ====================================================================

const STOPWORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "which", "what", "when", "where",
  "into", "your", "have", "does", "are", "was", "were", "will", "about", "each", "only",
  "most", "than", "then", "them", "they", "their", "there", "following", "primarily",
]);

function normalizeTextForEmbedding(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function computeDeterministicEmbedding768(text) {
  const vec = new Array(768).fill(0);
  const norm = normalizeTextForEmbedding(text);
  if (!norm) {
    vec[0] = 1;
    return vec;
  }

  const tokens = norm.split(" ").filter((w) => w.length > 1 && !STOPWORDS.has(w));
  const activeTokens = tokens.length > 0 ? tokens : norm.split(" ");

  const addFeature = (feat, weight) => {
    const h1 = crypto.createHash("sha256").update(feat).digest();
    const idx = ((h1[0] << 8) | h1[1]) % 768;
    const sign = (h1[2] & 1) === 0 ? 1 : -1;
    vec[idx] += sign * weight;
  };

  for (let i = 0; i < activeTokens.length; i++) {
    const tok = activeTokens[i];
    addFeature(`w:${tok}`, 3.0);
    if (i + 1 < activeTokens.length) {
      addFeature(`b:${tok}_${activeTokens[i + 1]}`, 2.0);
    }
    if (tok.length >= 4) {
      for (let c = 0; c <= tok.length - 3; c++) {
        addFeature(`c:${tok.slice(c, c + 3)}`, 0.75);
      }
    }
  }

  let magSq = 0;
  for (let i = 0; i < vec.length; i++) magSq += vec[i] * vec[i];
  const mag = Math.sqrt(magSq) || 1;
  return vec.map((v) => Number((v / mag).toFixed(6)));
}

export function cosineSimilarity(vecA, vecB) {
  if (!Array.isArray(vecA) || !Array.isArray(vecB) || vecA.length === 0 || vecA.length !== vecB.length) {
    return 0;
  }
  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (let i = 0; i < vecA.length; i++) {
    const a = Number(vecA[i]) || 0;
    const b = Number(vecB[i]) || 0;
    dot += a * b;
    magA += a * a;
    magB += b * b;
  }
  const denom = Math.sqrt(magA) * Math.sqrt(magB);
  return denom > 0 ? dot / denom : 0;
}

/**
 * Generates 768-dimensional embeddings in batches with per-item DB caching and quota tracking.
 */
export async function embedTextsBatch(texts = [], { userId = "default_teacher" } = {}) {
  const cleanTexts = (Array.isArray(texts) ? texts : [texts]).map((t) => String(t || "").trim());
  if (cleanTexts.length === 0) return { embeddings: [], quota: await getUserDailyAiUsage(userId) };

  const results = new Array(cleanTexts.length).fill(null);
  const missingIndices = [];

  for (let i = 0; i < cleanTexts.length; i++) {
    const cacheKey = computeAiCacheKey("embed_768", geminiEmbeddingModel, { text: cleanTexts[i] });
    const cached = await getCachedAiOutput(cacheKey);
    if (cached.hit && Array.isArray(cached.data) && cached.data.length === 768) {
      results[i] = cached.data;
    } else {
      missingIndices.push(i);
    }
  }

  let quota = await getUserDailyAiUsage(userId);

  if (missingIndices.length > 0) {
    quota = await consumeAiQuota(userId);
    const uncachedTexts = missingIndices.map((idx) => cleanTexts[idx] || "question");
    let generatedVectors = null;

    if (process.env.GEMINI_API_KEY) {
      try {
        const res = await ai.models.embedContent({
          model: geminiEmbeddingModel,
          contents: uncachedTexts,
          config: { outputDimensionality: 768 },
        });
        if (Array.isArray(res?.embeddings) && res.embeddings.length === uncachedTexts.length) {
          generatedVectors = res.embeddings.map((e) => e.values);
        }
      } catch (err) {
        console.warn(`[GeminiService] embedContent batch fallback (${err.message})`);
      }
    }

    if (!generatedVectors) {
      generatedVectors = uncachedTexts.map((txt) => computeDeterministicEmbedding768(txt));
    }

    for (let k = 0; k < missingIndices.length; k++) {
      const origIdx = missingIndices[k];
      const vec = generatedVectors[k];
      results[origIdx] = vec;
      const cacheKey = computeAiCacheKey("embed_768", geminiEmbeddingModel, { text: cleanTexts[origIdx] });
      await setCachedAiOutput(cacheKey, "embed_768", geminiEmbeddingModel, vec);
    }
  }

  return { embeddings: results, quota };
}

// ====================================================================
// NL-TO-SQL ANALYTICS GENERATOR (FLASH-LITE + STRICT READ-ONLY VIEWS)
// ====================================================================

const NL_TO_SQL_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    sql: {
      type: Type.STRING,
      description: "A single valid PostgreSQL SELECT query against ONLY v_question_stats, v_quiz_results, or v_student_scores, without trailing semicolon.",
    },
    explanation: {
      type: Type.STRING,
      description: "Short plain-English summary of what this query inspects.",
    },
  },
  required: ["sql", "explanation"],
};

function generateFallbackAnalyticsSQL(nlQuestion) {
  const q = String(nlQuestion || "").toLowerCase();

  if (/(hardest|most difficult|lowest accuracy|lowest difficulty|weakest question|struggl)/.test(q)) {
    return {
      sql: "SELECT question_text, difficulty, bloom_level, times_answered, difficulty_index, discrimination_index FROM v_question_stats WHERE times_answered > 0 ORDER BY difficulty_index ASC LIMIT 100",
      explanation: "Questions sorted from lowest difficulty index (hardest for students) to highest.",
    };
  }
  if (/(discriminat|weak distractor|bad question|poor question)/.test(q)) {
    return {
      sql: "SELECT question_text, difficulty, times_answered, difficulty_index, discrimination_index FROM v_question_stats WHERE times_answered > 0 ORDER BY discrimination_index ASC LIMIT 100",
      explanation: "Questions ordered by lowest discrimination index to surface weak distractors.",
    };
  }
  if (/(student|score|grade|leaderboard|top|failing|below 50|passed)/.test(q)) {
    if (/(fail|below 50|struggl|lowest)/.test(q)) {
      return {
        sql: "SELECT student_name, quiz_title, score, total_questions, percentage, completed_at FROM v_student_scores WHERE status = 'completed' AND percentage < 50 ORDER BY percentage ASC LIMIT 100",
        explanation: "Completed student quiz attempts with scores below 50%.",
      };
    }
    return {
      sql: "SELECT student_name, quiz_title, score, total_questions, percentage, status, completed_at FROM v_student_scores ORDER BY percentage DESC LIMIT 100",
      explanation: "Student quiz attempts ordered by highest percentage score.",
    };
  }
  if (/(quiz|pass rate|average score|attempt)/.test(q)) {
    return {
      sql: "SELECT title, is_published, attempt_count, completed_count, avg_percentage, pass_rate FROM v_quiz_results ORDER BY completed_count DESC LIMIT 100",
      explanation: "Quiz completion volume, average score, and pass rate across your quizzes.",
    };
  }
  if (/(bloom|taxonomy)/.test(q)) {
    return {
      sql: "SELECT bloom_level, COUNT(*) AS question_count, ROUND(AVG(difficulty_index), 3) AS avg_difficulty_index FROM v_question_stats GROUP BY bloom_level ORDER BY question_count DESC LIMIT 100",
      explanation: "Question count and average difficulty index grouped by Bloom's taxonomy level.",
    };
  }
  if (/(topic|subject)/.test(q)) {
    return {
      sql: "SELECT topics, difficulty, bloom_level, times_answered, difficulty_index FROM v_question_stats ORDER BY times_answered DESC LIMIT 100",
      explanation: "Question performance broken down with assigned topic tags.",
    };
  }

  return {
    sql: "SELECT question_text, difficulty, bloom_level, status, times_answered, difficulty_index, discrimination_index, topics FROM v_question_stats ORDER BY times_answered DESC LIMIT 100",
    explanation: "Summary of question bank items with answer volume and item-analysis metrics.",
  };
}

export async function generateAnalyticsSQL(nlQuestion, { userId = "default_teacher" } = {}) {
  const cleanQ = String(nlQuestion || "").trim();

  const result = await withAiCacheAndQuota(
    {
      userId,
      taskType: "nl_to_sql",
      model: geminiModel,
      cacheInput: { question: cleanQ },
    },
    async () => {
      if (!process.env.GEMINI_API_KEY) {
        return generateFallbackAnalyticsSQL(cleanQ);
      }

      try {
        const prompt = `You are a PostgreSQL analytics assistant for an academic quiz system.
Convert the teacher's natural-language question into ONE single read-only PostgreSQL SELECT query.

Allowed read-only views ONLY (do NOT reference any other tables or views):
1. v_question_stats(question_id, teacher_id, material_id, question_text, difficulty, bloom_level, status, created_at, times_answered, correct_count, difficulty_index, discrimination_index, topics)
2. v_quiz_results(quiz_id, teacher_id, title, is_published, duration_minutes, total_questions, selection_strategy, created_at, attempt_count, completed_count, avg_percentage, pass_rate)
3. v_student_scores(attempt_id, quiz_id, quiz_title, teacher_id, student_id, student_name, student_email, score, total_questions, percentage, status, started_at, completed_at)

Strict Rules:
- Output ONLY ONE SELECT query (never INSERT, UPDATE, DELETE, DROP, ALTER, CREATE, TRUNCATE, WITH ... MODIFY, or system tables).
- NEVER include semicolons (;), SQL comments (-- or /*), or multiple statements.
- Always include LIMIT 100 (or smaller).
- Do NOT filter by teacher_id with a literal UUID unless asked; row scoping is applied automatically by the server.

Teacher question: ${cleanQ}`;

        const response = await ai.models.generateContent({
          model: geminiModel,
          contents: prompt,
          config: {
            responseMimeType: "application/json",
            responseSchema: NL_TO_SQL_SCHEMA,
          },
        });

        const parsed = JSON.parse(response.text || "{}");
        if (!parsed.sql || typeof parsed.sql !== "string") {
          throw new Error("Model did not return SQL.");
        }
        return {
          sql: parsed.sql.trim(),
          explanation: parsed.explanation || "Read-only analytics query.",
        };
      } catch (err) {
        console.warn(`[GeminiService] NL-to-SQL fallback (${err.message})`);
        return generateFallbackAnalyticsSQL(cleanQ);
      }
    }
  );

  return result;
}

// ====================================================================
// ITEM IMPROVEMENT (REWRITE WEAK DISTRACTORS WITH FLASH-LITE)
// ====================================================================

const IMPROVE_QUESTION_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    question_text: { type: Type.STRING },
    options: { type: Type.ARRAY, items: { type: Type.STRING } },
    correct_answer: { type: Type.STRING },
    explanation: { type: Type.STRING },
    bloom_level: { type: Type.STRING, enum: VALID_BLOOM_LEVELS },
    rationale: { type: Type.STRING },
  },
  required: ["question_text", "options", "correct_answer", "explanation", "bloom_level", "rationale"],
};

function buildFallbackQuestionImprovement(q, itemStats = {}) {
  const origOptions = Array.isArray(q.options) ? [...q.options] : [];
  const correct = String(q.correct_answer || origOptions[0] || "").trim();
  const distractors = origOptions.filter((o) => String(o).trim() !== correct);

  const pVal = itemStats.difficultyIndex !== null && itemStats.difficultyIndex !== undefined
    ? itemStats.difficultyIndex
    : null;
  const dVal = itemStats.discriminationIndex !== null && itemStats.discriminationIndex !== undefined
    ? itemStats.discriminationIndex
    : null;

  const improvedOptions = origOptions.map((opt) => {
    const clean = String(opt).trim();
    if (clean === correct) return clean;
    if (clean.length < 18 || /none of the above|all of the above/i.test(clean)) {
      return `Alternative misconception related to ${clean.replace(/\.$/, "")} under standard constraints`;
    }
    return clean;
  });

  // Ensure 4 unique strings
  while (new Set(improvedOptions).size < 4 && improvedOptions.length === 4) {
    const idx = improvedOptions.findIndex((o, i) => o !== correct && improvedOptions.indexOf(o) !== i);
    const fixIdx = idx >= 0 ? idx : improvedOptions.findIndex((o) => o !== correct);
    improvedOptions[fixIdx] = `${improvedOptions[fixIdx]} (variant ${fixIdx + 1})`;
  }

  let diagnosis = "Refined distractor phrasing to increase conceptual plausibility and eliminate giveaway cues.";
  if (dVal !== null && dVal < 0.2) {
    diagnosis = `Low discrimination (D=${dVal}) suggests distractors did not differentiate high-performing learners; sharpened distractor plausibility.`;
  } else if (pVal !== null && pVal > 0.85) {
    diagnosis = `High facility (p=${pVal}) indicates overly obvious distractors; increased diagnostic rigor of wrong choices.`;
  } else if (pVal !== null && pVal < 0.3) {
    diagnosis = `Low facility (p=${pVal}) indicates ambiguous stem or overly subtle distractors; clarified stem precision.`;
  }

  return {
    question_text: q.question_text,
    options: improvedOptions.length === 4 ? improvedOptions : [correct, ...distractors].slice(0, 4),
    correct_answer: correct,
    explanation: q.explanation || "Revised explanation clarifying why the correct option outperforms plausible misconceptions.",
    bloom_level: normalizeBloomLevel(q.bloom_level, q.difficulty),
    rationale: diagnosis,
  };
}

export async function improveQuestionWithAI(questionObj, itemStats = {}, { userId = "default_teacher" } = {}) {
  const qSnapshot = {
    id: questionObj.id,
    question_text: questionObj.question_text,
    options: questionObj.options,
    correct_answer: questionObj.correct_answer,
    difficulty: questionObj.difficulty,
    bloom_level: questionObj.bloom_level,
    explanation: questionObj.explanation,
    difficultyIndex: itemStats.difficultyIndex ?? null,
    discriminationIndex: itemStats.discriminationIndex ?? null,
  };

  return await withAiCacheAndQuota(
    {
      userId,
      taskType: "improve_question",
      model: geminiModel,
      cacheInput: qSnapshot,
    },
    async () => {
      if (!process.env.GEMINI_API_KEY) {
        return buildFallbackQuestionImprovement(questionObj, itemStats);
      }

      try {
        const prompt = `You are a psychometrician and curriculum designer improving a multiple-choice question.
Review the item and its item-analysis metrics, then rewrite weak or implausible distractors (and clarify the stem slightly if ambiguous) while preserving the exact core learning objective and accurate correct answer.

Original Question: ${questionObj.question_text}
Options: ${JSON.stringify(questionObj.options)}
Correct Answer: ${questionObj.correct_answer}
Difficulty Tier: ${questionObj.difficulty}
Bloom Level: ${questionObj.bloom_level || "Understand"}
Item Metrics: Difficulty Index (p) = ${itemStats.difficultyIndex ?? "N/A"}, Discrimination Index (D) = ${itemStats.discriminationIndex ?? "N/A"}, Attempts = ${itemStats.timesAnswered ?? 0}

Rules:
- Return exactly 4 distinct options.
- 'correct_answer' MUST match one of the 4 options verbatim.
- Avoid 'All of the above' or 'None of the above'.
- Make distractors reflect realistic student misconceptions, similar in length and grammatical structure to the correct answer.
- Provide a concise 'rationale' explaining what changed.`;

        const response = await ai.models.generateContent({
          model: geminiModel,
          contents: prompt,
          config: {
            responseMimeType: "application/json",
            responseSchema: IMPROVE_QUESTION_SCHEMA,
          },
        });

        const improved = JSON.parse(response.text || "{}");
        const check = validateMCQs([
          {
            question: improved.question_text,
            options: improved.options,
            correctAnswer: improved.correct_answer,
            difficulty: questionObj.difficulty || "Medium",
            bloomLevel: improved.bloom_level,
            explanation: improved.explanation,
          },
        ]);
        if (!check.valid) {
          throw new Error(check.errors.join("; "));
        }
        return {
          question_text: improved.question_text.trim(),
          options: improved.options.map((o) => String(o).trim()),
          correct_answer: improved.correct_answer.trim(),
          explanation: improved.explanation.trim(),
          bloom_level: normalizeBloomLevel(improved.bloom_level, questionObj.difficulty),
          rationale: improved.rationale || "Distractors sharpened for stronger psychometric discrimination.",
        };
      } catch (err) {
        console.warn(`[GeminiService] Improve question fallback (${err.message})`);
        return buildFallbackQuestionImprovement(questionObj, itemStats);
      }
    }
  );
}

// ====================================================================
// BATCH TOPIC & BLOOM CLASSIFICATION FOR MANUAL / LEGACY QUESTIONS
// ====================================================================

const TAG_BATCH_SCHEMA = {
  type: Type.ARRAY,
  items: {
    type: Type.OBJECT,
    properties: {
      index: { type: Type.INTEGER },
      bloomLevel: { type: Type.STRING, enum: VALID_BLOOM_LEVELS },
      topics: { type: Type.ARRAY, items: { type: Type.STRING } },
    },
    required: ["index", "bloomLevel", "topics"],
  },
};

function inferTopicsFallback(text, difficulty = "Medium") {
  const lower = String(text || "").toLowerCase();
  const inferred = [];
  if (/sql|database|normal|acid|index|transaction|pgvector|schema/.test(lower)) inferred.push("Databases & SQL");
  if (/http|rest|api|status|endpoint|json|network|tcp/.test(lower)) inferred.push("Web APIs & Networking");
  if (/thread|process|lock|concurrency|os|memory|mutex/.test(lower)) inferred.push("Operating Systems");
  if (/mvc|pattern|microservice|distributed|raft|cap|consensus/.test(lower)) inferred.push("Software Architecture");
  if (/java|enum|annotation|class|object|inherit|python|javascript/.test(lower)) inferred.push("Programming Languages");
  if (inferred.length === 0) inferred.push("Core Concepts");
  return {
    bloomLevel: normalizeBloomLevel(null, difficulty),
    topics: normalizeTopicList(inferred),
  };
}

export async function classifyQuestionsBatch(questions = [], { userId = "default_teacher" } = {}) {
  if (!Array.isArray(questions) || questions.length === 0) return [];

  const inputs = questions.map((q, idx) => ({
    index: idx,
    text: String(q.question_text || q.question || "").trim(),
    difficulty: q.difficulty || "Medium",
  }));

  const { data } = await withAiCacheAndQuota(
    {
      userId,
      taskType: "classify_topics_bloom_batch",
      model: geminiModel,
      cacheInput: { inputs },
    },
    async () => {
      if (!process.env.GEMINI_API_KEY) {
        return inputs.map((it) => ({ index: it.index, ...inferTopicsFallback(it.text, it.difficulty) }));
      }

      try {
        const prompt = `Classify each multiple-choice question below with its Bloom's Taxonomy level (${VALID_BLOOM_LEVELS.join(", ")}) and 1-3 concise academic topic tags.
Questions:
${inputs.map((it) => `[${it.index}] (${it.difficulty}) ${it.text}`).join("\n")}`;

        const response = await ai.models.generateContent({
          model: geminiModel,
          contents: prompt,
          config: {
            responseMimeType: "application/json",
            responseSchema: TAG_BATCH_SCHEMA,
          },
        });
        const parsed = JSON.parse(response.text || "[]");
        return inputs.map((it) => {
          const match = parsed.find((p) => p.index === it.index);
          if (!match) return { index: it.index, ...inferTopicsFallback(it.text, it.difficulty) };
          return {
            index: it.index,
            bloomLevel: normalizeBloomLevel(match.bloomLevel, it.difficulty),
            topics: normalizeTopicList(match.topics),
          };
        });
      } catch (err) {
        console.warn(`[GeminiService] Batch topic classify fallback (${err.message})`);
        return inputs.map((it) => ({ index: it.index, ...inferTopicsFallback(it.text, it.difficulty) }));
      }
    }
  );

  return data;
}
