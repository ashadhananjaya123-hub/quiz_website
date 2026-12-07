// Student Quiz Taking Engine - Distraction-Free Runner with Flagging, Shortcuts & Focus Monitor

let attemptId = null;
let quizMeta = null;
let questions = [];
let currentIndex = 0;
let userAnswers = {}; // { [questionId]: selectedOptionString }
let flaggedIds = new Set();
let timerInterval = null;
let remainingSeconds = 0;
let tabSwitches = 0;
let isSubmitted = false;

document.addEventListener("DOMContentLoaded", () => {
  if (!Auth.protectPage("student")) return;

  const urlParams = new URLSearchParams(window.location.search);
  const quizId = urlParams.get("quizId");

  if (!quizId) {
    showToast("Invalid quiz reference.", "error");
    setTimeout(() => (window.location.href = "student-dashboard.html"), 1400);
    return;
  }

  initQuizSession(quizId);
  setupQuizControls();
});

async function initQuizSession(quizId) {
  const container = document.getElementById("quiz-app-mount");
  container.innerHTML = `<div style="text-align:center; padding: 80px 20px;"><span class="spinner" style="width:32px; height:32px;"></span><p style="margin-top:14px; color:var(--text-muted);">Preparing your randomized assessment...</p></div>`;

  try {
    const res = await fetch(`${API_BASE}/api/quizzes/start`, {
      method: "POST",
      headers: { ...Auth.getHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ quizId }),
    });
    const data = await res.json();

    if (!data.success) {
      container.innerHTML = `
        <div class="card" style="text-align:center; max-width:500px; margin:60px auto; padding:32px;">
          <h3 style="color:var(--danger); margin-bottom:10px;">Quiz Unavailable</h3>
          <p style="color:var(--text-muted); font-size:14px;">${escapeHtml(data.message || "Could not start quiz session.")}</p>
          <a href="student-dashboard.html" class="btn btn-primary" style="margin-top:20px;">Return to Dashboard</a>
        </div>
      `;
      return;
    }

    attemptId = data.attemptId;
    quizMeta = data.quiz;
    questions = data.questions || [];
    remainingSeconds = data.quiz.remainingSeconds;

    try {
      const storedAns = localStorage.getItem(`quiz_answers_${attemptId}`);
      if (storedAns) userAnswers = JSON.parse(storedAns);
      const storedFlags = localStorage.getItem(`quiz_flags_${attemptId}`);
      if (storedFlags) flaggedIds = new Set(JSON.parse(storedFlags));
    } catch {}

    renderQuizUI();
    startTimer();

    if (data.isResumed) {
      showToast("Resumed your active attempt.", "info");
    }
  } catch (err) {
    container.innerHTML = `<p style="color:var(--danger); text-align:center; padding:40px;">Connection error: ${escapeHtml(err.message)}</p>`;
  }
}

function renderQuizUI() {
  const container = document.getElementById("quiz-app-mount");
  if (!questions.length) {
    container.innerHTML = `<div class="card" style="max-width:480px; margin:60px auto; text-align:center;"><p>No questions loaded.</p></div>`;
    return;
  }

  const q = questions[currentIndex];
  const isFlagged = flaggedIds.has(q.id);
  const answeredCount = Object.keys(userAnswers).length;
  const progressPct = questions.length > 0 ? Math.round((answeredCount / questions.length) * 100) : 0;

  container.innerHTML = `
    <header class="quiz-shell-nav">
      <div style="min-width: 0;">
        <div style="font-size:15.5px; font-weight:700; color:var(--text-main); white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">
          ${escapeHtml(quizMeta.title)}
        </div>
        <div class="meta-line" style="font-size:12px;">
          <span>Question <strong class="mono" id="current-q-index-display">${currentIndex + 1}</strong> of <strong class="mono">${questions.length}</strong></span>
          <span class="meta-sep">·</span>
          <span><strong class="mono" id="answered-progress-label">${answeredCount}</strong> answered</span>
        </div>
      </div>

      <div style="display:flex; align-items:center; gap:10px; flex-shrink:0;">
        <span id="focus-warning-chip" class="badge badge-medium" style="display:${tabSwitches > 0 ? "inline-flex" : "none"};">
          Focus switches: ${tabSwitches}
        </span>
        <div class="timer-badge" id="timer-display">
          ${Icons.clock}
          <span id="timer-text">--:--</span>
        </div>
        <button type="button" class="btn btn-secondary btn-sm" data-theme-toggle onclick="Theme.toggle()" style="padding:6px 10px;"></button>
      </div>
    </header>

    <div class="quiz-progress-track">
      <div class="quiz-progress-fill" id="quiz-progress-fill" style="width:${progressPct}%;"></div>
    </div>

    <div class="quiz-runner-container">
      <div>
        <div class="quiz-question-box">
          <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; margin-bottom:16px; flex-wrap:wrap;">
            <span id="current-diff-badge" class="badge ${getDifficultyBadgeClass(q.difficulty)}">
              ${escapeHtml(q.difficulty)}
            </span>
            <button type="button" id="flag-btn" class="btn btn-sm ${isFlagged ? "btn-primary" : "btn-secondary"}" onclick="toggleFlagCurrent()">
              ${Icons.flag}
              <span>${isFlagged ? "Flagged for Review" : "Flag for Review"}</span>
            </button>
          </div>

          <div class="quiz-question-prompt" id="question-prompt-text">
            ${escapeHtml(q.question_text)}
          </div>

          <div class="quiz-options-list" id="options-mount">
            ${renderOptionsHtml(q)}
          </div>
        </div>

        <div class="quiz-footer-nav">
          <button type="button" class="btn btn-secondary" id="prev-btn" onclick="prevQuestion()" ${currentIndex === 0 ? "disabled" : ""}>
            ${Icons.arrowLeft} Previous
          </button>

          <div style="font-size:12px; color:var(--text-muted);">
            Keys: <span class="mono">1-4</span> select · <span class="mono">←/→</span> move · <span class="mono">F</span> flag
          </div>

          <div style="display:flex; gap:10px;">
            <button type="button" class="btn btn-primary" id="next-btn" onclick="nextQuestion()" ${currentIndex === questions.length - 1 ? "disabled" : ""}>
              Next ${Icons.arrowRight}
            </button>
          </div>
        </div>
      </div>

      <aside class="question-nav-sidebar">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
          <span style="font-size:13px; font-weight:700; color:var(--text-main);">Question Navigator</span>
          <span class="mono" style="font-size:12px; color:var(--text-muted);" id="sidebar-flagged-count">${flaggedIds.size} flagged</span>
        </div>

        <div class="question-nav-palette" id="nav-palette">
          ${questions
            .map(
              (item, idx) => `
            <button type="button"
                    class="nav-dot ${userAnswers[item.id] ? "answered" : ""} ${flaggedIds.has(item.id) ? "flagged" : ""} ${idx === currentIndex ? "current" : ""}"
                    id="dot-${idx}"
                    onclick="jumpToQuestion(${idx})">
              ${idx + 1}
            </button>
          `
            )
            .join("")}
        </div>

        <div class="meta-line" style="font-size:11.5px; margin-bottom:14px;">
          <span>Blue: Answered</span>
          <span class="meta-sep">·</span>
          <span>Amber dot: Flagged</span>
        </div>

        <button type="button" class="btn btn-success" style="width:100%;" onclick="openSubmitModal()">
          Submit Assessment
        </button>
      </aside>
    </div>
  `;

  Theme.syncToggleButtons(document.documentElement.classList.contains("dark"));
  updateTimerDisplay();
  updateNavState();
}

function renderOptionsHtml(q) {
  const selectedChoice = userAnswers[q.id];

  return (q.options || [])
    .map((opt, idx) => {
      const isSelected = selectedChoice === opt;
      const letter = String.fromCharCode(65 + idx);

      return `
      <button type="button"
              class="quiz-option-choice ${isSelected ? "selected" : ""}"
              style="text-align:left; font-family:inherit; width:100%;"
              onclick="selectOptionIndex(${currentIndex}, ${idx})">
        <span class="choice-letter">${letter}</span>
        <span style="flex:1;">${escapeHtml(opt)}</span>
      </button>
    `;
    })
    .join("");
}

function selectOptionIndex(qIdx, optIdx) {
  const q = questions[qIdx];
  if (!q || !q.options || q.options[optIdx] === undefined) return;
  userAnswers[q.id] = q.options[optIdx];

  try {
    localStorage.setItem(`quiz_answers_${attemptId}`, JSON.stringify(userAnswers));
  } catch {}

  const optionsMount = document.getElementById("options-mount");
  if (optionsMount) optionsMount.innerHTML = renderOptionsHtml(q);

  const dot = document.getElementById(`dot-${qIdx}`);
  if (dot) dot.classList.add("answered");

  const answeredCount = Object.keys(userAnswers).length;
  const pct = questions.length > 0 ? Math.round((answeredCount / questions.length) * 100) : 0;
  const fillEl = document.getElementById("quiz-progress-fill");
  const labelEl = document.getElementById("answered-progress-label");
  if (fillEl) fillEl.style.width = `${pct}%`;
  if (labelEl) labelEl.textContent = answeredCount;
}

function toggleFlagCurrent() {
  const q = questions[currentIndex];
  if (!q) return;

  if (flaggedIds.has(q.id)) flaggedIds.delete(q.id);
  else flaggedIds.add(q.id);

  try {
    localStorage.setItem(`quiz_flags_${attemptId}`, JSON.stringify(Array.from(flaggedIds)));
  } catch {}

  const dot = document.getElementById(`dot-${currentIndex}`);
  if (dot) dot.classList.toggle("flagged", flaggedIds.has(q.id));

  const flagBtn = document.getElementById("flag-btn");
  if (flagBtn) {
    const active = flaggedIds.has(q.id);
    flagBtn.className = `btn btn-sm ${active ? "btn-primary" : "btn-secondary"}`;
    flagBtn.innerHTML = `${Icons.flag}<span>${active ? "Flagged for Review" : "Flag for Review"}</span>`;
  }

  const flaggedEl = document.getElementById("sidebar-flagged-count");
  if (flaggedEl) flaggedEl.textContent = `${flaggedIds.size} flagged`;
}

function jumpToQuestion(index) {
  if (index < 0 || index >= questions.length) return;
  currentIndex = index;

  const q = questions[currentIndex];
  const isFlagged = flaggedIds.has(q.id);

  document.getElementById("current-q-index-display").textContent = currentIndex + 1;
  document.getElementById("question-prompt-text").textContent = q.question_text;
  document.getElementById("options-mount").innerHTML = renderOptionsHtml(q);

  const diffBadge = document.getElementById("current-diff-badge");
  if (diffBadge) {
    diffBadge.className = `badge ${getDifficultyBadgeClass(q.difficulty)}`;
    diffBadge.textContent = q.difficulty;
  }

  const flagBtn = document.getElementById("flag-btn");
  if (flagBtn) {
    flagBtn.className = `btn btn-sm ${isFlagged ? "btn-primary" : "btn-secondary"}`;
    flagBtn.innerHTML = `${Icons.flag}<span>${isFlagged ? "Flagged for Review" : "Flag for Review"}</span>`;
  }

  updateNavState();
}

function prevQuestion() {
  if (currentIndex > 0) jumpToQuestion(currentIndex - 1);
}

function nextQuestion() {
  if (currentIndex < questions.length - 1) jumpToQuestion(currentIndex + 1);
}

function updateNavState() {
  const prevBtn = document.getElementById("prev-btn");
  const nextBtn = document.getElementById("next-btn");
  if (prevBtn) prevBtn.disabled = currentIndex === 0;
  if (nextBtn) nextBtn.disabled = currentIndex === questions.length - 1;

  document.querySelectorAll(".nav-dot").forEach((d, idx) => {
    d.classList.toggle("current", idx === currentIndex);
  });
}

function startTimer() {
  if (timerInterval) clearInterval(timerInterval);
  timerInterval = setInterval(() => {
    remainingSeconds -= 1;
    updateTimerDisplay();

    if (remainingSeconds <= 0) {
      clearInterval(timerInterval);
      showToast("Time expired. Submitting your answers...", "warning");
      submitQuizFinal();
    }
  }, 1000);
}

function updateTimerDisplay() {
  const textEl = document.getElementById("timer-text");
  const badgeEl = document.getElementById("timer-display");
  if (!textEl) return;

  const mins = Math.floor(Math.max(0, remainingSeconds) / 60);
  const secs = Math.max(0, remainingSeconds) % 60;
  textEl.textContent = `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;

  if (remainingSeconds < 120 && badgeEl) {
    badgeEl.classList.add("warning");
  }
}

function setupQuizControls() {
  // Keyboard navigation & option selection
  document.addEventListener("keydown", (e) => {
    if (isSubmitted || !questions.length) return;
    if (document.querySelector(".modal-overlay.active")) return;
    const tag = (e.target?.tagName || "").toLowerCase();
    if (tag === "input" || tag === "textarea") return;

    const key = e.key.toLowerCase();
    if (key === "arrowright") {
      e.preventDefault();
      nextQuestion();
    } else if (key === "arrowleft") {
      e.preventDefault();
      prevQuestion();
    } else if (key === "f") {
      e.preventDefault();
      toggleFlagCurrent();
    } else if (["1", "2", "3", "4"].includes(key)) {
      selectOptionIndex(currentIndex, parseInt(key, 10) - 1);
    } else if (["a", "b", "c", "d"].includes(key)) {
      selectOptionIndex(currentIndex, key.charCodeAt(0) - 97);
    }
  });

  // Tab focus monitor during active exam
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && !isSubmitted && attemptId) {
      tabSwitches += 1;
      const chip = document.getElementById("focus-warning-chip");
      if (chip) {
        chip.style.display = "inline-flex";
        chip.textContent = `Focus switches: ${tabSwitches}`;
      }
      showToast("Focus switched away from assessment window.", "warning");
    }
  });
}

function openSubmitModal() {
  const answeredCount = Object.keys(userAnswers).length;
  const unansweredCount = questions.length - answeredCount;

  document.getElementById("modal-answered-count").textContent = answeredCount;
  document.getElementById("modal-unanswered-count").textContent = unansweredCount;
  const flaggedEl = document.getElementById("modal-flagged-count");
  if (flaggedEl) flaggedEl.textContent = flaggedIds.size;

  openModal("submit-confirm-modal");
}

async function submitQuizFinal() {
  isSubmitted = true;
  closeModal("submit-confirm-modal");
  clearInterval(timerInterval);

  const container = document.getElementById("quiz-app-mount");
  container.innerHTML = `
    <div style="text-align:center; padding: 80px 20px;">
      <span class="spinner" style="width:36px; height:36px;"></span>
      <h3 style="margin-top:16px; font-weight:700;">Evaluating Your Answers...</h3>
      <p style="color:var(--text-muted); font-size:14px; margin-top:6px;">Grading against verified question key.</p>
    </div>
  `;

  try {
    const res = await fetch(`${API_BASE}/api/quizzes/submit`, {
      method: "POST",
      headers: { ...Auth.getHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ attemptId, answers: userAnswers }),
    });
    const data = await res.json();

    if (data.success) {
      try {
        localStorage.removeItem(`quiz_answers_${attemptId}`);
        localStorage.removeItem(`quiz_flags_${attemptId}`);
      } catch {}
      window.location.href = `results.html?attemptId=${encodeURIComponent(attemptId)}`;
    } else {
      isSubmitted = false;
      showToast(data.message || "Submission failed.", "error");
    }
  } catch (err) {
    isSubmitted = false;
    showToast("Submission error: " + err.message, "error");
  }
}

function getDifficultyBadgeClass(diff) {
  if (diff === "Easy") return "badge-easy";
  if (diff === "Medium") return "badge-medium";
  return "badge-hard";
}
