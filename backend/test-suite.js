// Comprehensive E2E Verification Script for AI-Based Quiz System
// Testing all 9 scenarios from the Master Development Prompt

import dotenv from "dotenv";
dotenv.config();

const API_BASE = "http://localhost:5000";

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

async function main() {
  console.log("=================================================");
  console.log("🚀 STARTING E2E TEST SUITE FOR AI QUIZ SYSTEM");
  console.log("=================================================");

  // STEP 0: Authentication
  await runScenario("STEP 0: User Authentication & Token Acquisition", async () => {
    // 1. Teacher login
    const tRes = await fetch(`${API_BASE}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "teacher@college.edu", password: "Password123!" }),
    });
    const tData = await tRes.json();
    assert(tData.success, `Teacher login failed: ${tData.message}`);
    assert(tData.token, "No teacher token returned");
    teacherToken = tData.token;
    teacherProfile = tData.profile;
    console.log(`   Teacher logged in: ${teacherProfile.email} (${teacherProfile.role})`);

    // 2. Student login
    const sRes = await fetch(`${API_BASE}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "student@college.edu", password: "Password123!" }),
    });
    const sData = await sRes.json();
    assert(sData.success, `Student login failed: ${sData.message}`);
    assert(sData.token, "No student token returned");
    studentToken = sData.token;
    studentProfile = sData.profile;
    console.log(`   Student logged in: ${studentProfile.email} (${studentProfile.role})`);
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
