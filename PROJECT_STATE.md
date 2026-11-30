# AI-Based Quiz Generation & Management System - Master Project State

**Status**: 🚀 **Fully Implemented, Rebuilt, Tested & Production Ready**  
**Last Updated**: 2026-12-01  
**Database**: Supabase Cloud PostgreSQL (`czwwmqeedfztnxzoqzgq.supabase.co`)  
**AI Engine**: Google Gemini API via `@google/genai` (`gemini-3.5-flash-lite`)  
**Server**: Node.js & Express running on `http://localhost:5000`  
**Frontend**: Modern Vanilla JS, CSS3 Design System, HTML5  
**Verification**: 10 out of 10 automated end-to-end integration test scenarios **PASSED (100%)**

---

## 🔑 Cloud Credentials & Configuration

- **Supabase Project ID**: `czwwmqeedfztnxzoqzgq`
- **Supabase URL**: `https://czwwmqeedfztnxzoqzgq.supabase.co`
- **Publishable Key**: Stored securely in `backend/.env`
- **Secret Key**: Stored securely in `backend/.env`
- **Gemini Model**: `gemini-3.5-flash-lite` (verified and active)
- **Active User Accounts**:
  - **Teacher**: `teacher@college.edu` | Password: `Password123!`
  - **Student**: `student@college.edu` | Password: `Password123!`

---

## 🏗️ Rebuilt Core Architectures & Workflows

### 1. PDF Upload & Immediate Question Review (`#upload-section`)
- **Upload Form**:
  - PDF document upload with client & server validation (up to 25 MB).
  - Material Title input.
  - Number of MCQs selector (5, 10, 15, 20).
  - **Difficulty Preference**: `Balanced (Mixed)`, `Easy Emphasis`, `Medium Emphasis`, `Hard Emphasis`.
  - **Custom AI Instructions**: Teacher can specify focal topics, syntax constraints, or distractor preferences.
  - Real-time processing spinner while Gemini reads the PDF and generates structured JSON questions.
- **Immediate Review Interface (`#generated-review-card`)**:
  - Automatically renders generated questions immediately after generation without leaving the page.
  - Question cards display question number, full prompt, all 4 options with letter tags [A]-[D], highlighted correct answer, difficulty tier badge, educational explanation, source material, and approval status badge (`pending`).
  - **Individual Actions**: Approve, Reject, Return to Pending, Edit (prefilled modal), Delete, Regenerate single question.
  - **Bulk Actions**: Select All checkbox, Approve Selected, Reject Selected, Delete Selected, and Approve All Generated Questions.
  - Real-time review stats bar: Generated, Approved, Pending, Rejected.
  - Saved to `sessionStorage` so state is retained when navigating tabs.

### 2. Question Bank Management (`#questions-section`)
- **Resolved URL Constructor**: Updated URL initialization in [teacher.js](file:///c:/sepm_project/quiz_web/quiz_website-main/frontend/js/teacher.js#L756) and [config.js](file:///c:/sepm_project/quiz_web/quiz_website-main/frontend/js/config.js#L2) to provide the fallback base `window.location.origin`, completely resolving the `"Failed to construct 'URL': Invalid URL"` browser issue.
- **Multi-Field Search**: Searches question text, all 4 answer options, and educational explanations concurrently.
- **Combined Filters**:
  - Filter by Status: `all`, `approved`, `pending`, `rejected`.
  - Filter by Difficulty: `all`, `Easy`, `Medium`, `Hard`.
  - Filter by Material: Dropdown populated dynamically from teacher's uploaded materials.
  - All filters work in union (e.g., search keyword + Hard + Approved + Material).
- **Accurate Statistics (`#qb-stats-bar`)**: Fetches exact live counts from `/api/questions/stats` (Total, Approved, Pending, Rejected, Easy, Medium, Hard).
- **Bulk Actions (`#qb-bulk-toolbar`)**: Checkbox multi-select, Approve Selected, Reject Selected, Return to Pending, and Safe Delete Selected.
- **Pagination**: Paginated rendering with items-per-page selector (10, 20, 50) and page navigation buttons.
- **Safe Archival**: Deleting questions linked to completed student attempts archives them instead of corrupting historical student scorecards.

### 3. Multi-Step Quiz Creation Wizard (`#create-quiz-section`)
- **Step 1: Basic Information**:
  - Title, Description/Instructions, Duration (Minutes), Desired Total Questions, and Instant Publish toggle.
- **Step 2: Choose Question Source (3 Distinct Modes)**:
  - **Option A (Manual Selection)**: Checkbox list of approved questions with live selection counter (`Selected: X / Total questions`), search input, and difficulty filter.
  - **Option B (Random from Pool)**: Material scope selection (All approved materials or specific PDFs) with live question pool badges (Easy available, Med available, Hard available, Total pool).
  - **Option C (Hybrid Selection)**: Hand-pick mandatory questions and fill remaining quotas randomly from eligible pool without duplicates.
- **Step 3: Difficulty Distribution & Zero Silent Substitution**:
  - Interactive inputs for Easy, Medium, Hard questions.
  - Live comparison of requested vs available pool questions.
  - **Strict Validation**: Rejects any configuration where difficulty requested exceeds available pool (`400 Bad Request` with exact shortage breakdown).
  - Sum indicator checks that Easy + Med + Hard equals total questions.
- **Step 4: Question Review & Re-randomize**:
  - Calls `POST /api/quizzes/preview` to resolve the exact question sample.
  - Displays preview cards with correct answer indicator for teacher inspection.
  - **`🎲 Re-randomize Selection`**: Allows teacher to re-roll random question draw on demand.
- **Step 5: Final Confirmation & Save**:
  - Configuration summary card with difficulty breakdown, strategy badge, duration, and publish status.
  - Academic integrity guarantee notice.
  - Saves quiz and links eligible questions to `quiz_questions` table.

### 4. Randomization Engine & Student Attempt Security
- **Strict Pool Isolation**: Student attempts draw questions **strictly** from the quiz's linked records in `quiz_questions`, never from unapproved or unrelated questions.
- **Fisher-Yates Shuffle**: Randomizes question sequence and option order per attempt.
- **Attempt Locking**: Assigned question IDs and orders are saved to `quiz_attempts.assigned_question_ids`. Resuming an in-progress quiz delivers the exact same assigned questions and sequence.
- **Sanitized Delivery**: During the quiz attempt (`POST /api/quizzes/start`), answer keys (`correct_answer`) and `explanation` are completely stripped from student JSON payloads.
- **Server-Side Grading**: Evaluation is performed strictly on the backend (`POST /api/quizzes/submit`). Completed attempts cannot be resubmitted.
- **Comprehensive Review**: Once submitted, results reveal detailed question-by-question breakdown, student's selected answer, correct answer, and educational explanation.

---

## 🧪 Automated E2E Test Suite Results

Test script executed via `node backend/test-suite.js` against the live server:

| Scenario | Description | Result |
| :--- | :--- | :---: |
| **STEP 0** | User Authentication & Token Acquisition (Teacher & Student) | ✅ **PASSED** |
| **TEST 1** | Upload real PDF with difficulty preference & custom AI prompt | ✅ **PASSED** |
| **TEST 2** | Review Generated Questions (Edit, Approve, Reject, Return, Delete, Bulk) | ✅ **PASSED** |
| **TEST 3** | Question Bank Multi-Field Search & Combined Filters | ✅ **PASSED** |
| **TEST 4** | Quiz Creation — Option A: Manual Selection | ✅ **PASSED** |
| **TEST 5** | Quiz Creation — Option B: Random from Pool & Preview | ✅ **PASSED** |
| **TEST 6** | Quiz Creation — Option C: Hybrid Selection | ✅ **PASSED** |
| **TEST 7** | Difficulty Quota Enforcement — Zero Silent Substitution | ✅ **PASSED** |
| **TEST 8** | Student Quiz Taking, Dynamic Randomization & Evaluation | ✅ **PASSED** |
| **TEST 9** | Security and Role Data Isolation (403/401 enforcement) | ✅ **PASSED** |

**Summary**: 10 tests executed, **10 PASSED (100% Success Rate)**.

---

## 🏃 How to Start and Run the Project

### 1. Launch the Server
In PowerShell:
```powershell
$env:PATH = "C:\Users\chait\AppData\Roaming\fnm\node-versions\v26.13.1\installation;" + $env:PATH
cd "c:\sepm_project\quiz_web\quiz_website-main\backend"
node src/server.js
```
The server will start on port 5000:
```
======================================================
🚀 Quiz Web Server running on: http://localhost:5000
📡 Gemini Model: gemini-3.5-flash-lite
🗄️  Supabase Database: Connected
======================================================
```

### 2. Access the Application
Open any web browser and go to:
👉 **`http://localhost:5000`**

- To test the **Teacher Dashboard**: Sign in with `teacher@college.edu` / `Password123!` or click "Enter as Teacher".
- To test the **Student Dashboard**: Sign in with `student@college.edu` / `Password123!` or click "Enter as Student".

### 3. Re-run Automated Test Suite
At any time, run:
```powershell
$env:PATH = "C:\Users\chait\AppData\Roaming\fnm\node-versions\v26.13.1\installation;" + $env:PATH
cd "c:\sepm_project\quiz_web\quiz_website-main\backend"
node test-suite.js
```
All 10 scenarios will run and report their live status.

---

## 📂 Key Codebase Files Reference

| Component | Path | Description |
| :--- | :--- | :--- |
| **Teacher UI** | `frontend/teacher-dashboard.html` | Dashboard HTML with upload review card, Question Bank toolbars, 5-step wizard stepper and panels. |
| **Teacher Logic** | `frontend/js/teacher.js` | Complete event handling, review cards, pagination, search, filters, and 5-step wizard logic. |
| **Quiz Engine** | `frontend/js/quiz.js` | Student quiz runner with anti-cheat timer, question palette, and backend submission. |
| **Components CSS** | `frontend/css/components.css` | Stepper styles, option cards, review card badges, and bulk toolbars. |
| **Quiz Controller** | `backend/src/controllers/quizController.js` | 3-mode creation, preview, pool resolution, attempt start, and evaluation. |
| **Question Controller** | `backend/src/controllers/questionController.js` | Multi-field search, status updates, bulk status/delete, and stats calculation. |
| **Gemini Service** | `backend/src/services/geminiService.js` | Google Generative Language integration with difficulty preference and custom instructions. |
| **Quiz Service** | `backend/src/services/quizService.js` | Fisher-Yates shuffle, quota validation, and random distribution algorithms. |
| **Test Suite** | `backend/test-suite.js` | Automated E2E verification script for all 9 project scenarios. |
