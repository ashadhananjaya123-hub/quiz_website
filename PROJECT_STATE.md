# AI-Based Quiz Generation & Management System - Project State

**Database**: Supabase Cloud PostgreSQL (`pgvector` + SQL Views + RLS) with JSON local fallback  
**AI Engine**: Google Gemini API via `@google/genai` (`gemini-3.5-flash-lite` + `gemini-embedding-2` 768-d)  
**Server**: Node.js & Express running on `http://localhost:3000` (configurable via `PORT`)  
**Frontend**: Vanilla JS, CSS3 Design System (Light & Dark themes), HTML5  

---

## Configuration & Environment

All secrets and credentials are kept exclusively in environment variables (`.env`, git-ignored) and never committed to source control:

- `PORT=3000`
- `GEMINI_API_KEY` — Google Gemini API key
- `GEMINI_MODEL=gemini-3.5-flash-lite`
- `AI_DAILY_LIMIT=100` — Per-user daily AI request ceiling enforced by `ai_daily_usage`
- `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` — configured in `.env` when using hosted Supabase PostgreSQL
- **Demo Accounts** (development/testing):
  - **Teacher**: `teacher@college.edu` (use Quick Access in Local Mode or configure `DEMO_ACCOUNT_PASSWORD` in `.env` for Supabase Auth)
  - **Student**: `student@college.edu` (use Quick Access in Local Mode or configure `DEMO_ACCOUNT_PASSWORD` in `.env` for Supabase Auth)

---

## Core & DBMS + AI Architectures

### 1. PDF Upload, Subject Folders & Immediate Question Review (`#upload-section`)
- **Multi-File PDF Upload & Topic Notes Generation**: Organize materials into subject folders (`study_materials`), batch-generate MCQs with `gemini-3.5-flash-lite`, difficulty preference, and custom instructions.
- **Auto-Tagging & Vector Duplicate Screening**: Every generated or created question receives a `bloom_level`, normalized `topics` (`topics` + `question_topics` many-to-many join), and a 768-dimensional embedding checked against existing items (>0.85 cosine similarity flagged for teacher review).
- **Immediate Review Interface (`#generated-review-card`)**: Approve, reject, edit, regenerate, improve distractors, inspect similar questions, or send selected questions straight to the Quiz Builder.

### 2. Question Bank Management (`#questions-section`)
- **Combined Filters**: Search text/options/explanations/topics and filter concurrently by Status, Difficulty, Subject Folder, Material File, Normalized Topic, and Bloom's Taxonomy Level.
- **Semantic Vector Search & Duplicate Scanner**:
  - `Find Similar` modal queries 768-d embeddings (`POST /api/questions/similar` / `match_similar_questions` pgvector RPC).
  - `Scan Duplicates` detects question pairs with cosine similarity `> 0.85`.
- **Safe Archival**: Deleting questions linked to completed student attempts preserves historical scorecards.

### 3. Multi-Step Quiz Creation Wizard (`#create-quiz-section`)
- **3 Selection Modes**: Manual Selection (folder/file tree browser), Random from Pool, and Hybrid Selection.
- **Difficulty Quotas & Zero Silent Substitution**: Strictly enforces requested Easy/Medium/Hard counts against the approved pool (`400 Bad Request` on shortage).
- **Randomization & Attempt Locking**: Fisher-Yates shuffle per attempt, server-side answer key isolation, and server-side grading.

### 4. Read-Only NL-to-SQL Analytics, Item Analysis & AI Guardrails (`#analytics-section`)
- **NL-to-SQL ("Ask Your Data")**: `POST /api/analytics/ask` translates plain-English teacher questions into a single read-only `SELECT` query targeting only `v_question_stats`, `v_quiz_results`, and `v_student_scores`, enforces `LIMIT 100`, rejects DML/DDL/semicolons/comments, and executes via the `analytics_readonly` PostgreSQL role (`exec_readonly_analytics_sql`) or local view engine.
- **Item Analysis (`v_item_analysis`)**: Computes per-question Difficulty Index ($p$) and Kelley upper/lower 27% Discrimination Index ($D$) from `student_answers` + `quiz_attempts`. Teachers can click **Improve question** (`POST /api/questions/:id/improve`) to review and approve Gemini-rewritten distractors before saving.
- **Topic-Wise Analytics & Bloom Breakdown**: Summarizes question counts, attempt counts, average difficulty index, and accuracy per normalized topic and Bloom level.
- **Caching & Quota Control**: `ai_cache` persists hashed Gemini responses in DB so repeated prompts return cached results without incrementing `ai_daily_usage`.

---

## Database Migration

Apply `backend/migrations/001_ai_features.sql` in the Supabase SQL Editor after `backend/supabase-schema.sql` to enable:
- `pgvector` extension, `questions.embedding vector(768)` + HNSW cosine index, and `bloom_level` constraint
- Normalized `topics` and `question_topics` tables with indexes and RLS policies
- `ai_cache`, `ai_daily_usage`, and atomic `consume_ai_quota` RPC
- Views `v_item_analysis`, `v_question_stats`, `v_quiz_results`, `v_student_scores`
- `analytics_readonly` role, `exec_readonly_analytics_sql`, and `match_similar_questions` RPCs

---

## Key Codebase Files Reference

| Component | Path | Description |
| :--- | :--- | :--- |
| **Schema Migration** | `backend/migrations/001_ai_features.sql` | pgvector, normalized topics, AI cache/quota tables, item analysis & analytics SQL views, read-only RPCs. |
| **AI Cache & Quota** | `backend/src/services/aiGuardService.js` | SHA-256 DB response cache (`ai_cache`) and per-user daily call limit enforcement (`ai_daily_usage`). |
| **SQL Guardrails** | `backend/src/services/sqlAnalyticsService.js` | Single-SELECT parser/validator (`LIMIT 100`, view whitelist) and local view evaluator. |
| **Embeddings & Topics** | `backend/src/services/topicAndEmbeddingService.js` | Batched 768-d embeddings, cosine `> 0.85` duplicate detection, semantic search, and normalized topic linking. |
| **Gemini Service** | `backend/src/services/geminiService.js` | `gemini-3.5-flash-lite` MCQ generation, NL-to-SQL, distractor rewriting, and `gemini-embedding-2` batch embeddings. |
| **Teacher UI & Logic** | `frontend/teacher-dashboard.html`, `frontend/js/teacher.js` | Ask Your Data, Item Analysis + Improve modal, Similar Search modal, Topic/Bloom filters & analytics. |
| **Test Suite** | `backend/test-suite.js` | Automated E2E verification suite covering auth, quiz workflows, NL-to-SQL, pgvector, item analysis, topics, caching & quotas. |
