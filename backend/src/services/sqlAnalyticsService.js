import { localStore } from "./localStore.js";

export const ALLOWED_ANALYTICS_VIEWS = new Set([
  "v_question_stats",
  "v_quiz_results",
  "v_student_scores",
]);

const FORBIDDEN_SQL_KEYWORDS = [
  "insert",
  "update",
  "delete",
  "drop",
  "alter",
  "create",
  "truncate",
  "grant",
  "revoke",
  "replace",
  "merge",
  "call",
  "do",
  "exec",
  "execute",
  "copy",
  "set",
  "into",
  "union",
  "pg_sleep",
  "dblink",
  "pg_catalog",
  "information_schema",
  "auth",
  "storage",
];

function stripSqlStringLiterals(sql) {
  return String(sql || "").replace(/'([^']|'')*'/g, "''");
}

/**
 * Strictly validates that an NL-to-SQL query is a single SELECT statement
 * targeting ONLY the whitelisted read-only analytics views, with no semicolons,
 * no comments, no DML/DDL, and capped at LIMIT 100.
 */
export function validateAndNormalizeAnalyticsSql(rawSql) {
  if (!rawSql || typeof rawSql !== "string") {
    return { valid: false, error: "SQL query must be a non-empty string." };
  }

  let sql = rawSql.trim();
  if (!sql) {
    return { valid: false, error: "SQL query cannot be blank." };
  }

  // Strip optional markdown code fences if a model accidentally wrapped output
  sql = sql.replace(/^```(?:sql)?\s*/i, "").replace(/```$/i, "").trim();

  // Reject semicolons ANYWHERE (even trailing) to guarantee single-statement safety
  if (sql.includes(";")) {
    return { valid: false, error: "Semicolons are not allowed in analytics queries." };
  }

  // Reject SQL comments
  if (/--|\/\*|\*\//.test(sql)) {
    return { valid: false, error: "SQL comments are not allowed in analytics queries." };
  }

  const stripped = stripSqlStringLiterals(sql);

  // Must start with SELECT
  if (!/^\s*select\b/i.test(stripped)) {
    return { valid: false, error: "Only a single SELECT query is allowed." };
  }

  // Reject forbidden DML/DDL/system keywords outside string literals
  const forbiddenRegex = new RegExp(`\\b(${FORBIDDEN_SQL_KEYWORDS.join("|")})\\b`, "i");
  const badMatch = stripped.match(forbiddenRegex);
  if (badMatch) {
    return { valid: false, error: `Forbidden SQL keyword '${badMatch[1].toUpperCase()}' is not permitted.` };
  }

  // Validate all FROM / JOIN targets against the read-only view whitelist
  const relationMatches = [...stripped.matchAll(/\b(?:from|join)\s+([a-zA-Z_][a-zA-Z0-9_.]*)/gi)];
  if (relationMatches.length === 0) {
    return { valid: false, error: "Query must select from an allowed analytics view." };
  }

  for (const m of relationMatches) {
    const rawRel = m[1].toLowerCase();
    const relName = rawRel.startsWith("public.") ? rawRel.slice("public.".length) : rawRel;
    if (!ALLOWED_ANALYTICS_VIEWS.has(relName)) {
      return {
        valid: false,
        error: `View or table '${m[1]}' is not in the read-only analytics whitelist (${Array.from(ALLOWED_ANALYTICS_VIEWS).join(", ")}).`,
      };
    }
  }

  // Enforce LIMIT <= 100
  const limitMatch = sql.match(/\blimit\s+(\d+)\s*$/i);
  if (limitMatch) {
    const requested = parseInt(limitMatch[1], 10);
    if (!Number.isFinite(requested) || requested <= 0 || requested > 100) {
      sql = sql.replace(/\blimit\s+\d+\s*$/i, "LIMIT 100");
    }
  } else {
    sql = `${sql} LIMIT 100`;
  }

  return { valid: true, sql };
}

// ====================================================================
// LOCAL-MODE VIEW MATERIALIZER & SQL EVALUATOR
// ====================================================================

export function buildLocalAnalyticsViews(teacherId) {
  const questions = localStore.get("questions").filter((q) => q.teacher_id === teacherId);
  const quizzes = localStore.get("quizzes").filter((qz) => qz.teacher_id === teacherId);
  const quizIds = new Set(quizzes.map((qz) => qz.id));
  const quizMap = new Map(quizzes.map((qz) => [qz.id, qz]));

  const attempts = localStore.get("quiz_attempts").filter((a) => quizIds.has(a.quiz_id));
  const completedAttempts = attempts.filter((a) => a.status === "completed");
  const completedIds = new Set(completedAttempts.map((a) => a.id));

  // Rank completed attempts per quiz for Kelley's 27% upper/lower groups
  const attemptsByQuiz = new Map();
  for (const att of completedAttempts) {
    if (!attemptsByQuiz.has(att.quiz_id)) attemptsByQuiz.set(att.quiz_id, []);
    attemptsByQuiz.get(att.quiz_id).push(att);
  }

  const attemptGroupMap = new Map(); // attempt_id -> 'upper' | 'lower' | 'middle'
  for (const [, list] of attemptsByQuiz.entries()) {
    list.sort((a, b) => {
      const pa = a.score / (a.total_questions || 1);
      const pb = b.score / (b.total_questions || 1);
      if (pb !== pa) return pb - pa;
      return String(a.completed_at || "").localeCompare(String(b.completed_at || ""));
    });
    const n = list.length;
    const band = Math.max(1, Math.ceil(n * 0.27));
    list.forEach((att, idx) => {
      if (n < 2) {
        attemptGroupMap.set(att.id, "middle");
      } else if (idx < band) {
        attemptGroupMap.set(att.id, "upper");
      } else if (idx >= n - band) {
        attemptGroupMap.set(att.id, "lower");
      } else {
        attemptGroupMap.set(att.id, "middle");
      }
    });
  }

  const studentAnswers = localStore.get("student_answers").filter((sa) => completedIds.has(sa.attempt_id));
  const ansStatsByQ = new Map();
  for (const sa of studentAnswers) {
    if (!ansStatsByQ.has(sa.question_id)) {
      ansStatsByQ.set(sa.question_id, {
        total: 0,
        correct: 0,
        upperTotal: 0,
        upperCorrect: 0,
        lowerTotal: 0,
        lowerCorrect: 0,
      });
    }
    const st = ansStatsByQ.get(sa.question_id);
    st.total += 1;
    if (sa.is_correct) st.correct += 1;

    const grp = attemptGroupMap.get(sa.attempt_id) || "middle";
    if (grp === "upper") {
      st.upperTotal += 1;
      if (sa.is_correct) st.upperCorrect += 1;
    } else if (grp === "lower") {
      st.lowerTotal += 1;
      if (sa.is_correct) st.lowerCorrect += 1;
    }
  }

  const topics = localStore.get("topics").filter((t) => t.teacher_id === teacherId);
  const topicMap = new Map(topics.map((t) => [t.id, t]));
  const qtLinks = localStore.get("question_topics");
  const qTopicsMap = new Map();
  for (const link of qtLinks) {
    const t = topicMap.get(link.topic_id);
    if (!t) continue;
    if (!qTopicsMap.has(link.question_id)) qTopicsMap.set(link.question_id, []);
    qTopicsMap.get(link.question_id).push(t.name);
  }

  const v_question_stats = questions.map((q) => {
    const st = ansStatsByQ.get(q.id);
    const timesAnswered = st?.total || 0;
    const correctCount = st?.correct || 0;
    const difficultyIndex = timesAnswered > 0 ? Number((correctCount / timesAnswered).toFixed(4)) : null;
    const discriminationIndex =
      st && st.upperTotal > 0 && st.lowerTotal > 0
        ? Number(((st.upperCorrect / st.upperTotal) - (st.lowerCorrect / st.lowerTotal)).toFixed(4))
        : null;
    const topicNames = (qTopicsMap.get(q.id) || q.topics || []).slice().sort();

    return {
      question_id: q.id,
      teacher_id: q.teacher_id,
      material_id: q.material_id || null,
      question_text: q.question_text,
      difficulty: q.difficulty,
      bloom_level: q.bloom_level || "Understand",
      status: q.status,
      created_at: q.created_at,
      times_answered: timesAnswered,
      correct_count: correctCount,
      difficulty_index: difficultyIndex,
      discrimination_index: discriminationIndex,
      topics: topicNames.join(", "),
      _topicList: topicNames,
    };
  });

  const v_quiz_results = quizzes.map((qz) => {
    const qAtts = attempts.filter((a) => a.quiz_id === qz.id);
    const qComp = qAtts.filter((a) => a.status === "completed");
    const avgPct =
      qComp.length > 0
        ? Number(
            (
              qComp.reduce((s, a) => s + (a.score / (a.total_questions || 1)) * 100, 0) / qComp.length
            ).toFixed(2)
          )
        : 0;
    const passCount = qComp.filter((a) => (a.score / (a.total_questions || 1)) * 100 >= 50).length;
    const passRate = qComp.length > 0 ? Number(((passCount / qComp.length) * 100).toFixed(2)) : 0;

    return {
      quiz_id: qz.id,
      teacher_id: qz.teacher_id,
      title: qz.title,
      is_published: Boolean(qz.is_published),
      duration_minutes: qz.duration_minutes,
      total_questions: qz.total_questions,
      selection_strategy: qz.selection_strategy || "random",
      created_at: qz.created_at,
      attempt_count: qAtts.length,
      completed_count: qComp.length,
      avg_percentage: avgPct,
      pass_rate: passRate,
    };
  });

  const v_student_scores = attempts.map((a) => {
    const qz = quizMap.get(a.quiz_id);
    const studentName =
      a.student_id === "00000000-0000-0000-0000-000000000002"
        ? "Alex Student"
        : a.student_name || `Student (${String(a.student_id || "").slice(0, 6)})`;
    return {
      attempt_id: a.id,
      quiz_id: a.quiz_id,
      quiz_title: qz?.title || "Quiz",
      teacher_id: qz?.teacher_id || teacherId,
      student_id: a.student_id,
      student_name: studentName,
      student_email: a.student_email || null,
      score: a.score || 0,
      total_questions: a.total_questions || 0,
      percentage: a.total_questions > 0 ? Number(((a.score / a.total_questions) * 100).toFixed(2)) : 0,
      status: a.status,
      started_at: a.started_at,
      completed_at: a.completed_at || null,
    };
  });

  return { v_question_stats, v_quiz_results, v_student_scores };
}

function splitTopLevelComma(str) {
  const parts = [];
  let cur = "";
  let depth = 0;
  let inQuote = false;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch === "'" && str[i - 1] !== "\\") inQuote = !inQuote;
    if (!inQuote) {
      if (ch === "(") depth++;
      else if (ch === ")") depth = Math.max(0, depth - 1);
      else if (ch === "," && depth === 0) {
        parts.push(cur.trim());
        cur = "";
        continue;
      }
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

function parseSqlLiteral(raw) {
  const s = String(raw || "").trim();
  if (/^'.*'$/.test(s)) return s.slice(1, -1).replace(/''/g, "'");
  if (/^(true|false)$/i.test(s)) return s.toLowerCase() === "true";
  if (/^null$/i.test(s)) return null;
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  return s;
}

function evaluateWhereClause(rows, whereClause) {
  if (!whereClause) return rows;
  // Support AND/OR conditions cleanly
  const orGroups = whereClause.split(/\s+or\s+/i);
  return rows.filter((row) =>
    orGroups.some((orPart) => {
      const andParts = orPart.split(/\s+and\s+/i);
      return andParts.every((cond) => {
        const c = cond.trim().replace(/^\((.*)\)$/, "$1").trim();
        let m = c.match(/^([a-zA-Z_][a-zA-Z0-9_]*)\s+is\s+not\s+null$/i);
        if (m) return row[m[1]] !== null && row[m[1]] !== undefined;
        m = c.match(/^([a-zA-Z_][a-zA-Z0-9_]*)\s+is\s+null$/i);
        if (m) return row[m[1]] === null || row[m[1]] === undefined;
        m = c.match(/^([a-zA-Z_][a-zA-Z0-9_]*)\s+(i?like)\s+(.+)$/i);
        if (m) {
          const val = String(row[m[1]] ?? "");
          const pat = String(parseSqlLiteral(m[3]) ?? "");
          const regexStr = "^" + pat.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*").replace(/_/g, ".") + "$";
          return new RegExp(regexStr, m[2].toLowerCase() === "ilike" ? "i" : "").test(val);
        }
        m = c.match(/^([a-zA-Z_][a-zA-Z0-9_]*)\s*(=|!=|<>|>=|<=|>|<)\s*(.+)$/);
        if (m) {
          const colVal = row[m[1]];
          const cmpVal = parseSqlLiteral(m[3]);
          const op = m[2];
          if (op === "=") return colVal == cmpVal; // intentional loose match for numeric/string query literals
          if (op === "!=" || op === "<>") return colVal != cmpVal;
          if (colVal === null || colVal === undefined) return false;
          if (op === ">") return colVal > cmpVal;
          if (op === ">=") return colVal >= cmpVal;
          if (op === "<") return colVal < cmpVal;
          if (op === "<=") return colVal <= cmpVal;
        }
        return true;
      });
    })
  );
}

function evaluateAggregateOrCol(expr, groupRows) {
  const clean = expr.trim();
  const sample = groupRows[0] || {};

  // ROUND(inner, digits)
  const roundMatch = clean.match(/^round\s*\((.+),\s*(\d+)\s*\)$/i);
  if (roundMatch) {
    const inner = evaluateAggregateOrCol(roundMatch[1], groupRows);
    const digits = parseInt(roundMatch[2], 10) || 0;
    return inner === null || inner === undefined ? null : Number(Number(inner).toFixed(digits));
  }

  const countStar = clean.match(/^count\s*\(\s*\*\s*\)$/i);
  if (countStar) return groupRows.length;

  const aggMatch = clean.match(/^(count|avg|sum|min|max)\s*\(\s*(?:distinct\s+)?([a-zA-Z_][a-zA-Z0-9_]*)\s*\)$/i);
  if (aggMatch) {
    const fn = aggMatch[1].toLowerCase();
    const col = aggMatch[2];
    const vals = groupRows.map((r) => r[col]).filter((v) => v !== null && v !== undefined && !Number.isNaN(Number(v)));
    if (fn === "count") return vals.length;
    if (vals.length === 0) return null;
    if (fn === "sum") return Number(vals.reduce((a, b) => a + Number(b), 0).toFixed(4));
    if (fn === "avg") return Number((vals.reduce((a, b) => a + Number(b), 0) / vals.length).toFixed(4));
    if (fn === "min") return Math.min(...vals.map(Number));
    if (fn === "max") return Math.max(...vals.map(Number));
  }

  return sample[clean] ?? null;
}

/**
 * Executes a validated SELECT query against localStore views when Supabase is not configured.
 */
export function executeLocalAnalyticsSql(validSql, teacherId) {
  const views = buildLocalAnalyticsViews(teacherId);
  const clean = validSql.trim();

  const match = clean.match(
    /^select\s+([\s\S]+?)\s+from\s+(?:public\.)?([a-zA-Z_][a-zA-Z0-9_]*)(?:\s+(?:as\s+)?[a-zA-Z_][a-zA-Z0-9_]*)?(?:\s+where\s+([\s\S]+?))?(?:\s+group\s+by\s+([\s\S]+?))?(?:\s+order\s+by\s+([\s\S]+?))?(?:\s+limit\s+(\d+))?$/i
  );

  if (!match) {
    // Safe fallback projection on primary view if complex syntax
    return views.v_question_stats.slice(0, 100).map(({ _topicList, teacher_id, ...rest }) => rest);
  }

  const [, selectPart, viewNameRaw, wherePart, groupByPart, orderByPart, limitPart] = match;
  const viewKey = viewNameRaw.toLowerCase();
  const baseRows = (views[viewKey] || []).map(({ _topicList, ...rest }) => rest);

  let rows = evaluateWhereClause(baseRows, wherePart);

  const selectItems =
    selectPart.trim() === "*"
      ? Object.keys(baseRows[0] || {}).filter((k) => k !== "teacher_id")
      : splitTopLevelComma(selectPart);

  const hasAgg = !groupByPart && selectItems.some((s) => /\b(count|avg|sum|min|max)\s*\(/i.test(s));

  let projected = [];
  if (groupByPart || hasAgg) {
    const groupCols = groupByPart
      ? splitTopLevelComma(groupByPart).map((c) => c.trim())
      : [];
    const groups = new Map();
    for (const r of rows) {
      const key = groupCols.length > 0 ? JSON.stringify(groupCols.map((c) => r[c] ?? null)) : "__all__";
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(r);
    }

    for (const grpRows of groups.values()) {
      const outRow = {};
      for (const item of selectItems) {
        const asMatch = item.match(/^([\s\S]+?)\s+as\s+([a-zA-Z_][a-zA-Z0-9_]*)$/i);
        const expr = asMatch ? asMatch[1].trim() : item.trim();
        const alias = asMatch ? asMatch[2].trim() : expr.replace(/[^a-zA-Z0-9_]/g, "_").replace(/^_+|_+$/g, "");
        outRow[alias] = evaluateAggregateOrCol(expr, grpRows);
      }
      projected.push(outRow);
    }
  } else {
    projected = rows.map((r) => {
      const outRow = {};
      for (const item of selectItems) {
        const asMatch = item.match(/^([\s\S]+?)\s+as\s+([a-zA-Z_][a-zA-Z0-9_]*)$/i);
        const col = (asMatch ? asMatch[1] : item).trim().replace(/^[a-zA-Z_][a-zA-Z0-9_]*\./, "");
        const alias = asMatch ? asMatch[2].trim() : col;
        outRow[alias] = r[col] !== undefined ? r[col] : null;
      }
      return outRow;
    });
  }

  if (orderByPart) {
    const orderTerms = splitTopLevelComma(orderByPart).map((term) => {
      const parts = term.trim().split(/\s+/);
      const col = parts[0].replace(/^[a-zA-Z_][a-zA-Z0-9_]*\./, "");
      const dir = (parts[1] || "asc").toLowerCase() === "desc" ? -1 : 1;
      return { col, dir };
    });
    projected.sort((a, b) => {
      for (const { col, dir } of orderTerms) {
        const va = a[col];
        const vb = b[col];
        if (va === vb) continue;
        if (va === null || va === undefined) return 1;
        if (vb === null || vb === undefined) return -1;
        if (typeof va === "number" && typeof vb === "number") return (va - vb) * dir;
        return String(va).localeCompare(String(vb)) * dir;
      }
      return 0;
    });
  }

  const lim = Math.min(100, Math.max(1, parseInt(limitPart || "100", 10) || 100));
  return projected.slice(0, lim);
}
