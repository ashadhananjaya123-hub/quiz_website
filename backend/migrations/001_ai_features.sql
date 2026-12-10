-- ====================================================================
-- AI-Based Quiz Generation & Management System
-- Migration 001: NL-to-SQL Views, pgvector Embeddings, Item Analysis,
--                Normalized Topic Tagging, AI Caching & Daily Quotas
-- ====================================================================

-- 1. Enable pgvector extension for 768-d semantic embeddings
CREATE EXTENSION IF NOT EXISTS vector;

-- ====================================================================
-- 2. ALTER QUESTIONS TABLE (Embeddings, Bloom Level, Similarity Flags)
-- ====================================================================
ALTER TABLE public.questions
    ADD COLUMN IF NOT EXISTS embedding vector(768),
    ADD COLUMN IF NOT EXISTS bloom_level TEXT
        CHECK (bloom_level IN ('Remember', 'Understand', 'Apply', 'Analyze', 'Evaluate', 'Create')),
    ADD COLUMN IF NOT EXISTS similar_question_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS max_similarity REAL;

CREATE INDEX IF NOT EXISTS idx_questions_bloom
    ON public.questions(bloom_level);

CREATE INDEX IF NOT EXISTS idx_questions_teacher_status
    ON public.questions(teacher_id, status);

CREATE INDEX IF NOT EXISTS idx_questions_embedding_hnsw
    ON public.questions USING hnsw (embedding vector_cosine_ops);

CREATE INDEX IF NOT EXISTS idx_student_answers_question
    ON public.student_answers(question_id);

-- ====================================================================
-- 3. NORMALIZED TOPIC TAGGING TABLES (Many-to-Many)
-- ====================================================================
CREATE TABLE IF NOT EXISTS public.topics (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    teacher_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    name TEXT NOT NULL CHECK (char_length(trim(name)) > 0 AND char_length(name) <= 80),
    slug TEXT NOT NULL CHECK (char_length(trim(slug)) > 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT TIMEZONE('utc'::text, NOW()),
    UNIQUE (teacher_id, slug)
);

CREATE TABLE IF NOT EXISTS public.question_topics (
    question_id UUID NOT NULL REFERENCES public.questions(id) ON DELETE CASCADE,
    topic_id UUID NOT NULL REFERENCES public.topics(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT TIMEZONE('utc'::text, NOW()),
    PRIMARY KEY (question_id, topic_id)
);

CREATE INDEX IF NOT EXISTS idx_topics_teacher ON public.topics(teacher_id);
CREATE INDEX IF NOT EXISTS idx_topics_name ON public.topics(teacher_id, name);
CREATE INDEX IF NOT EXISTS idx_question_topics_topic ON public.question_topics(topic_id);
CREATE INDEX IF NOT EXISTS idx_question_topics_question ON public.question_topics(question_id);

ALTER TABLE public.topics ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.question_topics ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Teachers can manage own topics" ON public.topics;
CREATE POLICY "Teachers can manage own topics"
    ON public.topics FOR ALL
    TO authenticated
    USING (auth.uid() = teacher_id)
    WITH CHECK (auth.uid() = teacher_id);

DROP POLICY IF EXISTS "Teachers can manage own question topics" ON public.question_topics;
CREATE POLICY "Teachers can manage own question topics"
    ON public.question_topics FOR ALL
    TO authenticated
    USING (
        EXISTS (
            SELECT 1 FROM public.questions q
            WHERE q.id = question_topics.question_id
              AND q.teacher_id = auth.uid()
        )
    )
    WITH CHECK (
        EXISTS (
            SELECT 1 FROM public.questions q
            WHERE q.id = question_topics.question_id
              AND q.teacher_id = auth.uid()
        )
    );

-- ====================================================================
-- 4. AI OUTPUT CACHE & PER-USER DAILY AI QUOTA TABLES
-- ====================================================================
CREATE TABLE IF NOT EXISTS public.ai_cache (
    cache_key TEXT PRIMARY KEY,
    task_type TEXT NOT NULL,
    model TEXT NOT NULL,
    response_json JSONB NOT NULL,
    hit_count INTEGER NOT NULL DEFAULT 0 CHECK (hit_count >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT TIMEZONE('utc'::text, NOW()),
    last_accessed_at TIMESTAMPTZ NOT NULL DEFAULT TIMEZONE('utc'::text, NOW())
);

CREATE INDEX IF NOT EXISTS idx_ai_cache_task_created
    ON public.ai_cache(task_type, created_at DESC);

CREATE TABLE IF NOT EXISTS public.ai_daily_usage (
    user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    usage_date DATE NOT NULL DEFAULT (TIMEZONE('utc'::text, NOW())::date),
    call_count INTEGER NOT NULL DEFAULT 0 CHECK (call_count >= 0),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT TIMEZONE('utc'::text, NOW()),
    PRIMARY KEY (user_id, usage_date)
);

CREATE INDEX IF NOT EXISTS idx_ai_daily_usage_date
    ON public.ai_daily_usage(usage_date DESC);

ALTER TABLE public.ai_cache ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_daily_usage ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view own daily AI usage" ON public.ai_daily_usage;
CREATE POLICY "Users can view own daily AI usage"
    ON public.ai_daily_usage FOR SELECT
    TO authenticated
    USING (auth.uid() = user_id);

-- Atomic daily AI quota check & increment RPC
CREATE OR REPLACE FUNCTION public.consume_ai_quota(
    p_user_id UUID,
    p_daily_limit INTEGER DEFAULT 100
)
RETURNS TABLE (
    allowed BOOLEAN,
    used INTEGER,
    daily_limit INTEGER,
    remaining INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_today DATE := TIMEZONE('utc'::text, NOW())::date;
    v_current INTEGER := 0;
BEGIN
    INSERT INTO public.ai_daily_usage (user_id, usage_date, call_count, updated_at)
    VALUES (p_user_id, v_today, 0, TIMEZONE('utc'::text, NOW()))
    ON CONFLICT (user_id, usage_date) DO NOTHING;

    UPDATE public.ai_daily_usage
    SET call_count = call_count + 1,
        updated_at = TIMEZONE('utc'::text, NOW())
    WHERE user_id = p_user_id
      AND usage_date = v_today
      AND call_count < p_daily_limit
    RETURNING call_count INTO v_current;

    IF FOUND THEN
        RETURN QUERY SELECT true, v_current, p_daily_limit, GREATEST(0, p_daily_limit - v_current);
    ELSE
        SELECT call_count INTO v_current
        FROM public.ai_daily_usage
        WHERE user_id = p_user_id AND usage_date = v_today;

        RETURN QUERY SELECT false, COALESCE(v_current, p_daily_limit), p_daily_limit, 0;
    END IF;
END;
$$;

-- ====================================================================
-- 5. ITEM ANALYSIS VIEW (Difficulty Index p & Discrimination Index D)
--    Computes p and upper-27% vs lower-27% Kelley discrimination D
--    directly from student_answers joined with completed quiz_attempts.
-- ====================================================================
CREATE OR REPLACE VIEW public.v_item_analysis AS
WITH ranked_attempts AS (
    SELECT
        qa.id AS attempt_id,
        qa.quiz_id,
        (qa.score::numeric / NULLIF(qa.total_questions, 0)) AS pct_score,
        ROW_NUMBER() OVER (
            PARTITION BY qa.quiz_id
            ORDER BY (qa.score::numeric / NULLIF(qa.total_questions, 0)) DESC, qa.completed_at ASC
        ) AS score_rank_desc,
        COUNT(*) OVER (PARTITION BY qa.quiz_id) AS quiz_attempt_count
    FROM public.quiz_attempts qa
    WHERE qa.status = 'completed'
),
scored_answers AS (
    SELECT
        sa.question_id,
        sa.is_correct,
        CASE
            WHEN ra.quiz_attempt_count >= 2
                 AND ra.score_rank_desc <= GREATEST(1, CEIL(ra.quiz_attempt_count * 0.27))
                THEN 'upper'
            WHEN ra.quiz_attempt_count >= 2
                 AND ra.score_rank_desc > ra.quiz_attempt_count - GREATEST(1, CEIL(ra.quiz_attempt_count * 0.27))
                THEN 'lower'
            ELSE 'middle'
        END AS perf_group
    FROM public.student_answers sa
    JOIN ranked_attempts ra ON ra.attempt_id = sa.attempt_id
),
agg_stats AS (
    SELECT
        question_id,
        COUNT(*)::INTEGER AS times_answered,
        SUM(CASE WHEN is_correct THEN 1 ELSE 0 END)::INTEGER AS correct_count,
        ROUND(AVG(CASE WHEN is_correct THEN 1.0 ELSE 0.0 END), 4)::REAL AS difficulty_index,
        AVG(CASE WHEN perf_group = 'upper' THEN (CASE WHEN is_correct THEN 1.0 ELSE 0.0 END) END) AS upper_rate,
        AVG(CASE WHEN perf_group = 'lower' THEN (CASE WHEN is_correct THEN 1.0 ELSE 0.0 END) END) AS lower_rate
    FROM scored_answers
    GROUP BY question_id
)
SELECT
    q.id AS question_id,
    q.teacher_id,
    q.question_text,
    q.difficulty,
    q.bloom_level,
    q.status,
    COALESCE(st.times_answered, 0) AS times_answered,
    COALESCE(st.correct_count, 0) AS correct_count,
    st.difficulty_index,
    CASE
        WHEN st.upper_rate IS NOT NULL AND st.lower_rate IS NOT NULL
            THEN ROUND((st.upper_rate - st.lower_rate)::numeric, 4)::REAL
        ELSE NULL
    END AS discrimination_index
FROM public.questions q
LEFT JOIN agg_stats st ON st.question_id = q.id;

-- ====================================================================
-- 6. WHITELISTED READ-ONLY ANALYTICS VIEWS FOR NL-TO-SQL
-- ====================================================================

-- View 1: v_question_stats
CREATE OR REPLACE VIEW public.v_question_stats AS
SELECT
    ia.question_id,
    ia.teacher_id,
    q.material_id,
    ia.question_text,
    ia.difficulty,
    ia.bloom_level,
    ia.status,
    q.created_at,
    ia.times_answered,
    ia.correct_count,
    ia.difficulty_index,
    ia.discrimination_index,
    COALESCE(STRING_AGG(t.name, ', ' ORDER BY t.name), '') AS topics
FROM public.v_item_analysis ia
JOIN public.questions q ON q.id = ia.question_id
LEFT JOIN public.question_topics qt ON qt.question_id = q.id
LEFT JOIN public.topics t ON t.id = qt.topic_id
GROUP BY
    ia.question_id,
    ia.teacher_id,
    q.material_id,
    ia.question_text,
    ia.difficulty,
    ia.bloom_level,
    ia.status,
    q.created_at,
    ia.times_answered,
    ia.correct_count,
    ia.difficulty_index,
    ia.discrimination_index;

-- View 2: v_quiz_results
CREATE OR REPLACE VIEW public.v_quiz_results AS
SELECT
    qz.id AS quiz_id,
    qz.teacher_id,
    qz.title,
    qz.is_published,
    qz.duration_minutes,
    qz.total_questions,
    qz.selection_strategy,
    qz.created_at,
    COUNT(qa.id)::INTEGER AS attempt_count,
    COUNT(qa.id) FILTER (WHERE qa.status = 'completed')::INTEGER AS completed_count,
    COALESCE(
        ROUND(
            AVG((qa.score::numeric / NULLIF(qa.total_questions, 0)) * 100)
            FILTER (WHERE qa.status = 'completed'),
            2
        ),
        0
    )::REAL AS avg_percentage,
    COALESCE(
        ROUND(
            (
                COUNT(qa.id) FILTER (
                    WHERE qa.status = 'completed'
                      AND (qa.score::numeric / NULLIF(qa.total_questions, 0)) * 100 >= 50
                )::numeric
                / NULLIF(COUNT(qa.id) FILTER (WHERE qa.status = 'completed'), 0)
            ) * 100,
            2
        ),
        0
    )::REAL AS pass_rate
FROM public.quizzes qz
LEFT JOIN public.quiz_attempts qa ON qa.quiz_id = qz.id
GROUP BY
    qz.id,
    qz.teacher_id,
    qz.title,
    qz.is_published,
    qz.duration_minutes,
    qz.total_questions,
    qz.selection_strategy,
    qz.created_at;

-- View 3: v_student_scores
CREATE OR REPLACE VIEW public.v_student_scores AS
SELECT
    qa.id AS attempt_id,
    qa.quiz_id,
    qz.title AS quiz_title,
    qz.teacher_id,
    qa.student_id,
    COALESCE(p.full_name, p.email, 'Student') AS student_name,
    p.email AS student_email,
    qa.score,
    qa.total_questions,
    ROUND((qa.score::numeric / NULLIF(qa.total_questions, 0)) * 100, 2)::REAL AS percentage,
    qa.status,
    qa.started_at,
    qa.completed_at
FROM public.quiz_attempts qa
JOIN public.quizzes qz ON qz.id = qa.quiz_id
LEFT JOIN public.profiles p ON p.id = qa.student_id;

-- ====================================================================
-- 7. READ-ONLY DB ROLE & GUARDED ANALYTICS SQL EXECUTION RPC
-- ====================================================================
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'analytics_readonly') THEN
        CREATE ROLE analytics_readonly NOLOGIN;
    END IF;
END;
$$;

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM analytics_readonly;
GRANT USAGE ON SCHEMA public TO analytics_readonly;
GRANT SELECT ON public.v_question_stats TO analytics_readonly;
GRANT SELECT ON public.v_quiz_results TO analytics_readonly;
GRANT SELECT ON public.v_student_scores TO analytics_readonly;

CREATE OR REPLACE FUNCTION public.exec_readonly_analytics_sql(
    sql_query TEXT,
    p_teacher_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_clean TEXT;
    v_wrapped TEXT;
    v_result JSONB;
BEGIN
    IF sql_query IS NULL OR length(trim(sql_query)) = 0 THEN
        RAISE EXCEPTION 'Query cannot be empty.';
    END IF;

    IF p_teacher_id IS NULL THEN
        RAISE EXCEPTION 'Teacher ID is required for scoped analytics queries.';
    END IF;

    v_clean := trim(sql_query);

    -- Reject semicolons, SQL comments, and multi-statements
    IF v_clean ~ ';' OR v_clean ~ '--' OR v_clean ~ '/\*' THEN
        RAISE EXCEPTION 'Multiple statements, semicolons, and comments are forbidden.';
    END IF;

    -- Must begin with SELECT
    IF lower(v_clean) !~ '^select\b' THEN
        RAISE EXCEPTION 'Only a single SELECT statement is allowed.';
    END IF;

    -- Reject DML/DDL/admin keywords anywhere
    IF lower(v_clean) ~ '\b(insert|update|delete|drop|alter|create|truncate|grant|revoke|copy|call|do|execute|set|pg_sleep|dblink|lo_)\b' THEN
        RAISE EXCEPTION 'Forbidden SQL keyword detected in read-only analytics query.';
    END IF;

    -- Enforce read-only mode & restricted role for this statement
    PERFORM set_config('default_transaction_read_only', 'on', true);
    SET LOCAL ROLE analytics_readonly;

    -- Shadow the 3 whitelisted views with teacher-scoped CTEs and enforce LIMIT 100
    v_wrapped := format(
        'WITH v_question_stats AS (SELECT * FROM public.v_question_stats WHERE teacher_id = %L::uuid), ' ||
        'v_quiz_results AS (SELECT * FROM public.v_quiz_results WHERE teacher_id = %L::uuid), ' ||
        'v_student_scores AS (SELECT * FROM public.v_student_scores WHERE teacher_id = %L::uuid), ' ||
        'scoped AS ( %s ) ' ||
        'SELECT COALESCE(jsonb_agg(row_to_json(scoped)), ''[]''::jsonb) FROM (SELECT * FROM scoped LIMIT 100) scoped',
        p_teacher_id::text,
        p_teacher_id::text,
        p_teacher_id::text,
        v_clean
    );

    EXECUTE v_wrapped INTO v_result;
    RETURN COALESCE(v_result, '[]'::jsonb);
END;
$$;

-- ====================================================================
-- 8. PGVECTOR SEMANTIC SIMILARITY SEARCH RPC
-- ====================================================================
CREATE OR REPLACE FUNCTION public.match_similar_questions(
    p_teacher_id UUID,
    p_query_embedding vector(768),
    p_threshold FLOAT DEFAULT 0.85,
    p_limit INTEGER DEFAULT 10,
    p_exclude_id UUID DEFAULT NULL
)
RETURNS TABLE (
    id UUID,
    question_text TEXT,
    difficulty TEXT,
    bloom_level TEXT,
    status TEXT,
    similarity FLOAT
)
LANGUAGE sql
STABLE
AS $$
    SELECT
        q.id,
        q.question_text,
        q.difficulty,
        q.bloom_level,
        q.status,
        (1 - (q.embedding <=> p_query_embedding))::FLOAT AS similarity
    FROM public.questions q
    WHERE q.teacher_id = p_teacher_id
      AND q.embedding IS NOT NULL
      AND (p_exclude_id IS NULL OR q.id <> p_exclude_id)
      AND (1 - (q.embedding <=> p_query_embedding)) >= p_threshold
    ORDER BY q.embedding <=> p_query_embedding ASC
    LIMIT LEAST(GREATEST(p_limit, 1), 50);
$$;
