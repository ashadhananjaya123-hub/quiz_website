# AI-Based Quiz Generation and Management System

An academic full-stack Software Engineering & DBMS project built with **Node.js + Express**, **Vanilla JavaScript**, **Supabase PostgreSQL (`pgvector`, SQL Views, RLS)** with a zero-setup local JSON store fallback, and **Google Gemini (`@google/genai`)**.

---

## Key Features

1. **Role-Based Portals & Exam Security**:
   - **Teacher Portal**: Subject folders, batch PDF upload & lecture-notes MCQ generation, Question Bank curation, 5-step Quiz Creation Wizard (Manual, Random, Hybrid), printable exam sheets, gradebook CSV export, and psychometric analytics.
   - **Student Portal**: Join published quizzes with access codes, distraction-free timed exam runner with Fisher-Yates question & option shuffling, attempt locking, server-side grading, and post-submission answer explanations.

2. **NL-to-SQL Analytics ("Ask Your Data", Teacher Only)**:
   - Converts natural-language teacher analytics questions (`POST /api/analytics/ask`) via `gemini-3.5-flash-lite` into a single read-only `SELECT` query targeting strictly whitelisted views:
     - `v_question_stats`
     - `v_quiz_results`
     - `v_student_scores`
   - Rejects non-`SELECT` queries, semicolons, SQL comments, DML/DDL statements, and non-whitelisted relations; enforces `LIMIT 100`; and executes inside PostgreSQL via the NOLOGIN read-only role `analytics_readonly` (`exec_readonly_analytics_sql`).

3. **Semantic Duplicate Detection & Similarity Search (`pgvector`)**:
   - Stores 768-dimensional embeddings (`questions.embedding vector(768)` indexed with cosine `hnsw`) via `gemini-embedding-2` in batched calls.
   - Flags newly generated or manually created questions exceeding **`0.85` cosine similarity** for teacher review.
   - Includes a **"Find Similar"** semantic search modal (`POST /api/questions/similar` / `match_similar_questions`).

4. **Psychometric Item Analysis & Distractor Improvement**:
   - SQL view `v_item_analysis` computes per-question **Difficulty Index ($p$)** (proportion correct) and **Kelley Upper/Lower 27% Discrimination Index ($D$)** directly from `student_answers` and `quiz_attempts`.
   - Teachers can click **"Improve question"** (`POST /api/questions/:id/improve`) to have Gemini critique weak distractors and propose a rewrite, which requires explicit **teacher approval** (`PUT /api/questions/:id`) before saving.

5. **Normalized Topic Tagging & Bloom's Taxonomy**:
   - Normalized many-to-many schema (`topics` + `question_topics` with unique constraints & indexes) plus `questions.bloom_level` (`Remember`, `Understand`, `Apply`, `Analyze`, `Evaluate`, `Create`).
   - Gemini automatically tags topics and Bloom levels at generation time; teachers can filter the Question Bank by topic and Bloom level and view topic accuracy & Bloom coverage in Analytics.

6. **AI Cost Guardrails (DB Caching, Batching & Daily Quotas)**:
   - All Gemini text and embedding outputs are cached by SHA-256 prompt/input hash in `ai_cache`.
   - Uses `gemini-3.5-flash-lite` and batched embedding/classification calls.
   - Enforces a configurable per-user daily AI call ceiling (`AI_DAILY_LIMIT`) tracked in `ai_daily_usage` via atomic `consume_ai_quota` increments (cached hits do not consume quota).

---

## Database Setup & Migrations

1. Base schema: execute `backend/supabase-schema.sql` in your Supabase SQL Editor.
2. AI & DBMS migration: execute `backend/migrations/001_ai_features.sql` to provision `pgvector`, `topics`, `question_topics`, `ai_cache`, `ai_daily_usage`, `v_item_analysis`, `v_question_stats`, `v_quiz_results`, `v_student_scores`, `analytics_readonly`, `exec_readonly_analytics_sql`, `match_similar_questions`, and `consume_ai_quota`.
3. Running without Supabase credentials automatically uses the built-in local JSON store (`backend/data/local-db.json`) so all features and tests still run out of the box.

---

## Getting Started

### 1. Configure Environment Variables
Copy `.env.example` to `.env` (never commit `.env` or secrets):
```bash
cp .env.example .env
```
Set your variables in `.env`:
- `PORT=3000`
- `GEMINI_API_KEY=<your-gemini-api-key>`
- `GEMINI_MODEL=gemini-3.5-flash-lite`
- `AI_DAILY_LIMIT=100`
- Optional hosted DB: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`

### 2. Install Dependencies & Start the Server
```bash
npm install
npm run dev
```
Open your browser at `http://localhost:3000`.

### 3. Demo Access
- **Local Mode**: Use the one-click **"Enter as Teacher"** or **"Enter as Student"** buttons on the login page (`teacher@college.edu` / `student@college.edu`).
- **Supabase Mode**: Seed users via Supabase Auth and optionally set `DEMO_ACCOUNT_PASSWORD` in your local `.env` for quick-access testing.

---

## Running the Automated E2E Test Suite

With the server running on port `3000`:
```bash
node backend/test-suite.js
```
You can override the target server URL via `TEST_API_BASE=http://127.0.0.1:3000`. The suite covers authentication, PDF MCQ generation, Question Bank curation, Quiz Wizard strategies, student randomization/grading, role isolation, normalized topic tagging & Bloom filtering, vector duplicate detection (`> 0.85`), item analysis & teacher-approved distractor improvement, NL-to-SQL safety guardrails, AI DB caching, and per-user daily quota limits.
