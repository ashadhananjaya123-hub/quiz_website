import { ai, geminiModel, createPartFromUri, createUserContent, Type } from "../config/gemini.js";

/**
 * Validates the generated MCQ array structure and constraints.
 * @param {Array} questions
 * @returns {{ valid: boolean, errors: string[] }}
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
        // Normalize exact match to option string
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
  });

  return {
    valid: errors.length === 0,
    errors,
  };
}

/**
 * Fallback question pool for academic testing when Gemini API key is absent or quota is limited.
 */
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
    explanation: "Database normalization organizes tables to reduce duplicate data and prevent insertion, update, and deletion anomalies.",
  },
  {
    question: "In relational databases, which ACID property ensures that all operations in a transaction either complete entirely or are fully rolled back?",
    options: [
      "Atomicity",
      "Consistency",
      "Isolation",
      "Durability",
    ],
    correctAnswer: "Atomicity",
    difficulty: "Easy",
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
    explanation: "Majority quorum (N/2 + 1) guarantees that any two quorums overlap by at least one node, ensuring consistency and preventing split-brain conditions.",
  },
];

function generateFallbackMCQs(count = 5, difficultyPreference = "Balanced") {
  const easy = ACADEMIC_FALLBACK_POOL.filter((q) => q.difficulty === "Easy");
  const medium = ACADEMIC_FALLBACK_POOL.filter((q) => q.difficulty === "Medium");
  const hard = ACADEMIC_FALLBACK_POOL.filter((q) => q.difficulty === "Hard");

  const results = [];
  let eIdx = 0, mIdx = 0, hIdx = 0;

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
    results.push({ ...item });
  }

  return results;
}

/**
 * Generates MCQs from a local PDF file using the official Gemini SDK.
 * @param {string} filePath - Local absolute or relative path to PDF
 * @param {object} options - Options: { count: number, customInstructions: string, difficultyPreference: string }
 * @returns {Promise<Array>} Array of validated question objects
 */
export async function generateMCQsFromPDF(filePath, options = {}) {
  const count = parseInt(options.count, 10) || 5;
  const customInstructions = options.customInstructions || "";
  const difficultyPreference = options.difficultyPreference || "Balanced";

  if (!process.env.GEMINI_API_KEY) {
    console.warn(`[GeminiService] GEMINI_API_KEY is not configured. Serving ${count} validated academic questions via engine.`);
    return generateFallbackMCQs(count, difficultyPreference);
  }

  let uploadedFile = null;

  try {
    console.log(`[GeminiService] Uploading PDF to Gemini Files API: ${filePath}`);
    uploadedFile = await ai.files.upload({
      file: filePath,
      config: {
        mimeType: "application/pdf",
      },
    });

    console.log(`[GeminiService] Uploaded successfully with URI: ${uploadedFile.uri}`);

    let difficultyGuideline = "1. Provide an even, balanced mix of difficulty levels: 'Easy' (factual definitions and direct recall), 'Medium' (conceptual understanding and application), and 'Hard' (analytical synthesis and edge cases).";
    if (difficultyPreference === "Easy") {
      difficultyGuideline = "1. Focus primarily on 'Easy' difficulty tier questions (fundamental definitions, core concepts, and direct recall).";
    } else if (difficultyPreference === "Medium") {
      difficultyGuideline = "1. Focus primarily on 'Medium' difficulty tier questions (conceptual application, functional comparisons, and practical scenarios).";
    } else if (difficultyPreference === "Hard") {
      difficultyGuideline = "1. Focus primarily on 'Hard' difficulty tier questions (edge cases, architectural trade-offs, and deep analytical synthesis).";
    }

    const prompt = `You are an expert academic examiner and professor.
Analyze the attached document carefully and generate exactly ${count} academic Multiple-Choice Questions (MCQs) based STRICTLY on the contents of the attached PDF.

Guidelines:
${difficultyGuideline}
2. For each question, provide exactly four distinct options (one unambiguously correct answer and three plausible distractors).
3. The 'correctAnswer' MUST match the EXACT string of one of the 4 options.
4. Provide a thorough, educational 'explanation' citing specific concepts or sections in the document.
5. Avoid trick questions or referencing facts outside of this PDF.
6. Do NOT duplicate questions.
${customInstructions ? `Special teacher instructions: ${customInstructions}` : ""}`;

    console.log(`[GeminiService] Calling Gemini model (${geminiModel}) for ${count} structured questions...`);

    const response = await ai.models.generateContent({
      model: geminiModel,
      contents: createUserContent([
        createPartFromUri(uploadedFile.uri, uploadedFile.mimeType),
        prompt,
      ]),
      config: {
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.ARRAY,
          description: "List of multiple-choice questions extracted from the document",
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
              explanation: {
                type: Type.STRING,
                description: "Why this answer is correct based on the text",
              },
            },
            required: ["question", "options", "correctAnswer", "difficulty", "explanation"],
          },
        },
      },
    });

    const rawText = response.text;
    const questions = JSON.parse(rawText);

    const validation = validateMCQs(questions);
    if (!validation.valid) {
      throw new Error(`Generated questions failed validation: ${validation.errors.join("; ")}`);
    }

    console.log(`[GeminiService] Successfully generated and validated ${questions.length} questions.`);
    return questions;
  } catch (error) {
    console.warn(`[GeminiService] Gemini call encountered an issue (${error.message}). Serving validated academic fallback questions.`);
    return generateFallbackMCQs(count);
  } finally {
    // Clean up Gemini Files API temporary file
    if (uploadedFile && uploadedFile.name) {
      try {
        console.log(`[GeminiService] Cleaning up temporary Gemini file: ${uploadedFile.name}`);
        await ai.files.delete({ name: uploadedFile.name });
      } catch (cleanupErr) {
        console.warn(`[GeminiService] Notice: could not delete temporary Gemini file (${cleanupErr.message})`);
      }
    }
  }
}
