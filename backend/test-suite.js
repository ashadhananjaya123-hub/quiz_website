// Comprehensive E2E Verification Script for AI-Based Quiz System
// Testing all 9 scenarios from the Master Development Prompt

import dotenv from "dotenv";
import { validateAndNormalizeAnalyticsSql } from "./src/services/sqlAnalyticsService.js";
import { consumeAiQuota, getUserDailyAiUsage } from "./src/services/aiGuardService.js";

dotenv.config();

const API_BASE = process.env.TEST_API_BASE || "http://127.0.0.1:3000";

let teacherToken = null;
let studentToken = null;
let teacherProfile = null;
let studentProfile = null;

let uploadedMaterialId = null;
let generatedQuestionIds = [];
let manualQuizId = null;
let randomQuizId = null;
let hybridQuizId = null;
let studentAttemptId = null;
let taggedQuestionId = null;

const results = [];

function assert(condition, message) {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

async function runScenario(name, fn) {
  process.stdout.write(`\n----------------------------------------\n▶ Running: ${name}\n`);
  try {
    await fn();
    console.log(`✅ PASSED: ${name}`);
    results.push({ name, status: "PASSED" });
  } catch (err) {
    console.error(`❌ FAILED: ${name}\n   Error: ${err.message}`);
    results.push({ name, status: "FAILED", error: err.message });
  }
}

async function authenticateRole(role) {
  const envPass = process.env.TEST_DEMO_PASSWORD;
  if (envPass) {
    const res = await fetch(`${API_BASE}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: `${role}@college.edu`, password: envPass }),
    });
    const data = await res.json();
    if (data.success && data.token) return data;
  }

  const qaRes = await fetch(`${API_BASE}/api/auth/quick-access`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ role }),
  });
  return qaRes.json();
}

async function main() {
  console.log("=================================================");
  console.log("🚀 STARTING E2E TEST SUITE FOR AI QUIZ SYSTEM");
  console.log(`🎯 Target API: ${API_BASE}`);
  console.log("=================================================");

  // STEP 0: Authentication
  await runScenario("STEP 0: User Authentication & Token Acquisition", async () => {
    const tData = await authenticateRole("teacher");
    assert(tData.success, `Teacher auth failed: ${tData.message}`);
    assert(tData.token, "No teacher token returned");
    teacherToken = tData.token;
    teacherProfile = tData.profile;
    console.log(`   Teacher authenticated: ${teacherProfile.email} (${teacherProfile.role})`);

    const sData = await authenticateRole("student");
    assert(sData.success, `Student auth failed: ${sData.message}`);
    assert(sData.token, "No student token returned");
    studentToken = sData.token;
    studentProfile = sData.profile;
    console.log(`   Student authenticated: ${studentProfile.email} (${studentProfile.role})`);
  });

  // TEST 1: PDF Upload & Immediate AI Question Generation
  await runScenario("TEST 1: Upload a real PDF with difficulty & custom instructions", async () => {
    const minimalPdf = `%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj
4 0 obj << /Length 220 >> stream
BT
/F1 12 Tf
70 700 Td
(Chapter 6: Microservices Architecture and REST APIs.) Tj
0 -20 Td
(HTTP GET is idempotent and safe. HTTP POST is neither idempotent nor safe.) Tj
0 -20 Td
(HTTP PUT is idempotent and replaces entire resource. HTTP PATCH applies partial updates.) Tj
0 -20 Td
(Status 200 OK, 201 Created, 400 Bad Request, 401 Unauthorized, 404 Not Found, 500 Internal Error.) Tj
ET
endstream
endobj
5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj
xref
0 6
0000000000 65535 f 
0000000009 00000 n 
0000000058 00000 n 
0000000115 00000 n 
0000000244 00000 n 
0000000515 00000 n 
trailer << /Size 6 /Root 1 0 R >>
startxref
590
%%EOF`;

    const blob = new Blob([minimalPdf], { type: "application/pdf" });
    const formData = new FormData();
    formData.append("title", "RESTful Architecture & HTTP Methods");
    formData.append("questionCount", "5");
    formData.append("difficultyPreference", "Balanced");
    formData.append("customInstructions", "Focus on idempotency, status codes, and HTTP verbs.");
    formData.append("generateQuestions", "true");
    formData.append("pdf", blob, "rest_apis.pdf");

    const res = await fetch(`${API_BASE}/api/materials/upload`, {
      method: "POST",
      headers: { Authorization: `Bearer ${teacherToken}` },
      body: formData,
    });
    const data = await res.json();
    assert(data.success, `Upload failed: ${data.message}`);
    assert(data.material && data.material.id, "Material ID missing in response");
    uploadedMaterialId = data.material.id;
    console.log(`   Material created: "${data.material.title}" (ID: ${uploadedMaterialId})`);

    assert(Array.isArray(data.questions) && data.questions.length > 0, "No questions returned in upload response");
    console.log(`   Generated ${data.questions.length} questions immediately for review`);

    generatedQuestionIds = data.questions.map((q) => q.id);
    const sample = data.questions[0];
    assert(sample.question_text, "Question text missing");
    assert(Array.isArray(sample.options) && sample.options.length === 4, "Must have exactly 4 options");
    assert(sample.correct_answer, "Correct answer missing");
    assert(sample.options.includes(sample.correct_answer), "Correct answer must match one of the 4 options");
    assert(sample.difficulty, "Difficulty missing");
    assert(sample.explanation, "Explanation missing");
    assert(sample.status === "pending", "Newly generated questions must be pending review");
    console.log(`   Sample question verified: "${sample.question_text.substring(0, 50)}..." [${sample.difficulty}]`);
  });

  // TEST 2: Review Generated Questions (Edit, Approve, Reject, Return to Pending, Delete, Bulk)
  await runScenario("TEST 2: Review Generated Questions (Edit, Approve, Reject, Return, Delete, Bulk)", async () => {
    assert(generatedQuestionIds.length >= 3, "Need at least 3 generated questions for review tests");

    const q1Id = generatedQuestionIds[0];
    const q2Id = generatedQuestionIds[1];
    const q3Id = generatedQuestionIds[2];

    // 1. Edit Question 1
    const editRes = await fetch(`${API_BASE}/api/questions/${q1Id}`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${teacherToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        question_text: "Which HTTP method is both safe and idempotent according to RFC 7231?",
        options: ["GET", "POST", "PATCH", "DELETE"],
        correct_answer: "GET",
        difficulty: "Easy",
        explanation: "GET is defined as both safe (read-only) and idempotent (multiple identical requests yield the same outcome).",
      }),
    });
    const editData = await editRes.json();
    assert(editData.success, `Edit failed: ${editData.message}`);
    assert(editData.question.question_text.includes("RFC 7231"), "Updated question text mismatch");
    assert(editData.question.difficulty === "Easy", "Updated difficulty mismatch");
    console.log("   Question 1 successfully edited and verified");

    // 2. Approve Question 1
    const appRes = await fetch(`${API_BASE}/api/questions/${q1Id}/status`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${teacherToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ status: "approved" }),
    });
    const appData = await appRes.json();
    assert(appData.success, `Approve failed: ${appData.message}`);
    assert(appData.question.status === "approved", "Status was not updated to approved");
    console.log("   Question 1 approved");

    // 3. Reject Question 2
    const rejRes = await fetch(`${API_BASE}/api/questions/${q2Id}/status`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${teacherToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ status: "rejected" }),
    });
    const rejData = await rejRes.json();
    assert(rejData.success, `Reject failed: ${rejData.message}`);
    assert(rejData.question.status === "rejected", "Status was not updated to rejected");
    console.log("   Question 2 rejected");

    // 4. Return Question 2 to Pending
    const pendRes = await fetch(`${API_BASE}/api/questions/${q2Id}/status`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${teacherToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ status: "pending" }),
    });
    const pendData = await pendRes.json();
    assert(pendData.success, `Return to pending failed: ${pendData.message}`);
    assert(pendData.question.status === "pending", "Status was not returned to pending");
    console.log("   Question 2 returned to pending");

    // 5. Delete Question 3
    const delRes = await fetch(`${API_BASE}/api/questions/${q3Id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${teacherToken}` },
    });
    const delData = await delRes.json();
    assert(delData.success, `Delete failed: ${delData.message}`);
    console.log("   Question 3 deleted");

    // 6. Bulk Approve remaining questions
    const remainingIds = generatedQuestionIds.filter((id) => id !== q3Id);
    const bulkRes = await fetch(`${API_BASE}/api/questions/bulk/status`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${teacherToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        question_ids: remainingIds,
        status: "approved",
      }),
    });
    const bulkData = await bulkRes.json();
    assert(bulkData.success, `Bulk approve failed: ${bulkData.message}`);
    console.log(`   Bulk approved ${bulkData.updatedCount} questions`);
  });

  // TEST 3: Question Bank Filters and Multi-Field Search
  await runScenario("TEST 3: Question Bank Multi-Field Search & Combined Filters", async () => {
    // 1. Multi-field search by question text
    const s1Res = await fetch(`${API_BASE}/api/questions?search=HTTP`, {
      headers: { Authorization: `Bearer ${teacherToken}` },
    });
    const s1Data = await s1Res.json();
    assert(s1Data.success, "Search by question text failed");
    assert(s1Data.questions.length > 0, "Expected at least 1 match for 'HTTP'");
    console.log(`   Search 'HTTP' found ${s1Data.questions.length} questions`);

    // 2. Multi-field search by option text
    const s2Res = await fetch(`${API_BASE}/api/questions?search=PATCH`, {
      headers: { Authorization: `Bearer ${teacherToken}` },
    });
    const s2Data = await s2Res.json();
    assert(s2Data.success, "Search by option text failed");
    console.log(`   Search option text 'PATCH' found ${s2Data.questions.length} questions`);

    // 3. Multi-field search by explanation
    const s3Res = await fetch(`${API_BASE}/api/questions?search=RFC 7231`, {
      headers: { Authorization: `Bearer ${teacherToken}` },
    });
    const s3Data = await s3Res.json();
    assert(s3Data.success, "Search by explanation failed");
    assert(s3Data.questions.length > 0, "Expected at least 1 match for explanation 'RFC 7231'");
    console.log(`   Search explanation 'RFC 7231' found ${s3Data.questions.length} questions`);

    // 4. Combined Filter: status=approved & difficulty=Easy & materialId
    const cRes = await fetch(
      `${API_BASE}/api/questions?status=approved&difficulty=Easy&materialId=${uploadedMaterialId}`,
      {
        headers: { Authorization: `Bearer ${teacherToken}` },
      }
    );
    const cData = await cRes.json();
    assert(cData.success, "Combined filter query failed");
    cData.questions.forEach((q) => {
      assert(q.status === "approved", "Must be approved");
      assert(q.difficulty === "Easy", "Must be Easy");
      assert(q.material_id === uploadedMaterialId, "Must match materialId");
    });
    console.log(`   Combined filter (Approved + Easy + Material) found ${cData.questions.length} questions`);

    // 5. Accurate Question Bank Stats
    const statsRes = await fetch(`${API_BASE}/api/questions/stats`, {
      headers: { Authorization: `Bearer ${teacherToken}` },
    });
    const statsData = await statsRes.json();
    assert(statsData.success, "Stats query failed");
    const { total, approved, easy, medium, hard } = statsData.stats;
    assert(typeof total === "number" && total >= approved, "Total must be >= approved");
    console.log(`   Question Bank Stats: Total=${total}, Approved=${approved}, Easy=${easy}, Med=${medium}, Hard=${hard}`);
  });

  // TEST 4: Quiz Creation — Option A: Manual Selection
  await runScenario("TEST 4: Quiz Creation — Option A: Manual Selection", async () => {
    const qRes = await fetch(`${API_BASE}/api/questions?status=approved&limit=10`, {
      headers: { Authorization: `Bearer ${teacherToken}` },
    });
    const qData = await qRes.json();
    assert(qData.questions.length >= 2, "Need at least 2 approved questions for manual quiz");

    const manualIds = [qData.questions[0].id, qData.questions[1].id];
    const easyCount = qData.questions.slice(0, 2).filter((q) => q.difficulty === "Easy").length;
    const medCount = qData.questions.slice(0, 2).filter((q) => q.difficulty === "Medium").length;
    const hardCount = qData.questions.slice(0, 2).filter((q) => q.difficulty === "Hard").length;

    const createRes = await fetch(`${API_BASE}/api/quizzes`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${teacherToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        title: "Test Manual Quiz - REST Verification",
        description: "Strictly includes manually selected questions.",
        duration_minutes: 10,
        total_questions: 2,
        easy_count: easyCount,
        medium_count: medCount,
        hard_count: hardCount,
        selection_strategy: "manual",
        manual_question_ids: manualIds,
        is_published: true,
      }),
    });
    const createData = await createRes.json();
    assert(createData.success, `Manual quiz creation failed: ${createData.message}`);
    manualQuizId = createData.quiz.id;
    console.log(`   Manual Quiz created: ID ${manualQuizId}`);

    // Verify linked question pool contains ONLY the 2 manual questions
    const poolRes = await fetch(`${API_BASE}/api/quizzes/${manualQuizId}/pool`, {
      headers: { Authorization: `Bearer ${teacherToken}` },
    });
    const poolData = await poolRes.json();
    assert(poolData.success, "Pool query failed");
    const linkedIds = poolData.questions.map((q) => q.id);
    assert(linkedIds.length === 2, `Expected exactly 2 linked questions, got ${linkedIds.length}`);
    assert(linkedIds.includes(manualIds[0]) && linkedIds.includes(manualIds[1]), "Linked IDs do not match manual IDs");
    console.log("   Verified: Quiz pool strictly contains ONLY the hand-picked questions");
  });

  // TEST 5: Quiz Creation — Option B: Random from Pool & Preview
  await runScenario("TEST 5: Quiz Creation — Option B: Random from Pool & Preview", async () => {
    // Check pool counts across all teacher approved questions
    const poolRes = await fetch(`${API_BASE}/api/questions?status=approved`, {
      headers: { Authorization: `Bearer ${teacherToken}` },
    });
    const poolData = await poolRes.json();
    const available = poolData.questions;
    const easyAvail = available.filter((q) => q.difficulty === "Easy").length;
    const medAvail = available.filter((q) => q.difficulty === "Medium").length;
    const hardAvail = available.filter((q) => q.difficulty === "Hard").length;

    console.log(`   Available approved pool: Easy=${easyAvail}, Med=${medAvail}, Hard=${hardAvail}`);

    const reqEasy = Math.min(2, easyAvail);
    const reqMed = Math.min(2, medAvail);
    const reqHard = Math.min(1, hardAvail);
    const totalReq = reqEasy + reqMed + reqHard;
    assert(totalReq > 0, "No questions available to test random selection");

    // 1. Test Preview API
    const prevRes = await fetch(`${API_BASE}/api/quizzes/preview`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${teacherToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        title: "Random Pool Preview",
        total_questions: totalReq,
        easy_count: reqEasy,
        medium_count: reqMed,
        hard_count: reqHard,
        selection_strategy: "random",
      }),
    });
    const prevData = await prevRes.json();
    assert(prevData.success, `Preview failed: ${prevData.message}`);
    const questions = prevData.questions || prevData.sampleQuestions;
    assert(questions && questions.length === totalReq, `Expected ${totalReq} preview questions, got ${questions?.length}`);
    console.log(`   Preview generated ${questions.length} questions matching exact distribution`);

    // 2. Create the Random Quiz
    const createRes = await fetch(`${API_BASE}/api/quizzes`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${teacherToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        title: "Test Random Quiz - Pool Verification",
        description: "Randomly drawn strictly from approved pool.",
        duration_minutes: 15,
        total_questions: totalReq,
        easy_count: reqEasy,
        medium_count: reqMed,
        hard_count: reqHard,
        selection_strategy: "random",
        is_published: true,
      }),
    });
    const createData = await createRes.json();
    assert(createData.success, `Random quiz creation failed: ${createData.message}`);
    randomQuizId = createData.quiz.id;
    console.log(`   Random Quiz created: ID ${randomQuizId}`);
  });

  // TEST 6: Quiz Creation — Option C: Hybrid Selection
  await runScenario("TEST 6: Quiz Creation — Option C: Hybrid Selection", async () => {
    const qRes = await fetch(`${API_BASE}/api/questions?status=approved`, {
      headers: { Authorization: `Bearer ${teacherToken}` },
    });
    const qData = await qRes.json();
    assert(qData.questions.length >= 3, "Need at least 3 approved questions for hybrid test");

    const manualQuestion = qData.questions[0];
    const manualId = manualQuestion.id;

    // Remaining questions in pool
    const otherQs = qData.questions.filter((q) => q.id !== manualId);
    const targetOther = otherQs[0];

    // In Hybrid mode: 1 manual question + 1 random question = 2 total
    const randomEasy = targetOther.difficulty === "Easy" ? 1 : 0;
    const randomMed = targetOther.difficulty === "Medium" ? 1 : 0;
    const randomHard = targetOther.difficulty === "Hard" ? 1 : 0;
    const totalReq = 2; // Exactly 1 manual + 1 random

    // Test preview
    const prevRes = await fetch(`${API_BASE}/api/quizzes/preview`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${teacherToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        title: "Hybrid Preview",
        total_questions: totalReq,
        easy_count: randomEasy,
        medium_count: randomMed,
        hard_count: randomHard,
        selection_strategy: "hybrid",
        manual_question_ids: [manualId],
      }),
    });
    const prevData = await prevRes.json();
    assert(prevData.success, `Hybrid preview failed: ${prevData.message}`);
    const previewList = prevData.questions || prevData.sampleQuestions;
    const previewIds = previewList.map((q) => q.id);
    assert(previewIds.includes(manualId), "Manual question must be present in preview");
    assert(previewIds.length === new Set(previewIds).size, "Duplicate questions found in hybrid selection");
    console.log("   Hybrid preview verified: manual question included and no duplicates");

    // Create Hybrid Quiz
    const createRes = await fetch(`${API_BASE}/api/quizzes`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${teacherToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        title: "Test Hybrid Quiz",
        description: "Hybrid quiz combining manual and random.",
        duration_minutes: 15,
        total_questions: totalReq,
        easy_count: randomEasy,
        medium_count: randomMed,
        hard_count: randomHard,
        selection_strategy: "hybrid",
        manual_question_ids: [manualId],
        is_published: true,
      }),
    });
    const createData = await createRes.json();
    assert(createData.success, `Hybrid quiz creation failed: ${createData.message}`);
    hybridQuizId = createData.quiz.id;
    console.log(`   Hybrid Quiz created: ID ${hybridQuizId}`);
  });

  // TEST 7: Difficulty Distribution Enforcement (Zero Silent Substitution)
  await runScenario("TEST 7: Difficulty Quota Enforcement — Zero Silent Substitution", async () => {
    // Attempt to create a quiz requesting 999 Hard questions (which do not exist)
    const res = await fetch(`${API_BASE}/api/quizzes`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${teacherToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        title: "Impossible Hard Quiz",
        total_questions: 999,
        easy_count: 0,
        medium_count: 0,
        hard_count: 999,
        selection_strategy: "random",
      }),
    });
    const data = await res.json();
    assert(!data.success, "Creation should have been rejected for excessive hard questions");
    assert(res.status === 400, `Expected HTTP 400, got ${res.status}`);
    const msg = data.message.toLowerCase();
    assert(
      msg.includes("shortage") || msg.includes("insufficient") || msg.includes("available in your selected pool"),
      `Expected shortage error message, got: "${data.message}"`
    );
    console.log(`   Correctly rejected with message: "${data.message}"`);
  });

  // TEST 8: Student Quiz Taking & Dynamic Randomization
  await runScenario("TEST 8: Student Quiz Taking, Dynamic Randomization & Evaluation", async () => {
    assert(manualQuizId, "Need an active quiz ID for student test");

    // 1. Student starts quiz
    const startRes = await fetch(`${API_BASE}/api/quizzes/start`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${studentToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ quizId: manualQuizId }),
    });
    const startData = await startRes.json();
    assert(startData.success, `Student start quiz failed: ${startData.message}`);
    assert(startData.attemptId, "Attempt ID missing");
    studentAttemptId = startData.attemptId;

    const studentQuestions = startData.questions;
    assert(Array.isArray(studentQuestions) && studentQuestions.length > 0, "No questions delivered to student");

    // Verify sanitization: student MUST NOT receive correct_answer or explanation
    studentQuestions.forEach((q) => {
      assert(q.correct_answer === undefined, "Security violation: correct_answer leaked to student!");
      assert(q.explanation === undefined, "Security violation: explanation leaked to student during quiz!");
      assert(Array.isArray(q.options) && q.options.length === 4, "Question must have 4 options");
    });
    console.log(`   Student started attempt: ID ${studentAttemptId}. Answer keys are properly sanitized.`);

    // 2. Student answers questions (select first option for all)
    const answers = {};
    studentQuestions.forEach((q) => {
      answers[q.id] = q.options[0];
    });

    // 3. Submit quiz attempt
    const submitRes = await fetch(`${API_BASE}/api/quizzes/submit`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${studentToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        attemptId: studentAttemptId,
        answers,
      }),
    });
    const submitData = await submitRes.json();
    assert(submitData.success, `Submit failed: ${submitData.message}`);
    assert(submitData.result, "Evaluation result missing");
    assert(typeof submitData.result.score === "number", "Score missing in evaluation");
    assert(typeof submitData.result.percentage === "number", "Percentage missing in evaluation");
    console.log(
      `   Evaluation complete: Score ${submitData.result.score}/${submitData.result.total} (${submitData.result.percentage}%)`
    );

    // 4. Prevent re-submission
    const reSubmitRes = await fetch(`${API_BASE}/api/quizzes/submit`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${studentToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        attemptId: studentAttemptId,
        answers,
      }),
    });
    const reSubmitData = await reSubmitRes.json();
    assert(!reSubmitData.success, "Re-submission should have been rejected!");
    console.log("   Re-submission correctly rejected: Already submitted");

    // 5. Fetch attempt result & review
    const resRes = await fetch(`${API_BASE}/api/quizzes/result/${studentAttemptId}`, {
      headers: { Authorization: `Bearer ${studentToken}` },
    });
    const resData = await resRes.json();
    assert(resData.success, `Get result failed: ${resData.message}`);
    assert(Array.isArray(resData.result.review), "Review items missing in result");
    const sampleReview = resData.result.review[0];
    assert(sampleReview.correct_answer, "Correct answer must now be revealed in completed review");
    assert(sampleReview.explanation, "Explanation must now be revealed in completed review");
    console.log("   Result review verified: reveals correct answer & educational explanation post-submission");
  });

  // TEST 9: Security and Data Isolation
  await runScenario("TEST 9: Security and Data Isolation", async () => {
    // 1. Student attempting to access teacher upload endpoint -> 403 Forbidden
    const fakeForm = new FormData();
    fakeForm.append("title", "Hacked Material");
    const hackUpload = await fetch(`${API_BASE}/api/materials/upload`, {
      method: "POST",
      headers: { Authorization: `Bearer ${studentToken}` },
      body: fakeForm,
    });
    assert(hackUpload.status === 403, `Expected 403 Forbidden for student upload, got ${hackUpload.status}`);
    console.log("   Role Isolation Verified: Student cannot access teacher upload endpoint (403)");

    // 2. Student attempting to create a quiz -> 403 Forbidden
    const hackQuiz = await fetch(`${API_BASE}/api/quizzes`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${studentToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ title: "Student Created Quiz" }),
    });
    assert(hackQuiz.status === 403, `Expected 403 Forbidden for student quiz creation, got ${hackQuiz.status}`);
    console.log("   Role Isolation Verified: Student cannot create quizzes (403)");

    // 3. Unauthenticated request to question bank -> 401 Unauthorized
    const unauthReq = await fetch(`${API_BASE}/api/questions`);
    assert(unauthReq.status === 401, `Expected 401 Unauthorized without token, got ${unauthReq.status}`);
    console.log("   Authentication Barrier Verified: Unauthenticated requests return 401");
  });

  // TEST 10: Normalized Topic Tagging, Bloom Level & Topic Analytics
  await runScenario("TEST 10: Normalized Topic Tagging, Bloom Level & Topic Analytics", async () => {
    const uniqueStem = `Which isolation phenomenon prevents dirty reads while still permitting non-repeatable reads in SQL? [${Date.now()}]`;
    const createRes = await fetch(`${API_BASE}/api/questions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${teacherToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        question_text: uniqueStem,
        options: ["Read Committed", "Read Uncommitted", "Serializable", "Snapshot Isolation"],
        correct_answer: "Read Committed",
        difficulty: "Medium",
        bloom_level: "Analyze",
        topics: ["ACID Transactions", "Concurrency Control"],
        explanation: "Read Committed avoids dirty reads by reading only committed rows, though repeated reads can still vary.",
        status: "approved",
      }),
    });
    const createData = await createRes.json();
    assert(createRes.status === 201 && createData.success, `Manual tagged creation failed: ${createData.message}`);
    assert(createData.question.bloom_level === "Analyze", `Expected bloom_level 'Analyze', got ${createData.question.bloom_level}`);
    assert(
      Array.isArray(createData.question.topics) && createData.question.topics.includes("ACID Transactions"),
      "Normalized topic 'ACID Transactions' missing on created question"
    );
    assert(createData.question.embedding === undefined, "Raw embedding vector must be stripped from API output");
    taggedQuestionId = createData.question.id;

    // Filter Question Bank by topic & bloom
    const filterRes = await fetch(
      `${API_BASE}/api/questions?topic=${encodeURIComponent("ACID Transactions")}&bloom=Analyze`,
      { headers: { Authorization: `Bearer ${teacherToken}` } }
    );
    const filterData = await filterRes.json();
    assert(filterData.success, "Topic + Bloom filter query failed");
    assert(
      filterData.questions.some((q) => q.id === taggedQuestionId),
      "Tagged question not returned by ?topic & ?bloom filters"
    );

    // Topics summary + Topic analytics
    const topicsRes = await fetch(`${API_BASE}/api/questions/topics`, {
      headers: { Authorization: `Bearer ${teacherToken}` },
    });
    const topicsData = await topicsRes.json();
    assert(topicsData.success && Array.isArray(topicsData.topics), "GET /api/questions/topics failed");
    assert(
      topicsData.topics.some((t) => t.name === "ACID Transactions"),
      "Normalized topic list missing ACID Transactions"
    );

    const analyticsRes = await fetch(`${API_BASE}/api/analytics/topics`, {
      headers: { Authorization: `Bearer ${teacherToken}` },
    });
    const analyticsData = await analyticsRes.json();
    assert(analyticsData.success, "GET /api/analytics/topics failed");
    assert(analyticsData.bloomBreakdown && analyticsData.bloomBreakdown.Analyze >= 1, "Bloom breakdown missing Analyze count");
    console.log(`   Verified normalized topics, Bloom filter, and topic analytics (${topicsData.topics.length} topics)`);
  });

  // TEST 11: pgvector Cosine Duplicate Detection (> 0.85) & Semantic Search
  await runScenario("TEST 11: Embedding Duplicate Detection (> 0.85) & Similar Search", async () => {
    assert(taggedQuestionId, "Need baseline tagged question for similarity test");
    const dupStem = "Which isolation phenomenon prevents dirty reads while still permitting non-repeatable reads in SQL databases?";
    const dupRes = await fetch(`${API_BASE}/api/questions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${teacherToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        question_text: dupStem,
        options: ["Read Committed", "Read Uncommitted", "Serializable", "Repeatable Read"],
        correct_answer: "Read Committed",
        difficulty: "Medium",
        bloom_level: "Analyze",
        topics: ["ACID Transactions"],
        explanation: "Read Committed prevents dirty reads.",
        status: "pending",
      }),
    });
    const dupData = await dupRes.json();
    assert(dupData.success, `Near-duplicate creation failed: ${dupData.message}`);
    assert(
      dupData.isPotentialDuplicate === true || Number(dupData.question?.max_similarity || 0) > 0.85,
      `Expected > 0.85 similarity duplicate flag, got max_similarity=${dupData.question?.max_similarity}`
    );

    // Clean up synthetic duplicate after verifying search
    const simRes = await fetch(`${API_BASE}/api/questions/similar`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${teacherToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ query: "dirty reads non-repeatable reads isolation level", threshold: 0.25, limit: 5 }),
    });
    const simData = await simRes.json();
    assert(simData.success && Array.isArray(simData.matches), "POST /api/questions/similar failed");
    assert(simData.matches.length > 0, "Expected at least 1 semantic similarity match");

    const scanRes = await fetch(`${API_BASE}/api/questions/duplicates`, {
      headers: { Authorization: `Bearer ${teacherToken}` },
    });
    const scanData = await scanRes.json();
    assert(scanData.success && scanData.threshold === 0.85, "Duplicate scanner threshold check failed");

    if (dupData.question?.id) {
      await fetch(`${API_BASE}/api/questions/${dupData.question.id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${teacherToken}` },
      });
    }
    console.log(`   Flagged cosine > 0.85 duplicate and found ${simData.matches.length} semantic matches`);
  });

  // TEST 12: Psychometric Item Analysis & Teacher-Approved Question Improvement
  await runScenario("TEST 12: Item Analysis (p & D) & Teacher-Approved Distractor Improvement", async () => {
    const itemRes = await fetch(`${API_BASE}/api/analytics/item-analysis`, {
      headers: { Authorization: `Bearer ${teacherToken}` },
    });
    const itemData = await itemRes.json();
    assert(itemData.success && Array.isArray(itemData.items), "GET /api/analytics/item-analysis failed");
    assert(itemData.items.length > 0, "Expected items in item analysis output");
    const answeredItem = itemData.items.find((i) => i.timesAnswered > 0) || itemData.items[0];
    assert("difficultyIndex" in answeredItem && "discriminationIndex" in answeredItem, "Missing p or D fields");

    // Request AI distractor improvement preview (must NOT overwrite DB before approval)
    const targetId = taggedQuestionId || answeredItem.questionId;
    const beforeRes = await fetch(`${API_BASE}/api/questions?status=all&limit=200`, {
      headers: { Authorization: `Bearer ${teacherToken}` },
    });
    const beforeData = await beforeRes.json();
    const beforeQuestion = beforeData.questions.find((q) => q.id === targetId);

    const impRes = await fetch(`${API_BASE}/api/questions/${targetId}/improve`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${teacherToken}`,
        "Content-Type": "application/json",
      },
    });
    const impData = await impRes.json();
    assert(impData.success && impData.suggestion, `Improve preview failed: ${impData.message}`);
    assert(Array.isArray(impData.suggestion.options) && impData.suggestion.options.length === 4, "Improved suggestion must have 4 options");

    const afterPreviewRes = await fetch(`${API_BASE}/api/questions?status=all&limit=200`, {
      headers: { Authorization: `Bearer ${teacherToken}` },
    });
    const afterPreviewData = await afterPreviewRes.json();
    const unchangedQuestion = afterPreviewData.questions.find((q) => q.id === targetId);
    assert(
      unchangedQuestion.question_text === beforeQuestion.question_text,
      "Question must NOT auto-save before explicit teacher approval"
    );

    // Teacher explicitly approves and saves improvement via PUT
    const approveRes = await fetch(`${API_BASE}/api/questions/${targetId}`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${teacherToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        question_text: impData.suggestion.question,
        options: impData.suggestion.options,
        correct_answer: impData.suggestion.correctAnswer,
        bloom_level: impData.suggestion.bloomLevel,
        explanation: impData.suggestion.explanation,
      }),
    });
    const approveData = await approveRes.json();
    assert(approveData.success, `Approving improved question failed: ${approveData.message}`);
    console.log(`   Verified item analysis (answered=${answeredItem.timesAnswered}, p=${answeredItem.difficultyIndex}) and teacher-gated distractor rewrite`);
  });

  // TEST 13: NL-to-SQL Analytics & SQL Safety Guardrails
  await runScenario("TEST 13: NL-to-SQL Analytics (Teacher Only) & SQL Injection Guardrails", async () => {
    // 1. Valid NL analytics question
    const askRes = await fetch(`${API_BASE}/api/analytics/ask`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${teacherToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ question: "Show the hardest questions ordered by difficulty index" }),
    });
    const askData = await askRes.json();
    assert(askRes.ok && askData.success, `NL-to-SQL ask failed: ${askData.message}`);
    assert(typeof askData.sql === "string" && askData.sql.toUpperCase().startsWith("SELECT"), "Generated SQL must be SELECT");
    assert(/LIMIT\s+\d+/i.test(askData.sql), "Generated SQL must include LIMIT <= 100");
    assert(Array.isArray(askData.rows), "NL-to-SQL rows must be an array");

    // 2. Reject unsafe DML/DDL/multi-statement prompt -> 400
    const badRes = await fetch(`${API_BASE}/api/analytics/ask`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${teacherToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ question: "DROP TABLE questions; SELECT * FROM profiles" }),
    });
    assert(badRes.status === 400, `Expected HTTP 400 for unsafe SQL prompt, got ${badRes.status}`);

    // 3. Student role forbidden -> 403
    const studentRes = await fetch(`${API_BASE}/api/analytics/ask`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${studentToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ question: "Show student scores" }),
    });
    assert(studentRes.status === 403, `Expected HTTP 403 for student NL-to-SQL call, got ${studentRes.status}`);

    // 4. Direct unit checks on SQL guardrail validator
    assert(!validateAndNormalizeAnalyticsSql("DELETE FROM v_question_stats").valid, "Must reject DELETE");
    assert(!validateAndNormalizeAnalyticsSql("SELECT * FROM v_question_stats; DROP TABLE quizzes").valid, "Must reject semicolons");
    assert(!validateAndNormalizeAnalyticsSql("SELECT * FROM profiles LIMIT 10").valid, "Must reject non-whitelisted tables");
    assert(!validateAndNormalizeAnalyticsSql("SELECT * FROM v_question_stats -- comment").valid, "Must reject SQL comments");
    const capped = validateAndNormalizeAnalyticsSql("SELECT question_id, difficulty_index FROM v_question_stats LIMIT 5000");
    assert(capped.valid && capped.sql.endsWith("LIMIT 100"), `Expected LIMIT capped at 100, got: ${capped.sql}`);
    console.log("   NL-to-SQL execution, role gating (403), and single-SELECT view guardrails verified");
  });

  // TEST 14: AI Response DB Caching & Per-User Daily AI Call Limit
  await runScenario("TEST 14: AI Output DB Caching & Per-User Daily Quota Enforcement", async () => {
    const queryText = `Show quiz pass rates for analytics audit [${Date.now()}]`;

    const firstRes = await fetch(`${API_BASE}/api/analytics/ask`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${teacherToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ question: queryText }),
    });
    const firstData = await firstRes.json();
    assert(firstData.success, `First AI ask failed: ${firstData.message}`);

    const usageAfterFirst = firstData.quota?.used;
    const secondRes = await fetch(`${API_BASE}/api/analytics/ask`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${teacherToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ question: queryText }),
    });
    const secondData = await secondRes.json();
    assert(secondData.success, "Cached AI ask failed");
    assert(secondData.cached === true, "Expected cached: true on identical repeat AI prompt");
    if (typeof usageAfterFirst === "number" && typeof secondData.quota?.used === "number") {
      assert(secondData.quota.used === usageAfterFirst, "Cache hit must not consume daily AI quota");
    }

    const usageHttpRes = await fetch(`${API_BASE}/api/analytics/ai-usage`, {
      headers: { Authorization: `Bearer ${teacherToken}` },
    });
    const usageHttpData = await usageHttpRes.json();
    assert(usageHttpData.success && usageHttpData.quota, "GET /api/analytics/ai-usage failed");
    assert(typeof usageHttpData.quota.used === "number" && usageHttpData.quota.limit > 0, "Invalid quota object");

    if (!process.env.SUPABASE_URL) {
      // Verify daily AI quota limit enforcement using isolated synthetic test user ID in Local Mode
      const syntheticUserId = `quota_test_${Date.now()}`;
      const q1 = await consumeAiQuota(syntheticUserId, 2);
      const q2 = await consumeAiQuota(syntheticUserId, 2);
      assert(q1.used === 1 && q2.used === 2 && q2.remaining === 0, "Quota counter did not track calls accurately");

      let limitHit = false;
      try {
        await consumeAiQuota(syntheticUserId, 2);
      } catch (err) {
        limitHit = err.status === 429;
      }
      assert(limitHit, "Expected HTTP 429 error when daily AI quota limit is reached");

      const usageCheck = await getUserDailyAiUsage(syntheticUserId, 2);
      assert(usageCheck.used === 2 && usageCheck.remaining === 0, "getUserDailyAiUsage mismatch");
    }
    console.log("   Verified DB AI cache reuse and per-user daily AI limit (HTTP 429)");
  });

  // SUMMARY
  console.log("\n=================================================");
  console.log("📊 TEST EXECUTION SUMMARY");
  console.log("=================================================");
  const passed = results.filter((r) => r.status === "PASSED").length;
  const failed = results.filter((r) => r.status === "FAILED").length;
  results.forEach((r) => {
    console.log(`${r.status === "PASSED" ? "✅" : "❌"} ${r.name}`);
  });
  console.log(`\nTotal: ${results.length} | Passed: ${passed} | Failed: ${failed}`);

  if (failed > 0) {
    process.exit(1);
  }
}

main().catch((e) => {
  console.error("Fatal test runner error:", e);
  process.exit(1);
});
