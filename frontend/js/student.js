// Student Dashboard Logic - AI Quiz Studio

let practiceQuestions = [];
let practiceMode = "flashcards"; // 'flashcards' | 'drill'
let currentFlashIdx = 0;
let flashRevealed = false;
let drillSelections = {}; // { [idx]: selectedOptionString }

document.addEventListener("DOMContentLoaded", () => {
  if (!Auth.protectPage("student")) return;

  setupStudentNavigation();
  setupJoinCodeForm();
  loadStudentDashboard();
});

function setupStudentNavigation() {
  const navItems = document.querySelectorAll(".sidebar-nav .nav-item[data-section]");
  navItems.forEach((item) => {
    item.addEventListener("click", (e) => {
      e.preventDefault();
      switchStudentSection(item.getAttribute("data-section"));
    });
  });
}

function switchStudentSection(targetSection) {
  const navItems = document.querySelectorAll(".sidebar-nav .nav-item[data-section]");
  const headingEl = document.getElementById("student-page-heading");

  navItems.forEach((n) => {
    const isMatch = n.getAttribute("data-section") === targetSection;
    n.classList.toggle("active", isMatch);
    if (isMatch && headingEl) {
      headingEl.textContent = n.getAttribute("data-heading") || "Student Portal";
    }
  });

  document.querySelectorAll(".student-tab-section").forEach((sec) => (sec.style.display = "none"));
  const activeSec = document.getElementById(targetSection);
  if (activeSec) activeSec.style.display = "block";
}

function setupJoinCodeForm() {
  const form = document.getElementById("join-code-form");
  const input = document.getElementById("join-code-input");
  const btn = document.getElementById("join-code-btn");
  if (!form || !input) return;

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const code = input.value.trim().toUpperCase();
    if (!code) {
      showToast("Enter a quiz access code.", "warning");
      return;
    }

    btn.disabled = true;
    btn.innerHTML = `<span class="spinner"></span> Joining...`;

    try {
      const res = await fetch(`${API_BASE}/api/quizzes/join`, {
        method: "POST",
        headers: { ...Auth.getHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
      });
      const data = await res.json();

      if (data.success && data.quiz) {
        showToast(`Joining "${data.quiz.title}"...`, "success");
        setTimeout(() => startQuiz(data.quiz.id), 250);
      } else {
        showToast(data.message || "Invalid quiz access code.", "error");
      }
    } catch (err) {
      showToast("Connection error: " + err.message, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = "Join Quiz";
    }
  });
}

async function loadStudentDashboard() {
  await Promise.all([loadAvailableQuizzes(), loadAttemptHistory()]);
}

async function loadAvailableQuizzes() {
  const container = document.getElementById("available-quizzes-container");
  if (!container) return;

  container.innerHTML = `<div style="text-align:center; padding:30px; grid-column:1 / -1;"><span class="spinner"></span> Loading available quizzes...</div>`;

  try {
    const res = await fetch(`${API_BASE}/api/quizzes/student`, {
      headers: Auth.getHeaders(),
    });
    const data = await res.json();

    if (!data.success || !data.quizzes.length) {
      container.innerHTML = `
        <div style="background:var(--bg-card); border:1px solid var(--border-color); border-radius:var(--radius-md); padding:32px; text-align:center; grid-column:1 / -1;">
          <p style="color:var(--text-muted); font-size:15px;">No quizzes are currently published by your instructors.</p>
          <p style="font-size:13px; color:var(--text-light); margin-top:4px;">Enter an access code above or check back later.</p>
        </div>`;
      return;
    }

    container.innerHTML = data.quizzes
      .map(
        (q) => `
      <div class="card" style="margin-bottom:0; display:flex; flex-direction:column; justify-content:space-between;">
        <div>
          <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:10px; margin-bottom:10px;">
            <div>
              <h3 style="font-size:16.5px; font-weight:700; color:var(--text-main);">${escapeHtml(q.title)}</h3>
              <p style="font-size:12.5px; color:var(--text-muted); margin-top:2px;">Instructor: ${escapeHtml(q.teacherName)}</p>
            </div>
            ${q.accessCode ? `<span class="access-code-chip" title="Quiz Access Code">${escapeHtml(q.accessCode)}</span>` : ""}
          </div>

          ${q.description ? `<p style="font-size:13.5px; color:var(--text-secondary); margin-bottom:14px;">${escapeHtml(q.description)}</p>` : ""}

          <div class="meta-line" style="margin-bottom:18px;">
            <span><strong>${q.durationMinutes}</strong> min</span>
            <span class="meta-sep">·</span>
            <span><strong>${q.totalQuestions}</strong> Questions</span>
            <span class="meta-sep">·</span>
            <span>${q.distribution.easy} Easy / ${q.distribution.medium} Med / ${q.distribution.hard} Hard</span>
          </div>
        </div>

        <div style="display:flex; justify-content:space-between; align-items:center; padding-top:12px; border-top:1px solid var(--border-color);">
          <span class="badge ${q.latestAttempt?.status === "in_progress" ? "badge-medium" : "badge-approved"}">
            ${q.latestAttempt?.status === "in_progress" ? "In Progress" : "Ready"}
          </span>
          <button type="button" class="btn btn-primary btn-sm" onclick="startQuiz('${escapeHtml(q.id)}')">
            ${q.latestAttempt?.status === "in_progress" ? "Resume Quiz" : "Start Quiz"}
            ${Icons.arrowRight}
          </button>
        </div>
      </div>
    `
      )
      .join("");
  } catch (err) {
    container.innerHTML = `<p style="color:var(--danger); padding:20px;">Failed to load quizzes: ${escapeHtml(err.message)}</p>`;
  }
}

async function loadAttemptHistory() {
  const tbody = document.getElementById("attempt-history-tbody");
  const masteryEl = document.getElementById("student-difficulty-mastery");

  try {
    const res = await fetch(`${API_BASE}/api/analytics/student`, {
      headers: Auth.getHeaders(),
    });
    const data = await res.json();

    if (data.success) {
      if (document.getElementById("student-stat-completed")) {
        document.getElementById("student-stat-completed").textContent = data.stats.completedAttempts;
      }
      if (document.getElementById("student-stat-avg")) {
        document.getElementById("student-stat-avg").textContent = `${data.stats.averageScore}%`;
      }
      if (document.getElementById("student-stat-highest")) {
        document.getElementById("student-stat-highest").textContent = `${data.stats.highestScore}%`;
      }

      if (masteryEl && data.difficultyMastery) {
        const m = data.difficultyMastery;
        const tiers = [
          { label: "Easy", stats: m.Easy || { correct: 0, total: 0, accuracy: 0 }, cls: "success" },
          { label: "Medium", stats: m.Medium || { correct: 0, total: 0, accuracy: 0 }, cls: "warning" },
          { label: "Hard", stats: m.Hard || { correct: 0, total: 0, accuracy: 0 }, cls: "danger" },
        ];
        masteryEl.innerHTML = tiers
          .map(
            (t) => `
          <div class="bar-chart-row" style="margin-bottom:10px;">
            <span style="font-weight:600; color:var(--text-secondary);">${t.label}</span>
            <div class="bar-track"><div class="bar-fill ${t.cls}" style="width:${t.stats.accuracy}%;"></div></div>
            <span class="mono" style="text-align:right; color:var(--text-muted);">${t.stats.total > 0 ? `${t.stats.accuracy}%` : "—"}</span>
          </div>
        `
          )
          .join("");
      }

      if (tbody) {
        if (!data.history.length) {
          tbody.innerHTML = `<tr><td colspan="5" style="text-align:center; color:var(--text-muted); padding:24px;">No quizzes attempted yet.</td></tr>`;
          return;
        }

        tbody.innerHTML = data.history
          .map(
            (h) => `
          <tr>
            <td style="font-weight:600;">${escapeHtml(h.quizTitle)}</td>
            <td>
              ${
                h.status === "completed"
                  ? `<span class="badge ${h.percentage >= 50 ? "badge-approved" : "badge-rejected"}">${h.score}/${h.total} (${h.percentage}%)</span>`
                  : `<span class="badge badge-pending">In Progress</span>`
              }
            </td>
            <td>${escapeHtml(formatDate(h.completedAt || h.startedAt))}</td>
            <td><span class="badge ${h.status === "completed" ? "badge-approved" : "badge-pending"}">${escapeHtml(h.status)}</span></td>
            <td>
              ${
                h.status === "completed"
                  ? `<a href="results.html?attemptId=${encodeURIComponent(h.attemptId)}" class="btn btn-secondary btn-sm">View Review</a>`
                  : `<button type="button" class="btn btn-primary btn-sm" onclick="startQuiz('${escapeHtml(h.quizId)}')">Resume</button>`
              }
            </td>
          </tr>
        `
          )
          .join("");
      }
    }
  } catch (err) {
    console.error("Student stats error:", err);
  }
}

function startQuiz(quizId) {
  window.location.href = `quiz.html?quizId=${encodeURIComponent(quizId)}`;
}

// ====================================================================
// WEAK-AREA PRACTICE & INTERACTIVE FLASHCARDS
// ====================================================================
function switchPracticeMode(mode) {
  practiceMode = mode;
  document.getElementById("practice-mode-flash")?.classList.toggle("active", mode === "flashcards");
  document.getElementById("practice-mode-drill")?.classList.toggle("active", mode === "drill");
  if (practiceQuestions.length > 0) {
    renderPracticeStage();
  }
}

async function generateWeakAreaPractice() {
  const stage = document.getElementById("practice-stage-container");
  const btn = document.getElementById("generate-practice-btn");
  if (!stage) return;

  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<span class="spinner"></span> Building Set...`;
  }
  stage.innerHTML = `<div style="text-align:center; padding:40px;"><span class="spinner"></span> Analyzing your missed concepts and generating practice items...</div>`;

  try {
    const res = await fetch(`${API_BASE}/api/quizzes/practice-weak-areas`, {
      method: "POST",
      headers: { ...Auth.getHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ count: 5 }),
    });
    const data = await res.json();

    if (data.success && Array.isArray(data.practiceQuestions) && data.practiceQuestions.length > 0) {
      practiceQuestions = data.practiceQuestions;
      currentFlashIdx = 0;
      flashRevealed = false;
      drillSelections = {};
      showToast(
        data.basedOnMissedCount > 0
          ? `Built ${practiceQuestions.length} practice items from ${data.basedOnMissedCount} missed concept(s).`
          : `Generated ${practiceQuestions.length} foundational review questions.`,
        "success"
      );
      renderPracticeStage();
    } else {
      stage.innerHTML = `<p style="color:var(--danger); padding:20px;">${escapeHtml(data.message || "Could not generate practice set.")}</p>`;
    }
  } catch (err) {
    stage.innerHTML = `<p style="color:var(--danger); padding:20px;">Error: ${escapeHtml(err.message)}</p>`;
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "Generate Practice Set";
    }
  }
}

function renderPracticeStage() {
  const stage = document.getElementById("practice-stage-container");
  if (!stage || practiceQuestions.length === 0) return;

  if (practiceMode === "flashcards") {
    const card = practiceQuestions[currentFlashIdx];
    const diffClass =
      card.difficulty === "Easy" ? "badge-easy" : card.difficulty === "Medium" ? "badge-medium" : "badge-hard";

    stage.innerHTML = `
      <div class="flashcard-stage">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:18px;">
          <span class="mono" style="font-size:13px; font-weight:700; color:var(--text-muted);">
            Card ${currentFlashIdx + 1} of ${practiceQuestions.length}
          </span>
          <span class="badge ${diffClass}">${escapeHtml(card.difficulty || "Medium")}</span>
        </div>

        <div style="font-size:18px; font-weight:700; color:var(--text-main); line-height:1.5; min-height:72px; margin-bottom:20px;">
          ${escapeHtml(card.question)}
        </div>

        ${
          flashRevealed
            ? `
          <div style="padding:16px; background:var(--success-light); border:1px solid var(--success-border); border-radius:var(--radius-sm); margin-bottom:20px;">
            <div style="font-size:12px; font-weight:700; text-transform:uppercase; color:var(--success-text); margin-bottom:4px;">Answer</div>
            <div style="font-size:15px; font-weight:700; color:var(--success-text); margin-bottom:8px;">${escapeHtml(card.correctAnswer)}</div>
            <div style="font-size:13px; color:var(--text-secondary);">${escapeHtml(card.explanation || "")}</div>
          </div>
        `
            : `
          <div style="padding:18px; background:var(--bg-subtle); border:1px dashed var(--border-strong); border-radius:var(--radius-sm); text-align:center; margin-bottom:20px;">
            <p style="font-size:13px; color:var(--text-muted); margin-bottom:10px;">Think through your answer before flipping the card.</p>
            <button type="button" class="btn btn-primary btn-sm" onclick="revealFlashcard()">Reveal Answer & Explanation</button>
          </div>
        `
        }

        <div style="display:flex; justify-content:space-between; align-items:center; padding-top:14px; border-top:1px solid var(--border-color);">
          <button type="button" class="btn btn-secondary btn-sm" onclick="moveFlashcard(-1)" ${currentFlashIdx === 0 ? "disabled" : ""}>
            ${Icons.arrowLeft} Previous
          </button>
          ${
            flashRevealed
              ? `<button type="button" class="btn btn-secondary btn-sm" onclick="hideFlashcard()">Hide Answer</button>`
              : ""
          }
          <button type="button" class="btn btn-primary btn-sm" onclick="moveFlashcard(1)" ${currentFlashIdx === practiceQuestions.length - 1 ? "disabled" : ""}>
            Next ${Icons.arrowRight}
          </button>
        </div>
      </div>
    `;
    return;
  }

  // Self-Check Drill mode
  stage.innerHTML = practiceQuestions
    .map((q, qIdx) => {
      const selected = drillSelections[qIdx];
      const diffClass =
        q.difficulty === "Easy" ? "badge-easy" : q.difficulty === "Medium" ? "badge-medium" : "badge-hard";
      const isAnswered = selected !== undefined;

      return `
      <div class="review-card" style="margin-bottom:14px;">
        <div class="review-card-top">
          <div style="display:flex; align-items:center; gap:8px;">
            <span class="review-card-qnum">Practice ${qIdx + 1}</span>
            <span class="badge ${diffClass}">${escapeHtml(q.difficulty || "Medium")}</span>
          </div>
          ${
            isAnswered
              ? `<span class="badge ${selected === q.correctAnswer ? "badge-approved" : "badge-rejected"}">${selected === q.correctAnswer ? "Correct" : "Review Answer"}</span>`
              : ""
          }
        </div>
        <div class="question-text" style="margin-bottom:12px;">${escapeHtml(q.question)}</div>
        <div class="quiz-options-list">
          ${(q.options || [])
            .map((opt, oIdx) => {
              const letter = String.fromCharCode(65 + oIdx);
              const isSelected = selected === opt;
              const isCorrect = opt === q.correctAnswer;
              let borderStyle = "";
              if (isAnswered && isCorrect) {
                borderStyle = "border-color:var(--success); background:var(--success-light); color:var(--success-text); font-weight:600;";
              } else if (isAnswered && isSelected && !isCorrect) {
                borderStyle = "border-color:var(--danger); background:var(--danger-light); color:var(--danger-text); font-weight:600;";
              }
              return `
                <button type="button" class="quiz-option-choice" style="text-align:left; font-family:inherit; ${borderStyle}" onclick="selectDrillOption(${qIdx}, ${oIdx})">
                  <span class="choice-letter">${letter}</span>
                  <span style="flex:1;">${escapeHtml(opt)}</span>
                </button>
              `;
            })
            .join("")}
        </div>
        ${
          isAnswered
            ? `<div class="explanation-box"><strong>Explanation:</strong> ${escapeHtml(q.explanation || "")}</div>`
            : ""
        }
      </div>
    `;
    })
    .join("");
}

function revealFlashcard() {
  flashRevealed = true;
  renderPracticeStage();
}

function hideFlashcard() {
  flashRevealed = false;
  renderPracticeStage();
}

function moveFlashcard(delta) {
  const next = currentFlashIdx + delta;
  if (next >= 0 && next < practiceQuestions.length) {
    currentFlashIdx = next;
    flashRevealed = false;
    renderPracticeStage();
  }
}

function selectDrillOption(qIdx, optIdx) {
  const q = practiceQuestions[qIdx];
  if (!q || !q.options || q.options[optIdx] === undefined) return;
  drillSelections[qIdx] = q.options[optIdx];
  renderPracticeStage();
}
