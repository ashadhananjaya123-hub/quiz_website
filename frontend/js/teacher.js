// Teacher Dashboard Logic - AI Quiz Studio
// Question Management, PDF & Topic AI Generation, Duplicate Detection, Quiz Wizard, Printable Exams & Analytics

// Global State
let currentQuestions = [];
let currentMaterials = [];
let currentFolders = [];
let activeFolderFilter = "all";
let teacherQuizzesCache = [];
let editingQuestionId = null;
let editingSource = "bank"; // 'bank' or 'generated'

// Generated Review State
let generatedQuestions = [];
let latestBatchQuestions = [];
let genViewScope = "all"; // 'all' | 'latest' | 'folder' | 'file'
let genSelectedFileId = "";
let genSelectedIds = new Set();

// Question Bank Pagination & Selection State
let qbPage = 1;
let qbPageSize = 20;
let qbTotal = 0;
let qbSelectedIds = new Set();

// Printable Exam Cache
let printExamData = null;

// Confirmation Modal Callback
let pendingConfirmAction = null;

// Quiz Creation Wizard State
const wizardState = {
  currentStep: 1,
  title: "",
  description: "",
  duration: 15,
  totalQuestions: 10,
  isPublished: true,
  strategy: "manual", // 'manual', 'random', 'hybrid'
  selectedManualIds: new Set(),
  materialScope: "all",
  poolCounts: { easy: 0, medium: 0, hard: 0, total: 0 },
  easyCount: 4,
  mediumCount: 4,
  hardCount: 2,
  previewQuestions: [],
};

let wizBrowseScope = { type: "all", value: "all" };

// ====================================================================
// INITIALIZATION
// ====================================================================
document.addEventListener("DOMContentLoaded", () => {
  if (!Auth.protectPage("teacher")) return;

  setupNavigation();
  loadDashboardData();
  setupUploadForm();
  setupTopicGenerateForm();
  loadFolders();
  loadMaterialsList();
  restoreGeneratedReviewSession();
  setupQuestionBankFilters();
  setupEditQuestionModal();
  setupCreateQuestionModal();
  setupAIGenerateModal();
  setupAskDataForm();
  setupSimilarSearchModal();
  setupImproveQuestionModal();
  setupConfirmModal();
  setupQuizWizard();
  loadTeacherQuizzesList();
});

// Sidebar Tab Navigation
function setupNavigation() {
  const navItems = document.querySelectorAll(".sidebar-nav .nav-item[data-section]");
  navItems.forEach((item) => {
    item.addEventListener("click", (e) => {
      e.preventDefault();
      const targetSection = item.getAttribute("data-section");
      switchTeacherSection(targetSection);
    });
  });
}

function switchTeacherSection(targetSection) {
  const navItems = document.querySelectorAll(".sidebar-nav .nav-item[data-section]");
  const headingEl = document.getElementById("page-heading");

  navItems.forEach((n) => {
    const isMatch = n.getAttribute("data-section") === targetSection;
    n.classList.toggle("active", isMatch);
    if (isMatch && headingEl) {
      headingEl.textContent = n.getAttribute("data-heading") || "Teacher Portal";
    }
  });

  document.querySelectorAll(".tab-section").forEach((sec) => (sec.style.display = "none"));
  const activeSec = document.getElementById(targetSection);
  if (activeSec) activeSec.style.display = "block";

  if (targetSection === "dashboard-section") loadDashboardData();
  if (targetSection === "upload-section") {
    loadFolders();
    loadMaterialsList();
    loadGeneratedQuestionsByScope();
  }
  if (targetSection === "questions-section") {
    loadFolders().then(() => {
      loadMaterialFilterOptions();
      loadTopicFilterOptions();
      loadQuestions();
      loadQBStats();
    });
  }
  if (targetSection === "create-quiz-section") {
    loadFolders();
    loadMaterialsList().then(() => initWizardData());
    loadTeacherQuizzesList();
  }
  if (targetSection === "analytics-section") {
    loadTeacherAnalytics();
  }
}

// Confirmation Modal Helper (Replaces native window.confirm)
function setupConfirmModal() {
  const okBtn = document.getElementById("confirm-modal-ok");
  if (okBtn) {
    okBtn.addEventListener("click", async () => {
      closeModal("confirm-modal");
      if (typeof pendingConfirmAction === "function") {
        const fn = pendingConfirmAction;
        pendingConfirmAction = null;
        await fn();
      }
    });
  }
}

function confirmAction(title, message, onConfirm) {
  const titleEl = document.getElementById("confirm-modal-title");
  const msgEl = document.getElementById("confirm-modal-message");
  if (titleEl) titleEl.textContent = title;
  if (msgEl) msgEl.textContent = message;
  pendingConfirmAction = onConfirm;
  openModal("confirm-modal");
}

// ====================================================================
// 1. DASHBOARD OVERVIEW & ANALYTICS
// ====================================================================
async function loadDashboardData() {
  try {
    const res = await fetch(`${API_BASE}/api/analytics/teacher`, {
      headers: Auth.getHeaders(),
    });
    const data = await res.json();

    if (data.success && data.summary) {
      document.getElementById("stat-total-quizzes").textContent = data.summary.totalQuizzes;
      document.getElementById("stat-total-questions").textContent = data.summary.totalQuestions;
      document.getElementById("stat-total-students").textContent = data.summary.totalStudents;
      document.getElementById("stat-avg-score").textContent = `${data.summary.averageScorePercentage}%`;

      renderRecentActivity(data.recentActivity || []);
      renderAnalyticsOverview(data);
    }
  } catch (err) {
    console.error("Dashboard data error:", err);
  }
}

function renderRecentActivity(activities) {
  const tbody = document.getElementById("recent-activity-tbody");
  if (!tbody) return;

  if (activities.length === 0) {
    tbody.innerHTML = `<tr><td colspan="5" style="text-align:center; color:var(--text-muted); padding: 24px;">No student quiz attempts recorded yet.</td></tr>`;
    return;
  }

  tbody.innerHTML = activities
    .map(
      (a) => `
    <tr>
      <td style="font-weight: 600;">${escapeHtml(a.studentName)}</td>
      <td>${escapeHtml(a.quizTitle)}</td>
      <td><span class="badge ${a.percentage >= 50 ? "badge-approved" : "badge-rejected"}">${a.score}/${a.total} (${a.percentage}%)</span></td>
      <td><span class="badge ${a.status === "completed" ? "badge-approved" : "badge-pending"}">${escapeHtml(a.status)}</span></td>
      <td>${escapeHtml(formatDate(a.date))}</td>
    </tr>
  `
    )
    .join("");
}

function renderAnalyticsOverview(data) {
  const bucketsEl = document.getElementById("analytics-score-buckets");
  const diffEl = document.getElementById("analytics-difficulty-mix");
  const perfTbody = document.getElementById("analytics-quiz-perf-tbody");
  const selectEl = document.getElementById("analytics-quiz-select");

  if (bucketsEl) {
    const buckets = data.scoreBuckets || { "0-49": 0, "50-69": 0, "70-89": 0, "90-100": 0 };
    const totalCompleted = Object.values(buckets).reduce((s, n) => s + n, 0);
    const rows = [
      { label: "90% - 100%", key: "90-100", cls: "success" },
      { label: "70% - 89%", key: "70-89", cls: "" },
      { label: "50% - 69%", key: "50-69", cls: "warning" },
      { label: "0% - 49%", key: "0-49", cls: "danger" },
    ];

    bucketsEl.innerHTML = rows
      .map((r) => {
        const count = buckets[r.key] || 0;
        const pct = totalCompleted > 0 ? Math.round((count / totalCompleted) * 100) : 0;
        return `
          <div class="bar-chart-row">
            <span style="font-weight: 600; color: var(--text-secondary);">${r.label}</span>
            <div class="bar-track"><div class="bar-fill ${r.cls}" style="width: ${pct}%;"></div></div>
            <span class="mono" style="text-align: right; color: var(--text-muted);">${count} (${pct}%)</span>
          </div>
        `;
      })
      .join("");
  }

  if (diffEl) {
    const mix = data.difficultyBreakdown || { Easy: 0, Medium: 0, Hard: 0 };
    const total = (mix.Easy || 0) + (mix.Medium || 0) + (mix.Hard || 0);
    const tiers = [
      { label: "Easy", val: mix.Easy || 0, cls: "success" },
      { label: "Medium", val: mix.Medium || 0, cls: "warning" },
      { label: "Hard", val: mix.Hard || 0, cls: "danger" },
    ];

    diffEl.innerHTML = tiers
      .map((t) => {
        const pct = total > 0 ? Math.round((t.val / total) * 100) : 0;
        return `
          <div class="bar-chart-row">
            <span style="font-weight: 600; color: var(--text-secondary);">${t.label}</span>
            <div class="bar-track"><div class="bar-fill ${t.cls}" style="width: ${pct}%;"></div></div>
            <span class="mono" style="text-align: right; color: var(--text-muted);">${t.val} (${pct}%)</span>
          </div>
        `;
      })
      .join("");
  }

  const quizPerf = data.quizPerformance || [];

  if (selectEl) {
    const prev = selectEl.value;
    selectEl.innerHTML =
      `<option value="">Select a quiz...</option>` +
      quizPerf.map((qp) => `<option value="${escapeHtml(qp.quizId)}">${escapeHtml(qp.title)}</option>`).join("");
    if (prev && quizPerf.some((qp) => qp.quizId === prev)) {
      selectEl.value = prev;
    } else if (quizPerf.length > 0) {
      selectEl.value = quizPerf[0].quizId;
    }
  }

  const itemQuizSelect = document.getElementById("item-analysis-quiz-filter");
  if (itemQuizSelect) {
    const prevItemQuiz = itemQuizSelect.value || "all";
    itemQuizSelect.innerHTML =
      `<option value="all">All Quizzes</option>` +
      quizPerf.map((qp) => `<option value="${escapeHtml(qp.quizId)}">${escapeHtml(qp.title)}</option>`).join("");
    itemQuizSelect.value = prevItemQuiz !== "all" && quizPerf.some((qp) => qp.quizId === prevItemQuiz) ? prevItemQuiz : "all";
  }

  if (perfTbody) {
    if (quizPerf.length === 0) {
      perfTbody.innerHTML = `<tr><td colspan="5" style="text-align:center; color:var(--text-muted); padding:24px;">No quizzes created yet.</td></tr>`;
      return;
    }

    perfTbody.innerHTML = quizPerf
      .map(
        (qp) => `
      <tr>
        <td style="font-weight: 600;">${escapeHtml(qp.title)}</td>
        <td class="mono">${qp.completedCount}</td>
        <td>
          <div style="display: flex; align-items: center; gap: 8px;">
            <div class="bar-track" style="width: 90px;"><div class="bar-fill ${qp.averageScore >= 70 ? "success" : qp.averageScore >= 50 ? "warning" : "danger"}" style="width: ${qp.averageScore}%;"></div></div>
            <span class="mono">${qp.averageScore}%</span>
          </div>
        </td>
        <td class="mono">${qp.passRate}%</td>
        <td>
          <div style="display: flex; gap: 6px;">
            <button type="button" class="btn btn-secondary btn-sm" onclick="viewQuizDeepAnalytics('${escapeHtml(qp.quizId)}')">Inspect</button>
            <button type="button" class="btn btn-secondary btn-sm" onclick="exportQuizCsvById('${escapeHtml(qp.quizId)}')">CSV</button>
          </div>
        </td>
      </tr>
    `
      )
      .join("");
  }
}

async function loadTeacherAnalytics() {
  await loadDashboardData();
  loadAiUsageQuota();
  loadTopicAnalytics();
  loadItemAnalysisTable();
}

function inspectSelectedQuizAnalytics() {
  const quizId = document.getElementById("analytics-quiz-select")?.value;
  if (!quizId) {
    showToast("Please select a quiz first.", "warning");
    return;
  }
  viewQuizDeepAnalytics(quizId);
}

function exportSelectedQuizCsv() {
  const quizId = document.getElementById("analytics-quiz-select")?.value;
  if (!quizId) {
    showToast("Please select a quiz to export.", "warning");
    return;
  }
  exportQuizCsvById(quizId);
}

async function exportQuizCsvById(quizId) {
  try {
    const res = await fetch(`${API_BASE}/api/analytics/teacher/quiz/${quizId}/csv`, {
      headers: Auth.getHeaders(),
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      showToast(errData.message || "Failed to export CSV.", "error");
      return;
    }

    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const disposition = res.headers.get("Content-Disposition") || "";
    const match = disposition.match(/filename="([^"]+)"/);
    a.href = url;
    a.download = match ? match[1] : `quiz-${quizId}-grades.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast("Gradebook CSV downloaded.", "success");
  } catch (err) {
    showToast("CSV export error: " + err.message, "error");
  }
}

// ====================================================================
// 2. INGESTION: SUBJECT FOLDERS, MULTI-FILE PDF UPLOAD & TOPIC NOTES
// ====================================================================
function switchIngestMode(mode) {
  const pdfBtn = document.getElementById("mode-btn-pdf");
  const topicBtn = document.getElementById("mode-btn-topic");
  const pdfForm = document.getElementById("pdf-upload-form");
  const topicForm = document.getElementById("topic-generate-form");

  if (pdfBtn) pdfBtn.classList.toggle("active", mode === "pdf");
  if (topicBtn) topicBtn.classList.toggle("active", mode === "topic");
  if (pdfForm) pdfForm.style.display = mode === "pdf" ? "block" : "none";
  if (topicForm) topicForm.style.display = mode === "topic" ? "block" : "none";
}

async function loadFolders() {
  try {
    const res = await fetch(`${API_BASE}/api/materials/folders`, { headers: Auth.getHeaders() });
    const data = await res.json();
    if (data.success && Array.isArray(data.folders)) {
      currentFolders = data.folders;
    } else {
      currentFolders = [{ name: "General", fileCount: 0, questionCount: 0, approvedCount: 0 }];
    }
    renderFolderBar();
    syncFolderDropdowns();
    renderMaterialsList();
    renderWizardFolderTree();
    renderWizardPoolMaterials();
  } catch (err) {
    console.error("Folders load error:", err);
  }
}

function renderFolderBar() {
  const bar = document.getElementById("active-folder-bar");
  if (!bar) return;

  const totalFiles = currentMaterials.length || currentFolders.reduce((s, f) => s + (f.fileCount || 0), 0);
  const chips = [
    `<button type="button" class="folder-chip ${activeFolderFilter === "all" ? "active" : ""}" onclick="selectActiveFolder('all')">
      ${Icons.folder}
      <span>All Subjects</span>
      <span class="folder-chip-count">(${totalFiles})</span>
    </button>`,
  ];

  currentFolders.forEach((f) => {
    const isActive = activeFolderFilter === f.name;
    chips.push(`
      <button type="button" class="folder-chip ${isActive ? "active" : ""}" onclick="selectActiveFolder('${escapeHtml(f.name).replace(/'/g, "\\'")}')">
        ${Icons.folder}
        <span>${escapeHtml(f.name)}</span>
        <span class="folder-chip-count">(${f.fileCount || 0})</span>
      </button>
    `);
  });

  bar.innerHTML = chips.join("");
}

function syncFolderDropdowns() {
  const names = currentFolders.map((f) => f.name);
  if (!names.includes("General")) names.unshift("General");

  ["upload-folder-select", "topic-folder-select"].forEach((id) => {
    const sel = document.getElementById(id);
    if (!sel) return;
    const prev = sel.value;
    sel.innerHTML = names.map((n) => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join("");
    if (activeFolderFilter !== "all" && names.includes(activeFolderFilter)) {
      sel.value = activeFolderFilter;
    } else if (prev && names.includes(prev)) {
      sel.value = prev;
    } else {
      sel.value = "General";
    }
  });
}

function selectActiveFolder(folderName) {
  activeFolderFilter = folderName || "all";
  renderFolderBar();
  syncFolderDropdowns();
  renderMaterialsList();

  const subtitle = document.getElementById("materials-folder-subtitle");
  if (subtitle) {
    subtitle.textContent =
      activeFolderFilter === "all"
        ? "Showing files in All Subjects"
        : `Showing files inside "${activeFolderFilter}"`;
  }

  if (genViewScope === "folder") {
    loadGeneratedQuestionsByScope();
  }
}

async function handleCreateFolder() {
  const input = document.getElementById("new-folder-name");
  const name = input?.value.trim();
  if (!name) {
    showToast("Enter a subject folder name first.", "warning");
    return;
  }

  try {
    const res = await fetch(`${API_BASE}/api/materials/folders`, {
      method: "POST",
      headers: { ...Auth.getHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    const data = await res.json();
    if (data.success) {
      const folderName = typeof data.folder === "string" ? data.folder : data.folder?.name || name;
      if (input) input.value = "";
      showToast(`Folder "${folderName}" ready.`, "success");
      await loadFolders();
      selectActiveFolder(folderName);
    } else {
      showToast(data.message || "Could not create folder.", "error");
    }
  } catch (err) {
    showToast("Folder error: " + err.message, "error");
  }
}

function setupUploadForm() {
  const form = document.getElementById("pdf-upload-form");
  const fileInput = document.getElementById("pdf-file-input");
  const dropzone = document.getElementById("pdf-dropzone");
  const fileNameDisplay = document.getElementById("file-name-display");
  const uploadBtn = document.getElementById("upload-submit-btn");

  if (!form || !fileInput) return;

  const updateFileDisplay = () => {
    const files = Array.from(fileInput.files || []);
    if (files.length === 0) {
      fileNameDisplay.innerHTML = "";
      return;
    }

    const invalid = files.find((f) => !f.name.toLowerCase().endsWith(".pdf"));
    if (invalid) {
      showToast(`"${invalid.name}" is not a PDF file.`, "error");
      fileInput.value = "";
      fileNameDisplay.innerHTML = "";
      return;
    }

    fileNameDisplay.innerHTML = files
      .slice(0, 15)
      .map(
        (f) => `
      <span class="file-queue-item">
        ${Icons.file}
        <span>${escapeHtml(f.name)}</span>
        <span class="mono" style="color:var(--text-muted);">(${(f.size / (1024 * 1024)).toFixed(1)} MB)</span>
      </span>
    `
      )
      .join("");
  };

  fileInput.addEventListener("change", updateFileDisplay);

  if (dropzone) {
    dropzone.addEventListener("dragover", (e) => {
      e.preventDefault();
      dropzone.classList.add("dragover");
    });
    dropzone.addEventListener("dragleave", () => dropzone.classList.remove("dragover"));
    dropzone.addEventListener("drop", (e) => {
      e.preventDefault();
      dropzone.classList.remove("dragover");
      if (e.dataTransfer?.files?.length) {
        fileInput.files = e.dataTransfer.files;
        updateFileDisplay();
      }
    });
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const files = Array.from(fileInput.files || []);
    if (!files.length) {
      showToast("Please choose one or more PDF documents to upload.", "error");
      return;
    }

    const selectedFolder = document.getElementById("upload-folder-select")?.value || "General";
    const titlePrefix = document.getElementById("pdf-title-input")?.value.trim() || "";
    const questionCount = form.querySelector('select[name="questionCount"]')?.value || "10";
    const difficultyPreference = form.querySelector('select[name="difficultyPreference"]')?.value || "Balanced";
    const customInstructions = form.querySelector('textarea[name="customInstructions"]')?.value.trim() || "";
    const generateQuestions = form.querySelector('input[name="generateQuestions"]')?.checked ? "true" : "false";
    const autoApprove = form.querySelector('input[name="autoApprove"]')?.checked ? "true" : "false";

    const formData = new FormData();
    files.slice(0, 15).forEach((file) => formData.append("pdfs", file));
    formData.append("folder", selectedFolder);
    formData.append("title", titlePrefix);
    formData.append("questionCount", questionCount);
    formData.append("difficultyPreference", difficultyPreference);
    formData.append("customInstructions", customInstructions);
    formData.append("generateQuestions", generateQuestions);
    formData.append("autoApprove", autoApprove);

    uploadBtn.disabled = true;
    uploadBtn.innerHTML = `<span class="spinner"></span> Processing ${files.length} file(s)...`;

    try {
      const res = await fetch(`${API_BASE}/api/materials/upload-batch`, {
        method: "POST",
        headers: Auth.getHeaders(),
        body: formData,
      });
      const data = await res.json();

      if (data.success) {
        showToast(
          data.message ||
            `Uploaded ${data.uploadedCount || files.length} file(s) and generated ${data.generatedQuestionsCount || 0} MCQs.`,
          "success"
        );
        if (document.getElementById("pdf-title-input")) document.getElementById("pdf-title-input").value = "";
        fileInput.value = "";
        fileNameDisplay.innerHTML = "";

        await loadFolders();
        await loadMaterialsList();
        loadQBStats();

        if (data.questions && data.questions.length > 0) {
          latestBatchQuestions = data.questions;
          generatedQuestions = data.questions;
          genViewScope = "latest";
          const scopeEl = document.getElementById("gen-view-scope");
          if (scopeEl) scopeEl.value = "latest";
          const fileFilterEl = document.getElementById("gen-file-filter");
          if (fileFilterEl) fileFilterEl.style.display = "none";

          genSelectedIds.clear();
          saveGeneratedReviewSession();
          renderGeneratedQuestionsReview();
          document.getElementById("generated-review-card")?.scrollIntoView({ behavior: "smooth" });
        } else {
          loadGeneratedQuestionsByScope();
        }
      } else {
        showToast(data.message || "Failed to upload PDF(s).", "error");
      }
    } catch (err) {
      showToast("Server error during upload: " + err.message, "error");
    } finally {
      uploadBtn.disabled = false;
      uploadBtn.textContent = "Upload & Generate MCQs";
    }
  });

  const genSelectAll = document.getElementById("gen-select-all");
  if (genSelectAll) {
    genSelectAll.addEventListener("change", (e) => {
      const checked = e.target.checked;
      const visible = getVisibleGeneratedQuestions();
      if (checked) visible.forEach((q) => genSelectedIds.add(q.id));
      else visible.forEach((q) => genSelectedIds.delete(q.id));
      renderGeneratedQuestionsReview();
    });
  }
}

function setupTopicGenerateForm() {
  const form = document.getElementById("topic-generate-form");
  const btn = document.getElementById("topic-submit-btn");
  if (!form) return;

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const folder = document.getElementById("topic-folder-select")?.value || "General";
    const topic = document.getElementById("topic-title").value.trim();
    const content = document.getElementById("topic-content").value.trim();
    const count = parseInt(document.getElementById("topic-count").value, 10) || 5;
    const difficultyPreference = document.getElementById("topic-difficulty").value;
    const customInstructions = document.getElementById("topic-instructions").value.trim();
    const autoApprove = document.getElementById("topic-auto-approve").checked;

    if (!topic && !content) {
      showToast("Please enter a topic title or paste study notes.", "warning");
      return;
    }

    btn.disabled = true;
    btn.innerHTML = `<span class="spinner"></span> Generating MCQs...`;

    try {
      const res = await fetch(`${API_BASE}/api/questions/generate-topic`, {
        method: "POST",
        headers: { ...Auth.getHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({
          folder,
          topic,
          content,
          count,
          difficultyPreference,
          customInstructions,
          autoApprove,
        }),
      });
      const data = await res.json();

      if (data.success && data.questions) {
        showToast(data.message || `Generated ${data.questions.length} questions.`, "success");
        document.getElementById("topic-title").value = "";
        document.getElementById("topic-content").value = "";
        document.getElementById("topic-instructions").value = "";
        await loadFolders();
        await loadMaterialsList();
        loadQBStats();

        latestBatchQuestions = data.questions;
        generatedQuestions = data.questions;
        genViewScope = "latest";
        const scopeEl = document.getElementById("gen-view-scope");
        if (scopeEl) scopeEl.value = "latest";
        const fileFilterEl = document.getElementById("gen-file-filter");
        if (fileFilterEl) fileFilterEl.style.display = "none";

        genSelectedIds.clear();
        saveGeneratedReviewSession();
        renderGeneratedQuestionsReview();
        document.getElementById("generated-review-card")?.scrollIntoView({ behavior: "smooth" });
      } else {
        showToast(data.message || "Topic generation failed.", "error");
      }
    } catch (err) {
      showToast("Generation error: " + err.message, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = "Generate MCQs from Notes";
    }
  });
}

function saveGeneratedReviewSession() {
  try {
    sessionStorage.setItem("teacher_generated_questions", JSON.stringify(latestBatchQuestions));
  } catch {}
}

function restoreGeneratedReviewSession() {
  try {
    const saved = sessionStorage.getItem("teacher_generated_questions");
    if (saved) {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed) && parsed.length > 0) {
        latestBatchQuestions = parsed;
      }
    }
  } catch {}

  const scopeEl = document.getElementById("gen-view-scope");
  if (latestBatchQuestions.length > 0) {
    genViewScope = "latest";
    generatedQuestions = [...latestBatchQuestions];
    if (scopeEl) scopeEl.value = "latest";
    renderGeneratedQuestionsReview();
  } else {
    genViewScope = "all";
    if (scopeEl) scopeEl.value = "all";
    loadGeneratedQuestionsByScope();
  }
}

function handleGenScopeChange() {
  const scopeEl = document.getElementById("gen-view-scope");
  const fileFilterEl = document.getElementById("gen-file-filter");
  genViewScope = scopeEl?.value || "all";

  if (fileFilterEl) {
    fileFilterEl.style.display = genViewScope === "file" ? "inline-block" : "none";
    if (genViewScope === "file" && !fileFilterEl.value && currentMaterials.length > 0) {
      fileFilterEl.value = currentMaterials[0].id;
    }
  }
  loadGeneratedQuestionsByScope();
}

async function loadGeneratedQuestionsByScope() {
  const container = document.getElementById("generated-questions-list");
  if (!container) return;

  if (genViewScope === "latest") {
    generatedQuestions = [...latestBatchQuestions];
    renderGeneratedQuestionsReview();
    return;
  }

  try {
    const base = API_BASE || window.location.origin;
    const url = new URL(`${base}/api/questions`, window.location.origin);
    url.searchParams.append("limit", "500");

    if (genViewScope === "folder" && activeFolderFilter !== "all") {
      url.searchParams.append("folder", activeFolderFilter);
    } else if (genViewScope === "file") {
      const fid = document.getElementById("gen-file-filter")?.value || genSelectedFileId;
      if (!fid) {
        generatedQuestions = [];
        renderGeneratedQuestionsReview();
        return;
      }
      url.searchParams.append("materialId", fid);
    }

    const res = await fetch(url, { headers: Auth.getHeaders() });
    const data = await res.json();
    if (data.success) {
      generatedQuestions = data.questions || [];
      renderGeneratedQuestionsReview();
    }
  } catch (err) {
    console.error("Review questions load error:", err);
  }
}

function viewFileQuestionsInReview(materialId) {
  genViewScope = "file";
  genSelectedFileId = materialId;
  const scopeEl = document.getElementById("gen-view-scope");
  const fileFilterEl = document.getElementById("gen-file-filter");
  if (scopeEl) scopeEl.value = "file";
  if (fileFilterEl) {
    fileFilterEl.style.display = "inline-block";
    fileFilterEl.value = materialId;
  }
  loadGeneratedQuestionsByScope().then(() => {
    document.getElementById("generated-review-card")?.scrollIntoView({ behavior: "smooth" });
  });
}

function getVisibleGeneratedQuestions() {
  const statusFilter = document.getElementById("gen-status-filter")?.value || "all";
  if (statusFilter === "all") return generatedQuestions;
  return generatedQuestions.filter((q) => q.status === statusFilter);
}

function renderGeneratedQuestionsReview() {
  const container = document.getElementById("generated-questions-list");
  if (!container) return;

  const visibleQuestions = getVisibleGeneratedQuestions();
  const total = visibleQuestions.length;
  const approved = generatedQuestions.filter((q) => q.status === "approved").length;
  const pending = generatedQuestions.filter((q) => q.status === "pending").length;
  const rejected = generatedQuestions.filter((q) => q.status === "rejected").length;

  document.getElementById("gen-stat-total").textContent = total;
  document.getElementById("gen-stat-approved").textContent = approved;
  document.getElementById("gen-stat-pending").textContent = pending;
  document.getElementById("gen-stat-rejected").textContent = rejected;

  if (total === 0) {
    container.innerHTML = `
      <div style="text-align: center; padding: 28px; color: var(--text-muted); background: var(--bg-subtle); border-radius: var(--radius-sm);">
        No generated questions match this view. Upload PDFs, generate from notes, or switch the scope filter above.
      </div>`;
    updateGenSelectedCount();
    return;
  }

  container.innerHTML = visibleQuestions
    .map((q, idx) => {
      const diffClass =
        q.difficulty === "Easy" ? "badge-easy" : q.difficulty === "Medium" ? "badge-medium" : "badge-hard";
      const statusClass =
        q.status === "approved" ? "badge-approved" : q.status === "rejected" ? "badge-rejected" : "badge-pending";
      const isChecked = genSelectedIds.has(q.id);
      const folderLabel = q.study_materials?.folder || "";
      const sourceLabel = q.study_materials?.title || "";
      const bloomLabel = q.bloom_level || "";
      const topicsLabel = Array.isArray(q.topics) && q.topics.length > 0 ? q.topics.join(", ") : "";
      const maxSim = q.max_similarity ? Number(q.max_similarity) : 0;
      const isSimFlagged = Boolean(q.isPotentialDuplicate) || maxSim > 0.85;
      const simPct = Math.round(maxSim * 100);

      return `
      <div class="review-card ${isChecked ? "selected" : ""}" id="gen-card-${escapeHtml(q.id)}">
        <div class="review-card-top">
          <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap;">
            <input type="checkbox" name="gen-q-check" value="${escapeHtml(q.id)}" ${isChecked ? "checked" : ""} onchange="toggleGenQuestionSelect('${escapeHtml(q.id)}', this.checked)" style="width: 16px; height: 16px;" />
            <span class="review-card-qnum">Question ${idx + 1}</span>
            <span class="badge ${diffClass}">${escapeHtml(q.difficulty)}</span>
            <span class="badge ${statusClass}">${escapeHtml(q.status)}</span>
            ${bloomLabel ? `<span class="badge badge-pending">${escapeHtml(bloomLabel)}</span>` : ""}
          </div>
          <div class="meta-line">
            ${folderLabel ? `<span>${escapeHtml(folderLabel)}</span>` : ""}
            ${folderLabel && sourceLabel ? `<span class="meta-sep">/</span>` : ""}
            ${sourceLabel ? `<span>${escapeHtml(sourceLabel)}</span>` : ""}
            ${topicsLabel ? `<span class="meta-sep">·</span><span>${escapeHtml(topicsLabel)}</span>` : ""}
          </div>
        </div>

        ${
          isSimFlagged
            ? `<div class="similarity-alert-strip">
                <span><strong>Potential Duplicate (${simPct || ">85"}% cosine match):</strong> Similar question already exists in your Question Bank.</span>
                <button type="button" class="btn btn-secondary btn-sm" onclick="openSimilarSearchForQuestion('${escapeHtml(q.id)}')">Inspect Similar</button>
              </div>`
            : ""
        }

        <div class="question-text">${escapeHtml(q.question_text)}</div>

        <div class="question-options-grid">
          ${(q.options || [])
            .map((opt, optIdx) => {
              const isCorrect = String(opt).trim() === String(q.correct_answer || "").trim();
              const letter = String.fromCharCode(65 + optIdx);
              return `
                <div class="option-pill ${isCorrect ? "correct" : ""}">
                  <strong class="mono">${letter}.</strong>
                  <span style="flex:1;">${escapeHtml(opt)}</span>
                  ${isCorrect ? Icons.check : ""}
                </div>
              `;
            })
            .join("")}
        </div>

        <div class="explanation-box">
          <strong>Explanation:</strong> ${escapeHtml(q.explanation || "No explanation provided.")}
        </div>

        <div class="question-actions">
          ${
            q.status !== "approved"
              ? `<button type="button" class="btn btn-success btn-sm" onclick="setGeneratedQuestionStatus('${escapeHtml(q.id)}', 'approved')">${Icons.check} Approve</button>`
              : `<button type="button" class="btn btn-secondary btn-sm" onclick="setGeneratedQuestionStatus('${escapeHtml(q.id)}', 'pending')">Return to Pending</button>`
          }
          ${
            q.status !== "rejected"
              ? `<button type="button" class="btn btn-danger btn-sm" onclick="setGeneratedQuestionStatus('${escapeHtml(q.id)}', 'rejected')">${Icons.x} Reject</button>`
              : ""
          }
          <button type="button" class="btn btn-secondary btn-sm" onclick="openEditModal('${escapeHtml(q.id)}', 'generated')">${Icons.edit} Edit</button>
          <button type="button" class="btn btn-secondary btn-sm" onclick="openImproveModal('${escapeHtml(q.id)}', 'generated')">${Icons.sparkles} Improve</button>
          <button type="button" class="btn btn-secondary btn-sm" onclick="openSimilarSearchForQuestion('${escapeHtml(q.id)}')">Similar</button>
          <button type="button" class="btn btn-secondary btn-sm" onclick="regenerateSingleQuestion('${escapeHtml(q.id)}', '${escapeHtml(q.material_id || "")}')">${Icons.refresh} Regenerate</button>
          <button type="button" class="btn btn-ghost-danger btn-sm" onclick="deleteGeneratedQuestion('${escapeHtml(q.id)}')">${Icons.trash} Delete</button>
        </div>
      </div>
    `;
    })
    .join("");

  updateGenSelectedCount();
}

function toggleGenQuestionSelect(id, checked) {
  if (checked) genSelectedIds.add(id);
  else genSelectedIds.delete(id);
  document.getElementById(`gen-card-${id}`)?.classList.toggle("selected", checked);
  updateGenSelectedCount();
}

function updateGenSelectedCount() {
  const countSpan = document.getElementById("gen-selected-count");
  if (countSpan) countSpan.textContent = `(${genSelectedIds.size} selected)`;
  const selectAll = document.getElementById("gen-select-all");
  const visible = getVisibleGeneratedQuestions();
  if (selectAll) {
    selectAll.checked = visible.length > 0 && visible.every((q) => genSelectedIds.has(q.id));
  }
}

async function sendSelectedToQuizBuilder() {
  if (genSelectedIds.size === 0) {
    showToast("Select one or more questions first using the checkboxes.", "warning");
    return;
  }

  const selectedIds = Array.from(genSelectedIds);
  const toApprove = selectedIds.filter((id) => {
    const q = generatedQuestions.find((item) => item.id === id);
    return q && q.status !== "approved";
  });

  if (toApprove.length > 0) {
    try {
      const res = await fetch(`${API_BASE}/api/questions/bulk/status`, {
        method: "PATCH",
        headers: { ...Auth.getHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ question_ids: toApprove, status: "approved" }),
      });
      const data = await res.json();
      if (!data.success) {
        showToast(data.message || "Could not approve selected questions.", "error");
        return;
      }
      const approveSet = new Set(toApprove);
      generatedQuestions.forEach((q) => {
        if (approveSet.has(q.id)) q.status = "approved";
      });
      latestBatchQuestions.forEach((q) => {
        if (approveSet.has(q.id)) q.status = "approved";
      });
      saveGeneratedReviewSession();
    } catch (err) {
      showToast("Error preparing questions: " + err.message, "error");
      return;
    }
  }

  wizardState.selectedManualIds = new Set(selectedIds);
  wizardState.strategy = "manual";
  wizardState.totalQuestions = selectedIds.length;

  switchTeacherSection("create-quiz-section");
  await initWizardData();
  selectStrategy("manual");
  const totalInput = document.getElementById("wiz-total-q");
  if (totalInput) totalInput.value = selectedIds.length;
  autoDistributeFromManualSelection();
  renderWizardManualQuestions();

  const existingTitle = document.getElementById("wiz-title")?.value.trim();
  if (existingTitle) {
    goToWizardStep(2);
  } else {
    goToWizardStep(1);
    showToast(`${selectedIds.length} selected question(s) loaded into the Quiz Builder. Enter a Quiz Title to continue.`, "success");
  }
}

async function setGeneratedQuestionStatus(id, newStatus) {
  try {
    const res = await fetch(`${API_BASE}/api/questions/${id}/status`, {
      method: "PATCH",
      headers: { ...Auth.getHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ status: newStatus }),
    });
    const data = await res.json();
    if (data.success) {
      showToast(`Question marked as ${newStatus}.`, "success");
      const target = generatedQuestions.find((q) => q.id === id);
      if (target) target.status = newStatus;
      saveGeneratedReviewSession();
      renderGeneratedQuestionsReview();
      loadQBStats();
    } else {
      showToast(data.message || "Status update failed", "error");
    }
  } catch (err) {
    showToast("Status update failed: " + err.message, "error");
  }
}

function deleteGeneratedQuestion(id) {
  confirmAction("Delete Question", "Are you sure you want to delete this generated question?", async () => {
    try {
      const res = await fetch(`${API_BASE}/api/questions/${id}`, {
        method: "DELETE",
        headers: Auth.getHeaders(),
      });
      const data = await res.json();
      if (data.success) {
        showToast("Question deleted.", "success");
        generatedQuestions = generatedQuestions.filter((q) => q.id !== id);
        genSelectedIds.delete(id);
        saveGeneratedReviewSession();
        renderGeneratedQuestionsReview();
        loadQBStats();
      } else {
        showToast(data.message || "Delete failed", "error");
      }
    } catch (err) {
      showToast("Delete failed: " + err.message, "error");
    }
  });
}

async function regenerateSingleQuestion(oldQuestionId, materialId) {
  if (!materialId) {
    const oldQ = generatedQuestions.find((q) => q.id === oldQuestionId);
    materialId = oldQ?.material_id || "";
  }
  if (!materialId) {
    showToast("Cannot regenerate: no source material attached.", "error");
    return;
  }

  showToast("Regenerating question with AI...", "info");
  try {
    const res = await fetch(`${API_BASE}/api/questions/generate`, {
      method: "POST",
      headers: { ...Auth.getHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ materialId, count: 1 }),
    });
    const data = await res.json();
    if (data.success && data.questions?.length) {
      const newQ = data.questions[0];
      const idx = generatedQuestions.findIndex((q) => q.id === oldQuestionId);
      if (idx !== -1) {
        fetch(`${API_BASE}/api/questions/${oldQuestionId}`, {
          method: "DELETE",
          headers: Auth.getHeaders(),
        }).catch(() => {});
        generatedQuestions[idx] = newQ;
      } else {
        generatedQuestions.push(newQ);
      }
      saveGeneratedReviewSession();
      renderGeneratedQuestionsReview();
      loadQBStats();
      showToast("Question regenerated.", "success");
    } else {
      showToast(data.message || "Failed to regenerate question.", "error");
    }
  } catch (err) {
    showToast("Regeneration error: " + err.message, "error");
  }
}

async function handleGenBulkApprove() {
  if (genSelectedIds.size === 0) return showToast("Select at least one question to approve.", "warning");
  await performBulkQuestionStatus(Array.from(genSelectedIds), "approved", true);
}

async function handleGenBulkReject() {
  if (genSelectedIds.size === 0) return showToast("Select at least one question to reject.", "warning");
  await performBulkQuestionStatus(Array.from(genSelectedIds), "rejected", true);
}

function handleGenBulkDelete() {
  if (genSelectedIds.size === 0) return showToast("Select at least one question to delete.", "warning");
  confirmAction(
    "Delete Selected Questions",
    `Delete ${genSelectedIds.size} selected question(s) from the bank?`,
    async () => {
      try {
        const res = await fetch(`${API_BASE}/api/questions/bulk/delete`, {
          method: "POST",
          headers: { ...Auth.getHeaders(), "Content-Type": "application/json" },
          body: JSON.stringify({ question_ids: Array.from(genSelectedIds) }),
        });
        const data = await res.json();
        if (data.success) {
          showToast(`Deleted ${data.deletedCount} question(s).`, "success");
          const deletedSet = new Set(Array.from(genSelectedIds));
          generatedQuestions = generatedQuestions.filter((q) => !deletedSet.has(q.id));
          genSelectedIds.clear();
          saveGeneratedReviewSession();
          renderGeneratedQuestionsReview();
          loadQBStats();
        } else {
          showToast(data.message || "Bulk delete failed.", "error");
        }
      } catch (err) {
        showToast("Bulk delete error: " + err.message, "error");
      }
    }
  );
}

async function handleGenApproveAll() {
  const visible = getVisibleGeneratedQuestions();
  if (visible.length === 0) return;
  await performBulkQuestionStatus(
    visible.map((q) => q.id),
    "approved",
    true
  );
}

async function performBulkQuestionStatus(ids, newStatus, isGeneratedReview = false) {
  try {
    const res = await fetch(`${API_BASE}/api/questions/bulk/status`, {
      method: "PATCH",
      headers: { ...Auth.getHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ question_ids: ids, status: newStatus }),
    });
    const data = await res.json();
    if (data.success) {
      showToast(`Updated ${data.updatedCount} question(s) to ${newStatus}.`, "success");
      const idSet = new Set(ids);
      if (isGeneratedReview) {
        generatedQuestions.forEach((q) => {
          if (idSet.has(q.id)) q.status = newStatus;
        });
        latestBatchQuestions.forEach((q) => {
          if (idSet.has(q.id)) q.status = newStatus;
        });
        saveGeneratedReviewSession();
        renderGeneratedQuestionsReview();
      }
      loadQuestions();
      loadQBStats();
      loadFolders();
      loadMaterialsList();
    } else {
      showToast(data.message || "Bulk status update failed", "error");
    }
  } catch (err) {
    showToast("Bulk status error: " + err.message, "error");
  }
}

// Materials List with Folder Filtering & Sorting
async function loadMaterialsList() {
  const listContainer = document.getElementById("materials-list-container");
  const sortMode = document.getElementById("materials-sort-select")?.value || "newest";

  try {
    const res = await fetch(`${API_BASE}/api/materials?sort=${encodeURIComponent(sortMode)}`, {
      headers: Auth.getHeaders(),
    });
    const data = await res.json();

    currentMaterials = data.success && Array.isArray(data.materials) ? data.materials : [];
    loadMaterialFilterOptions();
    renderFolderBar();
    renderMaterialsList();
    renderWizardFolderTree();
    renderWizardPoolMaterials();
    if (!listContainer) return;
  } catch (err) {
    console.error("Materials load error:", err);
  }
}

function renderMaterialsList() {
  const listContainer = document.getElementById("materials-list-container");
  if (!listContainer) return;

  const sortMode = document.getElementById("materials-sort-select")?.value || "newest";
  const displayMaterials =
    activeFolderFilter === "all"
      ? currentMaterials
      : currentMaterials.filter((m) => (m.folder || "General") === activeFolderFilter);

  if (displayMaterials.length === 0) {
    listContainer.innerHTML = `<p style="color:var(--text-muted); padding: 12px 0;">No files in ${
      activeFolderFilter === "all" ? "your library yet" : `"${escapeHtml(activeFolderFilter)}" yet`
    }. Upload PDF(s) or generate from notes above.</p>`;
    return;
  }

  const folderNames = currentFolders.map((f) => f.name);
  if (!folderNames.includes("General")) folderNames.unshift("General");

  listContainer.innerHTML = displayMaterials
    .map((m, idx) => {
      const mFolder = m.folder || "General";
      const folderSelectOptions = folderNames
        .map(
          (fn) =>
            `<option value="${escapeHtml(fn)}" ${fn === mFolder ? "selected" : ""}>${escapeHtml(fn)}</option>`
        )
        .join("");

      const reorderControls =
        sortMode === "manual"
          ? `
            <button type="button" class="btn btn-secondary btn-sm" onclick="moveMaterialOrder('${escapeHtml(m.id)}', -1)" ${idx === 0 ? "disabled" : ""} title="Move up">${Icons.chevronUp}</button>
            <button type="button" class="btn btn-secondary btn-sm" onclick="moveMaterialOrder('${escapeHtml(m.id)}', 1)" ${idx === displayMaterials.length - 1 ? "disabled" : ""} title="Move down">${Icons.chevronDown}</button>
          `
          : "";

      return `
      <div class="material-row">
        <div style="min-width: 240px; flex: 1;">
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
            <span style="font-weight:600; font-size:14.5px; color:var(--text-main);">${escapeHtml(m.title)}</span>
            <span class="badge badge-pending" style="display:inline-flex; align-items:center; gap:4px;">${Icons.folder} ${escapeHtml(mFolder)}</span>
          </div>
          <div class="meta-line" style="margin-top:4px;">
            <span>${escapeHtml(m.file_name)}</span>
            <span class="meta-sep">·</span>
            <span>Uploaded ${escapeHtml(formatDate(m.created_at))}</span>
            <span class="meta-sep">·</span>
            <span>${m.questionCount || 0} Qs (${m.approvedCount || 0} approved)</span>
          </div>
        </div>
        <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
          ${reorderControls}
          <select class="form-select" style="width: 140px; min-height: 32px; padding: 4px 8px; font-size: 12.5px;" onchange="moveMaterialToFolder('${escapeHtml(m.id)}', this.value)" title="Move to subject folder">
            ${folderSelectOptions}
          </select>
          <button type="button" class="btn btn-secondary btn-sm" onclick="viewFileQuestionsInReview('${escapeHtml(m.id)}')">View Questions</button>
          <button type="button" class="btn btn-secondary btn-sm" onclick="triggerAIGeneration('${escapeHtml(m.id)}')">${Icons.sparkles} Generate More</button>
          <button type="button" class="btn btn-ghost-danger btn-sm" onclick="deleteMaterial('${escapeHtml(m.id)}')">Delete</button>
        </div>
      </div>
    `;
    })
    .join("");
}

async function moveMaterialToFolder(materialId, newFolder) {
  try {
    const res = await fetch(`${API_BASE}/api/materials/${materialId}`, {
      method: "PATCH",
      headers: { ...Auth.getHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ folder: newFolder }),
    });
    const data = await res.json();
    if (data.success) {
      showToast(`Moved file to "${newFolder}".`, "success");
      await loadFolders();
      await loadMaterialsList();
      if (genViewScope === "folder" || genViewScope === "all") {
        loadGeneratedQuestionsByScope();
      }
    } else {
      showToast(data.message || "Could not move file.", "error");
    }
  } catch (err) {
    showToast("Move error: " + err.message, "error");
  }
}

async function moveMaterialOrder(materialId, delta) {
  const displayMaterials =
    activeFolderFilter === "all"
      ? [...currentMaterials]
      : currentMaterials.filter((m) => (m.folder || "General") === activeFolderFilter);

  const idx = displayMaterials.findIndex((m) => m.id === materialId);
  const swapIdx = idx + delta;
  if (idx < 0 || swapIdx < 0 || swapIdx >= displayMaterials.length) return;

  const currentItem = displayMaterials[idx];
  const neighborItem = displayMaterials[swapIdx];

  // Assign distinct sequential sort orders after swap
  const reordered = [...displayMaterials];
  [reordered[idx], reordered[swapIdx]] = [reordered[swapIdx], reordered[idx]];

  try {
    await Promise.all(
      reordered.map((item, pos) =>
        fetch(`${API_BASE}/api/materials/${item.id}`, {
          method: "PATCH",
          headers: { ...Auth.getHeaders(), "Content-Type": "application/json" },
          body: JSON.stringify({ sort_order: (pos + 1) * 10 }),
        })
      )
    );
    await loadMaterialsList();
  } catch (err) {
    showToast("Reorder error: " + err.message, "error");
  }
}

function setupAIGenerateModal() {
  const form = document.getElementById("ai-generate-modal-form");
  const btn = document.getElementById("ai-gen-submit-btn");
  if (!form) return;

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const materialId = document.getElementById("ai-gen-material-select")?.value;
    const count = parseInt(document.getElementById("ai-gen-count")?.value, 10) || 5;
    if (!materialId) return;

    btn.disabled = true;
    btn.innerHTML = `<span class="spinner"></span> Generating...`;
    try {
      const res = await fetch(`${API_BASE}/api/questions/generate`, {
        method: "POST",
        headers: { ...Auth.getHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ materialId, count }),
      });
      const data = await res.json();
      if (data.success && data.questions) {
        closeModal("ai-generate-modal");
        showToast(`Generated ${data.questions.length} new MCQs for review.`, "success");
        latestBatchQuestions = data.questions;
        generatedQuestions = data.questions;
        genViewScope = "latest";
        const scopeEl = document.getElementById("gen-view-scope");
        if (scopeEl) scopeEl.value = "latest";
        const fileFilterEl = document.getElementById("gen-file-filter");
        if (fileFilterEl) fileFilterEl.style.display = "none";

        genSelectedIds.clear();
        saveGeneratedReviewSession();
        renderGeneratedQuestionsReview();
        await loadFolders();
        await loadMaterialsList();
        loadQBStats();
        switchTeacherSection("upload-section");
      } else {
        showToast(data.message || "Question generation failed.", "error");
      }
    } catch (err) {
      showToast("Error generating questions: " + err.message, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = "Generate MCQs";
    }
  });
}

function triggerAIGeneration(materialId) {
  if (!currentMaterials.length) {
    showToast("Upload a PDF or generate from topic notes first.", "warning");
    return;
  }
  const select = document.getElementById("ai-gen-material-select");
  if (select) {
    select.innerHTML = currentMaterials
      .map((m) => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.folder || "General")} / ${escapeHtml(m.title)}</option>`)
      .join("");
    if (materialId) select.value = materialId;
  }
  openModal("ai-generate-modal");
}

function deleteMaterial(id) {
  confirmAction(
    "Delete Study Material",
    "Delete this study material from your library? Existing approved questions remain in your bank.",
    async () => {
      try {
        const res = await fetch(`${API_BASE}/api/materials/${id}`, {
          method: "DELETE",
          headers: Auth.getHeaders(),
        });
        const data = await res.json();
        if (data.success) {
          showToast("Material deleted.", "success");
          await loadFolders();
          await loadMaterialsList();
          loadMaterialFilterOptions();
          loadQuestions();
          loadQBStats();
        }
      } catch (err) {
        showToast("Delete error: " + err.message, "error");
      }
    }
  );
}

// ====================================================================
// 3. QUESTION BANK (FILTERS, CREATE, DUPLICATES, PAGINATION, BULK OPS)
// ====================================================================
function setupQuestionBankFilters() {
  const searchInput = document.getElementById("question-search-input");
  const statusFilter = document.getElementById("filter-status");
  const diffFilter = document.getElementById("filter-difficulty");
  const folderFilter = document.getElementById("filter-folder");
  const matFilter = document.getElementById("filter-material");
  const topicFilter = document.getElementById("filter-topic");
  const bloomFilter = document.getElementById("filter-bloom");
  const selectAll = document.getElementById("qb-select-all");

  let debounceTimer;
  if (searchInput) {
    searchInput.addEventListener("input", () => {
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        qbPage = 1;
        loadQuestions();
      }, 280);
    });
  }

  if (folderFilter) {
    folderFilter.addEventListener("change", () => {
      loadMaterialFilterOptions();
      qbPage = 1;
      loadQuestions();
    });
  }

  [statusFilter, diffFilter, matFilter, topicFilter, bloomFilter].forEach((el) => {
    if (el) {
      el.addEventListener("change", () => {
        qbPage = 1;
        loadQuestions();
      });
    }
  });

  if (selectAll) {
    selectAll.addEventListener("change", (e) => {
      const checked = e.target.checked;
      qbSelectedIds.clear();
      if (checked) currentQuestions.forEach((q) => qbSelectedIds.add(q.id));
      document.querySelectorAll('input[name="qb-q-check"]').forEach((cb) => (cb.checked = checked));
      updateQBSelectedCount();
    });
  }
}

function loadMaterialFilterOptions() {
  const filterFolder = document.getElementById("filter-folder");
  const filterMaterial = document.getElementById("filter-material");
  const genFileFilter = document.getElementById("gen-file-filter");

  const folderNames = new Set(currentFolders.map((f) => f.name));
  currentMaterials.forEach((m) => folderNames.add(m.folder || "General"));
  const sortedFolders = Array.from(folderNames).sort((a, b) => {
    if (a === "General") return -1;
    if (b === "General") return 1;
    return a.localeCompare(b);
  });

  if (filterFolder) {
    const prevFolder = filterFolder.value || "all";
    filterFolder.innerHTML =
      `<option value="all">All Folders</option>` +
      sortedFolders.map((fn) => `<option value="${escapeHtml(fn)}">${escapeHtml(fn)}</option>`).join("");
    filterFolder.value = prevFolder !== "all" && sortedFolders.includes(prevFolder) ? prevFolder : "all";
  }

  const activeQbFolder = filterFolder?.value || "all";
  const scopedMaterials =
    activeQbFolder === "all"
      ? currentMaterials
      : currentMaterials.filter((m) => (m.folder || "General") === activeQbFolder);

  if (filterMaterial) {
    const prevMat = filterMaterial.value || "all";
    filterMaterial.innerHTML =
      `<option value="all">${activeQbFolder === "all" ? "All Files" : `All Files in ${escapeHtml(activeQbFolder)}`}</option>` +
      scopedMaterials
        .map((m) =>
          activeQbFolder === "all"
            ? `<option value="${escapeHtml(m.id)}">${escapeHtml(m.folder || "General")} / ${escapeHtml(m.title)}</option>`
            : `<option value="${escapeHtml(m.id)}">${escapeHtml(m.title)}</option>`
        )
        .join("");
    filterMaterial.value = prevMat !== "all" && scopedMaterials.some((m) => m.id === prevMat) ? prevMat : "all";
  }

  if (genFileFilter) {
    const prev = genFileFilter.value || genSelectedFileId;
    genFileFilter.innerHTML =
      `<option value="">Select a file...</option>` +
      currentMaterials
        .map((m) => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.folder || "General")} / ${escapeHtml(m.title)} (${m.questionCount || 0})</option>`)
        .join("");
    if (prev && currentMaterials.some((m) => m.id === prev)) {
      genFileFilter.value = prev;
    }
  }
}

async function loadQBStats() {
  try {
    const res = await fetch(`${API_BASE}/api/questions/stats`, { headers: Auth.getHeaders() });
    const data = await res.json();
    if (data.success && data.stats) {
      const s = data.stats;
      document.getElementById("qb-stat-total").textContent = s.total || 0;
      document.getElementById("qb-stat-approved").textContent = s.approved || 0;
      document.getElementById("qb-stat-pending").textContent = s.pending || 0;
      document.getElementById("qb-stat-rejected").textContent = s.rejected || 0;
      document.getElementById("qb-stat-easy").textContent = s.easy || 0;
      document.getElementById("qb-stat-med").textContent = s.medium || 0;
      document.getElementById("qb-stat-hard").textContent = s.hard || 0;
    }
  } catch (err) {
    console.error("QB stats load error:", err);
  }
}

async function loadTopicFilterOptions() {
  const sel = document.getElementById("filter-topic");
  if (!sel) return;
  try {
    const res = await fetch(`${API_BASE}/api/questions/topics`, { headers: Auth.getHeaders() });
    const data = await res.json();
    if (data.success && Array.isArray(data.topics)) {
      const prev = sel.value || "all";
      sel.innerHTML =
        `<option value="all">All Topics</option>` +
        data.topics
          .map((t) => `<option value="${escapeHtml(t.name)}">${escapeHtml(t.name)} (${t.questionCount})</option>`)
          .join("");
      sel.value = prev !== "all" && data.topics.some((t) => t.name === prev) ? prev : "all";
    }
  } catch (err) {
    console.error("Topics filter error:", err);
  }
}

async function loadQuestions() {
  const status = document.getElementById("filter-status")?.value || "all";
  const difficulty = document.getElementById("filter-difficulty")?.value || "all";
  const folder = document.getElementById("filter-folder")?.value || "all";
  const materialId = document.getElementById("filter-material")?.value || "all";
  const topic = document.getElementById("filter-topic")?.value || "all";
  const bloom = document.getElementById("filter-bloom")?.value || "all";
  const search = document.getElementById("question-search-input")?.value || "";
  const container = document.getElementById("questions-container");

  if (!container) return;
  container.innerHTML = `<div style="text-align:center; padding: 40px;"><span class="spinner"></span> Loading questions...</div>`;

  try {
    const base = API_BASE || window.location.origin;
    const url = new URL(`${base}/api/questions`, window.location.origin);
    if (status !== "all") url.searchParams.append("status", status);
    if (difficulty !== "all") url.searchParams.append("difficulty", difficulty);
    if (folder !== "all") url.searchParams.append("folder", folder);
    if (materialId !== "all") url.searchParams.append("materialId", materialId);
    if (topic !== "all") url.searchParams.append("topic", topic);
    if (bloom !== "all") url.searchParams.append("bloom", bloom);
    if (search.trim()) url.searchParams.append("search", search.trim());
    url.searchParams.append("page", qbPage);
    url.searchParams.append("limit", qbPageSize);

    const res = await fetch(url, { headers: Auth.getHeaders() });
    const data = await res.json();

    if (data.success) {
      currentQuestions = data.questions || [];
      qbTotal = data.total || currentQuestions.length;
      renderQuestionBankList();
      renderQBPagination();
    } else {
      container.innerHTML = `<p style="color:var(--danger); padding:20px;">Failed to load questions: ${escapeHtml(data.message)}</p>`;
    }
  } catch (err) {
    container.innerHTML = `<p style="color:var(--danger); padding:20px;">Failed to load questions: ${escapeHtml(err.message)}</p>`;
  }
}

function renderQuestionBankList() {
  const container = document.getElementById("questions-container");
  if (!container) return;

  if (currentQuestions.length === 0) {
    container.innerHTML = `
      <div style="text-align:center; padding: 40px; background:var(--bg-card); border-radius:var(--radius-md); border:1px solid var(--border-color);">
        <p style="color:var(--text-muted); font-size:15px;">No questions match your current filters.</p>
        <p style="font-size:13px; color:var(--text-light); margin-top:6px;">Create a new question manually, generate with AI, or switch status filter.</p>
      </div>`;
    updateQBSelectedCount();
    return;
  }

  container.innerHTML = currentQuestions
    .map((q) => {
      const diffClass =
        q.difficulty === "Easy" ? "badge-easy" : q.difficulty === "Medium" ? "badge-medium" : "badge-hard";
      const statusClass =
        q.status === "approved" ? "badge-approved" : q.status === "rejected" ? "badge-rejected" : "badge-pending";
      const isChecked = qbSelectedIds.has(q.id);
      const bloomLabel = q.bloom_level || "";
      const topicsLabel = Array.isArray(q.topics) && q.topics.length > 0 ? q.topics.join(", ") : "";
      const maxSim = q.max_similarity ? Number(q.max_similarity) : 0;
      const isSimFlagged = Boolean(q.isPotentialDuplicate) || maxSim > 0.85;
      const simPct = Math.round(maxSim * 100);

      return `
      <div class="question-card ${isChecked ? "selected" : ""}" id="qb-card-${escapeHtml(q.id)}">
        <div class="question-header">
          <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
            <input type="checkbox" name="qb-q-check" value="${escapeHtml(q.id)}" ${isChecked ? "checked" : ""} onchange="toggleQBQuestionSelect('${escapeHtml(q.id)}', this.checked)" style="width: 16px; height: 16px;" />
            <span class="badge ${diffClass}">${escapeHtml(q.difficulty)}</span>
            <span class="badge ${statusClass}">${escapeHtml(q.status)}</span>
            ${bloomLabel ? `<span class="badge badge-pending">${escapeHtml(bloomLabel)}</span>` : ""}
          </div>
          <div class="meta-line">
            ${
              q.study_materials?.title
                ? `<span>${escapeHtml((q.study_materials.folder || "General") + " / " + q.study_materials.title)}</span>`
                : "<span>Manual Bank</span>"
            }
            ${topicsLabel ? `<span class="meta-sep">·</span><span>${escapeHtml(topicsLabel)}</span>` : ""}
            ${q.created_at ? `<span class="meta-sep">·</span><span>${escapeHtml(formatDate(q.created_at))}</span>` : ""}
          </div>
        </div>

        ${
          isSimFlagged
            ? `<div class="similarity-alert-strip">
                <span><strong>Similarity Warning (${simPct || ">85"}% match):</strong> Semantically overlaps another item in your bank.</span>
                <button type="button" class="btn btn-secondary btn-sm" onclick="openSimilarSearchForQuestion('${escapeHtml(q.id)}')">Find Similar</button>
              </div>`
            : ""
        }

        <div class="question-text">${escapeHtml(q.question_text)}</div>

        <div class="question-options-grid">
          ${(q.options || [])
            .map((opt, idx) => {
              const isCorrect = String(opt).trim() === String(q.correct_answer || "").trim();
              const letter = String.fromCharCode(65 + idx);
              return `
                <div class="option-pill ${isCorrect ? "correct" : ""}">
                  <strong class="mono">${letter}.</strong>
                  <span style="flex:1;">${escapeHtml(opt)}</span>
                  ${isCorrect ? Icons.check : ""}
                </div>
              `;
            })
            .join("")}
        </div>

        <div class="explanation-box">
          <strong>Explanation:</strong> ${escapeHtml(q.explanation || "No explanation provided.")}
        </div>

        <div class="question-actions">
          ${
            q.status !== "approved"
              ? `<button type="button" class="btn btn-success btn-sm" onclick="setQuestionStatus('${escapeHtml(q.id)}', 'approved')">${Icons.check} Approve</button>`
              : ""
          }
          ${
            q.status !== "rejected"
              ? `<button type="button" class="btn btn-danger btn-sm" onclick="setQuestionStatus('${escapeHtml(q.id)}', 'rejected')">${Icons.x} Reject</button>`
              : ""
          }
          ${
            q.status !== "pending"
              ? `<button type="button" class="btn btn-secondary btn-sm" onclick="setQuestionStatus('${escapeHtml(q.id)}', 'pending')">Return to Pending</button>`
              : ""
          }
          <button type="button" class="btn btn-secondary btn-sm" onclick="openEditModal('${escapeHtml(q.id)}', 'bank')">${Icons.edit} Edit</button>
          <button type="button" class="btn btn-secondary btn-sm" onclick="openImproveModal('${escapeHtml(q.id)}', 'bank')">${Icons.sparkles} Improve</button>
          <button type="button" class="btn btn-secondary btn-sm" onclick="openSimilarSearchForQuestion('${escapeHtml(q.id)}')">Similar</button>
          <button type="button" class="btn btn-ghost-danger btn-sm" onclick="deleteQuestion('${escapeHtml(q.id)}')">${Icons.trash} Delete</button>
        </div>
      </div>
    `;
    })
    .join("");

  updateQBSelectedCount();
}

function toggleQBQuestionSelect(id, checked) {
  if (checked) qbSelectedIds.add(id);
  else qbSelectedIds.delete(id);
  document.getElementById(`qb-card-${id}`)?.classList.toggle("selected", checked);
  updateQBSelectedCount();
}

function updateQBSelectedCount() {
  const countSpan = document.getElementById("qb-selected-count");
  if (countSpan) countSpan.textContent = `(${qbSelectedIds.size} selected)`;
  const selectAll = document.getElementById("qb-select-all");
  if (selectAll && currentQuestions.length > 0) {
    selectAll.checked = currentQuestions.every((q) => qbSelectedIds.has(q.id));
  }
}

function renderQBPagination() {
  const totalPages = Math.ceil(qbTotal / qbPageSize) || 1;
  const start = qbTotal === 0 ? 0 : (qbPage - 1) * qbPageSize + 1;
  const end = Math.min(qbPage * qbPageSize, qbTotal);

  document.getElementById("qb-showing-text").textContent = `Showing ${start} - ${end} of ${qbTotal} questions`;
  document.getElementById("qb-page-indicator").textContent = `Page ${qbPage} of ${totalPages}`;

  const prevBtn = document.getElementById("qb-prev-btn");
  const nextBtn = document.getElementById("qb-next-btn");
  if (prevBtn) prevBtn.disabled = qbPage <= 1;
  if (nextBtn) nextBtn.disabled = qbPage >= totalPages;
}

function changeQBPage(delta) {
  const totalPages = Math.ceil(qbTotal / qbPageSize) || 1;
  const newPage = qbPage + delta;
  if (newPage >= 1 && newPage <= totalPages) {
    qbPage = newPage;
    loadQuestions();
  }
}

function changeQBPageSize(size) {
  qbPageSize = parseInt(size, 10) || 20;
  qbPage = 1;
  loadQuestions();
}

async function setQuestionStatus(id, newStatus) {
  try {
    const res = await fetch(`${API_BASE}/api/questions/${id}/status`, {
      method: "PATCH",
      headers: { ...Auth.getHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ status: newStatus }),
    });
    const data = await res.json();
    if (data.success) {
      showToast(`Question marked as ${newStatus}.`, "success");
      loadQuestions();
      loadQBStats();
    } else {
      showToast(data.message || "Failed to update status", "error");
    }
  } catch (err) {
    showToast("Status update failed: " + err.message, "error");
  }
}

function deleteQuestion(id) {
  confirmAction("Delete Question", "Are you sure you want to delete this question from the Question Bank?", async () => {
    try {
      const res = await fetch(`${API_BASE}/api/questions/${id}`, {
        method: "DELETE",
        headers: Auth.getHeaders(),
      });
      const data = await res.json();
      if (data.success) {
        showToast("Question deleted.", "success");
        qbSelectedIds.delete(id);
        loadQuestions();
        loadQBStats();
      } else {
        showToast(data.message || "Delete failed", "error");
      }
    } catch (err) {
      showToast("Delete failed: " + err.message, "error");
    }
  });
}

async function handleQBBulkStatus(newStatus) {
  if (qbSelectedIds.size === 0) return showToast("Please select at least one question.", "warning");
  await performBulkQuestionStatus(Array.from(qbSelectedIds), newStatus, false);
}

function handleQBBulkDelete() {
  if (qbSelectedIds.size === 0) return showToast("Please select at least one question to delete.", "warning");
  confirmAction(
    "Delete Selected Questions",
    `Delete ${qbSelectedIds.size} selected question(s)? Questions with student records will be safely archived.`,
    async () => {
      try {
        const res = await fetch(`${API_BASE}/api/questions/bulk/delete`, {
          method: "POST",
          headers: { ...Auth.getHeaders(), "Content-Type": "application/json" },
          body: JSON.stringify({ question_ids: Array.from(qbSelectedIds) }),
        });
        const data = await res.json();
        if (data.success) {
          showToast(`Deleted ${data.deletedCount} question(s).`, "success");
          qbSelectedIds.clear();
          loadQuestions();
          loadQBStats();
        } else {
          showToast(data.message || "Bulk delete failed.", "error");
        }
      } catch (err) {
        showToast("Bulk delete error: " + err.message, "error");
      }
    }
  );
}

// Create Manual Question Modal
function openCreateQuestionModal() {
  document.getElementById("create-question-form")?.reset();
  openModal("create-question-modal");
}

function setupCreateQuestionModal() {
  const form = document.getElementById("create-question-form");
  const btn = document.getElementById("create-q-submit-btn");
  if (!form) return;

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const question_text = document.getElementById("create-q-text").value.trim();
    const options = [
      document.getElementById("create-opt-0").value.trim(),
      document.getElementById("create-opt-1").value.trim(),
      document.getElementById("create-opt-2").value.trim(),
      document.getElementById("create-opt-3").value.trim(),
    ];
    const correctIdx = parseInt(document.querySelector('input[name="create-correct-opt"]:checked')?.value || "0", 10);
    const correct_answer = options[correctIdx];
    const difficulty = document.getElementById("create-difficulty").value;
    const bloom_level = document.getElementById("create-bloom")?.value || "Understand";
    const topicsRaw = document.getElementById("create-topics")?.value || "";
    const topics = topicsRaw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const status = document.getElementById("create-status").value;
    const explanation = document.getElementById("create-explanation").value.trim();

    btn.disabled = true;
    btn.innerHTML = `<span class="spinner"></span> Saving...`;

    try {
      const res = await fetch(`${API_BASE}/api/questions`, {
        method: "POST",
        headers: { ...Auth.getHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({
          question_text,
          options,
          correct_answer,
          difficulty,
          bloom_level,
          topics,
          status,
          explanation,
        }),
      });
      const data = await res.json();
      if (data.success) {
        closeModal("create-question-modal");
        if (data.isPotentialDuplicate) {
          showToast("Saved & flagged: semantic duplicate (>85% cosine similarity) found.", "warning");
        } else {
          showToast("Question added to your bank.", "success");
        }
        const statusFilter = document.getElementById("filter-status");
        if (statusFilter) statusFilter.value = status;
        qbPage = 1;
        loadTopicFilterOptions();
        loadQuestions();
        loadQBStats();
      } else {
        showToast(data.message || "Could not create question.", "error");
      }
    } catch (err) {
      showToast("Error creating question: " + err.message, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = "Save Question";
    }
  });
}

// Duplicate Question Scanner Modal (Vector Cosine Similarity > 0.85)
async function openDuplicatesModal() {
  const body = document.getElementById("duplicates-modal-body");
  if (body) body.innerHTML = `<div style="text-align:center; padding:30px;"><span class="spinner"></span> Computing 768-d embeddings and scanning for cosine similarity &gt; 85%...</div>`;
  openModal("duplicates-modal");

  try {
    const res = await fetch(`${API_BASE}/api/questions/duplicates`, { headers: Auth.getHeaders() });
    const data = await res.json();
    if (!data.success) {
      body.innerHTML = `<p style="color:var(--danger);">${escapeHtml(data.message || "Scan failed.")}</p>`;
      return;
    }

    if (!data.pairs || data.pairs.length === 0) {
      body.innerHTML = `
        <div style="text-align:center; padding:28px; background:var(--success-light); border:1px solid var(--success-border); border-radius:var(--radius-md); color:var(--success-text);">
          <strong>No duplicate questions detected.</strong>
          <p style="font-size:13px; margin-top:4px;">All questions in your bank have cosine similarity &le; 85%.</p>
        </div>
      `;
      return;
    }

    body.innerHTML = `
      <p style="font-size:13.5px; color:var(--text-muted); margin-bottom:14px;">
        Found <strong class="mono">${data.pairs.length}</strong> pair(s) above 0.85 cosine similarity threshold:
      </p>
      ${data.pairs
        .map(
          (pair, idx) => `
        <div class="question-card" id="dup-pair-${idx}" style="padding:16px;">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px;">
            <span class="badge badge-medium">${pair.similarity}% Similarity</span>
            <button type="button" class="btn btn-ghost-danger btn-sm" onclick="deleteDuplicateQuestion('${escapeHtml(pair.duplicate.id)}', ${idx})">
              ${Icons.trash} Remove Duplicate
            </button>
          </div>
          <div style="font-size:13px; margin-bottom:8px;">
            <strong style="color:var(--text-muted);">Keep:</strong> ${escapeHtml(pair.primary.question_text)}
          </div>
          <div style="font-size:13px; color:var(--text-secondary); padding-top:8px; border-top:1px solid var(--border-color);">
            <strong style="color:var(--danger);">Duplicate:</strong> ${escapeHtml(pair.duplicate.question_text)}
          </div>
        </div>
      `
        )
        .join("")}
    `;
  } catch (err) {
    body.innerHTML = `<p style="color:var(--danger);">Scan error: ${escapeHtml(err.message)}</p>`;
  }
}

async function deleteDuplicateQuestion(id, pairIdx) {
  try {
    const res = await fetch(`${API_BASE}/api/questions/${id}`, {
      method: "DELETE",
      headers: Auth.getHeaders(),
    });
    const data = await res.json();
    if (data.success) {
      showToast("Duplicate removed.", "success");
      document.getElementById(`dup-pair-${pairIdx}`)?.remove();
      loadQuestions();
      loadQBStats();
    } else {
      showToast(data.message || "Could not remove duplicate.", "error");
    }
  } catch (err) {
    showToast("Error: " + err.message, "error");
  }
}

// ====================================================================
// EDIT QUESTION MODAL
// ====================================================================
function setupEditQuestionModal() {
  const form = document.getElementById("edit-question-form");
  if (!form) return;

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!editingQuestionId) return;

    const question_text = document.getElementById("edit-q-text").value;
    const options = [
      document.getElementById("edit-opt-0").value,
      document.getElementById("edit-opt-1").value,
      document.getElementById("edit-opt-2").value,
      document.getElementById("edit-opt-3").value,
    ];
    const correctRadio = document.querySelector('input[name="edit-correct-opt"]:checked')?.value;
    const correct_answer = options[parseInt(correctRadio, 10)];
    const difficulty = document.getElementById("edit-difficulty").value;
    const bloom_level = document.getElementById("edit-bloom")?.value || "Understand";
    const topicsRaw = document.getElementById("edit-topics")?.value || "";
    const topics = topicsRaw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const explanation = document.getElementById("edit-explanation").value;

    try {
      const res = await fetch(`${API_BASE}/api/questions/${editingQuestionId}`, {
        method: "PUT",
        headers: { ...Auth.getHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ question_text, options, correct_answer, difficulty, bloom_level, topics, explanation }),
      });
      const data = await res.json();
      if (data.success) {
        showToast("Question updated successfully.", "success");
        closeModal("edit-question-modal");

        if (editingSource === "generated") {
          const target = generatedQuestions.find((q) => q.id === editingQuestionId);
          if (target) {
            target.question_text = question_text;
            target.options = options;
            target.correct_answer = correct_answer;
            target.difficulty = difficulty;
            target.bloom_level = bloom_level;
            target.topics = data.question?.topics || topics;
            target.explanation = explanation;
            saveGeneratedReviewSession();
            renderGeneratedQuestionsReview();
          }
        }
        loadTopicFilterOptions();
        loadQuestions();
        loadQBStats();
      } else {
        showToast(data.message || "Failed to update question", "error");
      }
    } catch (err) {
      showToast("Failed to update question: " + err.message, "error");
    }
  });
}

function openEditModal(id, source = "bank") {
  editingQuestionId = id;
  editingSource = source;

  const q =
    source === "generated"
      ? generatedQuestions.find((item) => item.id === id)
      : currentQuestions.find((item) => item.id === id);

  if (!q) return;

  document.getElementById("edit-q-text").value = q.question_text || "";
  document.getElementById("edit-opt-0").value = q.options?.[0] || "";
  document.getElementById("edit-opt-1").value = q.options?.[1] || "";
  document.getElementById("edit-opt-2").value = q.options?.[2] || "";
  document.getElementById("edit-opt-3").value = q.options?.[3] || "";

  const matchIdx = (q.options || []).findIndex((opt) => String(opt).trim() === String(q.correct_answer || "").trim());
  const radioToSelect = document.getElementById(`radio-opt-${matchIdx >= 0 ? matchIdx : 0}`);
  if (radioToSelect) radioToSelect.checked = true;

  document.getElementById("edit-difficulty").value = q.difficulty || "Medium";
  const editBloomEl = document.getElementById("edit-bloom");
  if (editBloomEl) editBloomEl.value = q.bloom_level || "Understand";
  const editTopicsEl = document.getElementById("edit-topics");
  if (editTopicsEl) editTopicsEl.value = Array.isArray(q.topics) ? q.topics.join(", ") : "";
  document.getElementById("edit-explanation").value = q.explanation || "";

  openModal("edit-question-modal");
}

// ====================================================================
// 4. 5-STEP QUIZ CREATION WIZARD
// ====================================================================
let allApprovedQuestions = [];

function setupQuizWizard() {
  const totalQInput = document.getElementById("wiz-total-q");
  if (totalQInput) {
    totalQInput.addEventListener("input", (e) => {
      const val = parseInt(e.target.value, 10);
      if (!isNaN(val) && val > 0) {
        wizardState.totalQuestions = val;
        autoDistributeDifficulties(val);
      }
    });
  }
}

function autoDistributeDifficulties(total) {
  const easy = Math.floor(total * 0.4);
  const med = Math.floor(total * 0.4);
  const hard = total - easy - med;

  wizardState.easyCount = easy;
  wizardState.mediumCount = med;
  wizardState.hardCount = hard;

  const easyInput = document.getElementById("wiz-easy");
  const medInput = document.getElementById("wiz-medium");
  const hardInput = document.getElementById("wiz-hard");
  if (easyInput) easyInput.value = easy;
  if (medInput) medInput.value = med;
  if (hardInput) hardInput.value = hard;

  handleDifficultyInputChanged();
}

async function initWizardData() {
  try {
    const res = await fetch(`${API_BASE}/api/questions?status=approved&limit=1000`, {
      headers: Auth.getHeaders(),
    });
    const data = await res.json();
    if (data.success) {
      allApprovedQuestions = data.questions || [];
      renderWizardFolderTree();
      renderWizardManualQuestions();
      renderWizardPoolMaterials();
      updateWizardPoolCounts();
    }
  } catch (err) {
    console.error("Wizard questions init error:", err);
  }
}

function jumpToWizardStep(targetStep) {
  if (targetStep < wizardState.currentStep) {
    goToWizardStep(targetStep);
  } else if (targetStep > wizardState.currentStep) {
    for (let s = wizardState.currentStep; s < targetStep; s++) {
      if (!validateWizardStep(s)) return;
    }
    goToWizardStep(targetStep);
  }
}

function validateWizardStep(step) {
  if (step === 1) {
    const title = document.getElementById("wiz-title")?.value.trim();
    const duration = parseInt(document.getElementById("wiz-duration")?.value, 10);
    const totalQ = parseInt(document.getElementById("wiz-total-q")?.value, 10);

    if (!title) {
      showToast("Please enter a Quiz Title.", "error");
      return false;
    }
    if (isNaN(duration) || duration < 1) {
      showToast("Please specify a valid duration in minutes.", "error");
      return false;
    }
    if (isNaN(totalQ) || totalQ < 1) {
      showToast("Please specify a valid total number of questions.", "error");
      return false;
    }

    wizardState.title = title;
    wizardState.description = document.getElementById("wiz-description")?.value.trim() || "";
    wizardState.duration = duration;
    wizardState.totalQuestions = totalQ;
    wizardState.isPublished = document.getElementById("wiz-is-published")?.checked ?? true;
    return true;
  }

  if (step === 2) {
    if (wizardState.strategy === "manual") {
      if (wizardState.selectedManualIds.size === 0) {
        showToast("Please select at least 1 question for your manual quiz.", "error");
        return false;
      }
      if (wizardState.selectedManualIds.size !== wizardState.totalQuestions) {
        wizardState.totalQuestions = wizardState.selectedManualIds.size;
        document.getElementById("wiz-total-q").value = wizardState.totalQuestions;
        autoDistributeFromManualSelection();
      }
    } else if (wizardState.strategy === "hybrid") {
      if (wizardState.selectedManualIds.size === 0) {
        showToast("In Hybrid mode, select at least 1 manual question to pin.", "error");
        return false;
      }
      if (wizardState.selectedManualIds.size >= wizardState.totalQuestions) {
        showToast(
          `You selected ${wizardState.selectedManualIds.size} manual questions out of ${wizardState.totalQuestions}. Select fewer than total in Hybrid mode.`,
          "error"
        );
        return false;
      }
    }
    return true;
  }

  if (step === 3) {
    const easy = parseInt(document.getElementById("wiz-easy")?.value, 10) || 0;
    const med = parseInt(document.getElementById("wiz-medium")?.value, 10) || 0;
    const hard = parseInt(document.getElementById("wiz-hard")?.value, 10) || 0;
    const sum = easy + med + hard;
    const target =
      wizardState.strategy === "hybrid"
        ? wizardState.totalQuestions - wizardState.selectedManualIds.size
        : wizardState.totalQuestions;

    if (sum !== target) {
      showToast(`Difficulty sum (${sum}) must equal target (${target}).`, "error");
      return false;
    }

    const pool = wizardState.poolCounts;
    let shortageMsg = "";
    if (easy > pool.easy) shortageMsg += `Easy requested: ${easy}, available: ${pool.easy}. `;
    if (med > pool.medium) shortageMsg += `Medium requested: ${med}, available: ${pool.medium}. `;
    if (hard > pool.hard) shortageMsg += `Hard requested: ${hard}, available: ${pool.hard}. `;

    if (shortageMsg) {
      showToast(`Pool shortage: ${shortageMsg}`, "error");
      const alertEl = document.getElementById("wiz-shortage-alert");
      if (alertEl) {
        alertEl.style.display = "block";
        document.getElementById("wiz-shortage-text").textContent = shortageMsg;
      }
      return false;
    }

    wizardState.easyCount = easy;
    wizardState.mediumCount = med;
    wizardState.hardCount = hard;
    return true;
  }

  return true;
}

function autoDistributeFromManualSelection() {
  const selectedList = allApprovedQuestions.filter((q) => wizardState.selectedManualIds.has(q.id));
  const easy = selectedList.filter((q) => q.difficulty === "Easy").length;
  const med = selectedList.filter((q) => q.difficulty === "Medium").length;
  const hard = selectedList.filter((q) => q.difficulty === "Hard").length;

  wizardState.easyCount = easy;
  wizardState.mediumCount = med;
  wizardState.hardCount = hard;

  const easyInput = document.getElementById("wiz-easy");
  const medInput = document.getElementById("wiz-medium");
  const hardInput = document.getElementById("wiz-hard");
  if (easyInput) easyInput.value = easy;
  if (medInput) medInput.value = med;
  if (hardInput) hardInput.value = hard;
}

async function goToWizardStep(step) {
  if (step > wizardState.currentStep && !validateWizardStep(wizardState.currentStep)) {
    return;
  }

  wizardState.currentStep = step;

  for (let s = 1; s <= 5; s++) {
    const navItem = document.getElementById(`step-nav-${s}`);
    const panel = document.getElementById(`wizard-panel-${s}`);
    if (navItem) {
      navItem.classList.toggle("active", s === step);
      navItem.classList.toggle("completed", s < step);
    }
    if (panel) panel.classList.toggle("active", s === step);
  }

  if (step === 2) {
    renderWizardFolderTree();
    renderWizardManualQuestions();
    renderWizardPoolMaterials();
    updateWizardPoolCounts();
  } else if (step === 3) {
    document.getElementById("wiz-step3-target-total").textContent = wizardState.totalQuestions;
    document.getElementById("wiz-diff-target").textContent = wizardState.totalQuestions;
    updateWizardPoolCounts();
    handleDifficultyInputChanged();
  } else if (step === 4) {
    await fetchQuizPreview();
  } else if (step === 5) {
    renderConfirmationSummary();
  }
}

function selectStrategy(strategy) {
  wizardState.strategy = strategy;

  ["manual", "random", "hybrid"].forEach((s) => {
    const card = document.getElementById(`strat-card-${s}`);
    const radio = card?.querySelector('input[type="radio"]');
    if (card) card.classList.toggle("selected", s === strategy);
    if (radio) radio.checked = s === strategy;
  });

  const manualView = document.getElementById("strat-manual-view");
  const poolView = document.getElementById("strat-pool-view");

  if (manualView) manualView.style.display = strategy === "random" ? "none" : "block";
  if (poolView) poolView.style.display = strategy === "manual" ? "none" : "block";

  updateWizardPoolCounts();
}

function getGroupedMaterialsByFolder() {
  const map = new Map();
  currentFolders.forEach((f) => {
    if (!map.has(f.name)) map.set(f.name, []);
  });
  currentMaterials.forEach((m) => {
    const folderName = m.folder || "General";
    if (!map.has(folderName)) map.set(folderName, []);
    map.get(folderName).push(m);
  });

  const entries = Array.from(map.entries()).sort((a, b) => {
    if (a[0] === "General" && b[0] !== "General") return -1;
    if (b[0] === "General" && a[0] !== "General") return 1;
    return a[0].localeCompare(b[0]);
  });
  return entries;
}

function renderWizardFolderTree() {
  const tree = document.getElementById("wiz-folder-tree");
  if (!tree) return;

  const approvedByMat = new Map();
  allApprovedQuestions.forEach((q) => {
    const mid = q.material_id || "__unassigned__";
    approvedByMat.set(mid, (approvedByMat.get(mid) || 0) + 1);
  });

  const grouped = getGroupedMaterialsByFolder();
  const totalApproved = allApprovedQuestions.length;

  let html = `
    <div class="folder-tree-group">
      <button type="button" class="folder-tree-header ${wizBrowseScope.type === "all" ? "active" : ""}" onclick="selectWizardScope('all', 'all')">
        <span class="tree-label-truncate">${Icons.folder}<span>All Subjects &amp; Files</span></span>
        <span class="mono" style="font-size:11.5px; opacity:0.8;">${totalApproved}</span>
      </button>
    </div>
  `;

  grouped.forEach(([folderName, files]) => {
    const folderApproved = files.reduce((sum, m) => sum + (approvedByMat.get(m.id) || 0), 0);
    const isFolderActive = wizBrowseScope.type === "folder" && wizBrowseScope.value === folderName;

    html += `
      <div class="folder-tree-group">
        <button type="button" class="folder-tree-header ${isFolderActive ? "active" : ""}" onclick="selectWizardScope('folder', '${escapeHtml(folderName).replace(/'/g, "\\'")}')">
          <span class="tree-label-truncate">${Icons.folder}<span>${escapeHtml(folderName)}</span></span>
          <span class="mono" style="font-size:11.5px; opacity:0.8;">${folderApproved}</span>
        </button>
        <div class="folder-tree-files">
          ${
            files.length === 0
              ? `<div style="font-size:11.5px; color:var(--text-muted); padding:4px 8px;">Empty folder</div>`
              : files
                  .map((m) => {
                    const fCount = approvedByMat.get(m.id) || 0;
                    const isFileActive = wizBrowseScope.type === "file" && wizBrowseScope.value === m.id;
                    return `
                      <button type="button" class="file-tree-btn ${isFileActive ? "active" : ""}" onclick="selectWizardScope('file', '${escapeHtml(m.id)}')">
                        <span class="tree-label-truncate">${Icons.file}<span>${escapeHtml(m.title)}</span></span>
                        <span class="mono" style="font-size:11px; opacity:0.8;">${fCount}</span>
                      </button>
                    `;
                  })
                  .join("")
          }
        </div>
      </div>
    `;
  });

  const unassignedCount = approvedByMat.get("__unassigned__") || 0;
  if (unassignedCount > 0) {
    const isUnassignedActive = wizBrowseScope.type === "file" && wizBrowseScope.value === "__unassigned__";
    html += `
      <div class="folder-tree-group">
        <button type="button" class="folder-tree-header ${isUnassignedActive ? "active" : ""}" onclick="selectWizardScope('file', '__unassigned__')">
          <span class="tree-label-truncate">${Icons.file}<span>Manual Bank Questions</span></span>
          <span class="mono" style="font-size:11.5px; opacity:0.8;">${unassignedCount}</span>
        </button>
      </div>
    `;
  }

  tree.innerHTML = html;
}

function selectWizardScope(type, value) {
  wizBrowseScope = { type, value };
  const labelEl = document.getElementById("wiz-scope-label");
  if (labelEl) {
    if (type === "all") {
      labelEl.textContent = "Scope: All Subjects & Files";
    } else if (type === "folder") {
      labelEl.textContent = `Subject Folder: ${value}`;
    } else if (value === "__unassigned__") {
      labelEl.textContent = "Scope: Manual Bank Questions";
    } else {
      const mat = currentMaterials.find((m) => m.id === value);
      labelEl.textContent = mat ? `File: ${mat.title} (${mat.folder || "General"})` : "Scope: Selected File";
    }
  }
  renderWizardFolderTree();
  renderWizardManualQuestions();
}

function getFilteredWizardManualQuestions() {
  const search = (document.getElementById("wiz-manual-search")?.value || "").toLowerCase();
  const diff = document.getElementById("wiz-manual-diff")?.value || "all";

  const matFolderMap = new Map(currentMaterials.map((m) => [m.id, m.folder || "General"]));

  return allApprovedQuestions.filter((q) => {
    const matchSearch =
      !search ||
      (q.question_text || "").toLowerCase().includes(search) ||
      (q.explanation || "").toLowerCase().includes(search);
    const matchDiff = diff === "all" || q.difficulty === diff;

    let matchScope = true;
    if (wizBrowseScope.type === "folder") {
      const qFolder = q.study_materials?.folder || matFolderMap.get(q.material_id) || "General";
      matchScope = Boolean(q.material_id) && qFolder === wizBrowseScope.value;
    } else if (wizBrowseScope.type === "file") {
      if (wizBrowseScope.value === "__unassigned__") {
        matchScope = !q.material_id;
      } else {
        matchScope = q.material_id === wizBrowseScope.value;
      }
    }

    return matchSearch && matchDiff && matchScope;
  });
}

function selectAllShownWizardQuestions() {
  const filtered = getFilteredWizardManualQuestions();
  filtered.forEach((q) => wizardState.selectedManualIds.add(q.id));
  renderWizardManualQuestions();
  updateWizardPoolCounts();
}

function clearShownWizardQuestions() {
  const filtered = getFilteredWizardManualQuestions();
  filtered.forEach((q) => wizardState.selectedManualIds.delete(q.id));
  renderWizardManualQuestions();
  updateWizardPoolCounts();
}

function renderWizardManualQuestions() {
  const container = document.getElementById("wiz-manual-questions-list");
  if (!container) return;

  const filtered = getFilteredWizardManualQuestions();

  const counter = document.getElementById("wiz-manual-counter");
  if (counter) {
    counter.textContent = `Selected: ${wizardState.selectedManualIds.size} / ${wizardState.totalQuestions} questions`;
  }

  if (filtered.length === 0) {
    container.innerHTML = `<p style="color:var(--text-muted); padding:20px; text-align:center;">No approved questions match this folder/file or filter.</p>`;
    return;
  }

  container.innerHTML = filtered
    .map((q) => {
      const isSelected = wizardState.selectedManualIds.has(q.id);
      const diffClass =
        q.difficulty === "Easy" ? "badge-easy" : q.difficulty === "Medium" ? "badge-medium" : "badge-hard";
      const folderLabel = q.study_materials?.folder ? `${q.study_materials.folder} / ` : "";

      return `
      <div style="display:flex; align-items:flex-start; gap:12px; padding:10px 14px; background:var(--bg-card); border:1px solid ${isSelected ? "var(--primary)" : "var(--border-color)"}; border-radius:var(--radius-sm); margin-bottom:8px; cursor:pointer;" onclick="toggleWizardManualSelect('${escapeHtml(q.id)}')">
        <input type="checkbox" ${isSelected ? "checked" : ""} style="margin-top:4px; width:16px; height:16px;" onclick="event.stopPropagation(); toggleWizardManualSelect('${escapeHtml(q.id)}')" />
        <div style="flex:1;">
          <div style="font-weight:600; font-size:13.5px; margin-bottom:4px; color:var(--text-main);">${escapeHtml(q.question_text)}</div>
          <div class="meta-line">
            <span class="badge ${diffClass}">${escapeHtml(q.difficulty)}</span>
            <span>Answer: <strong>${escapeHtml(q.correct_answer || "")}</strong></span>
            ${q.study_materials?.title ? `<span class="meta-sep">·</span><span>${escapeHtml(folderLabel + q.study_materials.title)}</span>` : ""}
          </div>
        </div>
      </div>
    `;
    })
    .join("");
}

function toggleWizardManualSelect(id) {
  if (wizardState.selectedManualIds.has(id)) wizardState.selectedManualIds.delete(id);
  else wizardState.selectedManualIds.add(id);
  renderWizardManualQuestions();
  updateWizardPoolCounts();
}

function renderWizardPoolMaterials() {
  const container = document.getElementById("wiz-pool-materials-list");
  if (!container) return;

  if (currentMaterials.length === 0) {
    container.innerHTML = `<span style="color:var(--text-muted); font-size:13px;">No uploaded materials found. All approved questions in bank will be eligible.</span>`;
    return;
  }

  const grouped = getGroupedMaterialsByFolder().filter(([, files]) => files.length > 0);

  container.innerHTML = `
    <label style="display:flex; align-items:center; gap:8px; font-weight:600; font-size:13px; cursor:pointer;">
      <input type="checkbox" id="wiz-pool-mat-all" checked onchange="toggleWizardPoolAllMaterials(this.checked)" style="width:16px; height:16px;" />
      <span>All Subject Folders &amp; Files (Entire Question Bank)</span>
    </label>
    <div style="display:flex; flex-direction:column; gap:10px; margin-top:4px;">
      ${grouped
        .map(
          ([folderName, files], idx) => `
        <div style="background:var(--bg-card); border:1px solid var(--border-color); border-radius:var(--radius-sm); padding:10px 12px;">
          <label style="display:flex; align-items:center; gap:8px; font-weight:600; font-size:13px; cursor:pointer; margin-bottom:6px;">
            <input type="checkbox" class="wiz-pool-folder-cb" data-folder-idx="${idx}" checked onchange="toggleWizardPoolFolder(${idx}, this.checked)" style="width:15px; height:15px;" />
            ${Icons.folder}
            <span>${escapeHtml(folderName)} (${files.length} file${files.length === 1 ? "" : "s"})</span>
          </label>
          <div style="margin-left: 22px; display:flex; flex-direction:column; gap:5px;">
            ${files
              .map(
                (m) => `
              <label style="display:flex; align-items:center; gap:8px; font-size:12.5px; color:var(--text-secondary); cursor:pointer;">
                <input type="checkbox" name="wiz-pool-mat" data-folder-idx="${idx}" value="${escapeHtml(m.id)}" checked onchange="handleWizardPoolMaterialChecked(${idx})" style="width:14px; height:14px;" />
                <span>${escapeHtml(m.title)} (${m.approvedCount ?? m.questionCount ?? 0} approved)</span>
              </label>
            `
              )
              .join("")}
          </div>
        </div>
      `
        )
        .join("")}
    </div>
  `;
}

function toggleWizardPoolAllMaterials(checked) {
  document.querySelectorAll(".wiz-pool-folder-cb").forEach((cb) => (cb.checked = checked));
  document.querySelectorAll('input[name="wiz-pool-mat"]').forEach((cb) => (cb.checked = checked));
  updateWizardPoolCounts();
}

function toggleWizardPoolFolder(folderIdx, checked) {
  document
    .querySelectorAll(`input[name="wiz-pool-mat"][data-folder-idx="${folderIdx}"]`)
    .forEach((cb) => (cb.checked = checked));
  handleWizardPoolMaterialChecked(folderIdx);
}

function handleWizardPoolMaterialChecked(folderIdx) {
  if (folderIdx !== undefined) {
    const folderFiles = document.querySelectorAll(`input[name="wiz-pool-mat"][data-folder-idx="${folderIdx}"]`);
    const folderChecked = document.querySelectorAll(
      `input[name="wiz-pool-mat"][data-folder-idx="${folderIdx}"]:checked`
    );
    const folderCb = document.querySelector(`.wiz-pool-folder-cb[data-folder-idx="${folderIdx}"]`);
    if (folderCb) folderCb.checked = folderFiles.length > 0 && folderFiles.length === folderChecked.length;
  }
  const allCbs = document.querySelectorAll('input[name="wiz-pool-mat"]');
  const checkedCbs = document.querySelectorAll('input[name="wiz-pool-mat"]:checked');
  const allMaster = document.getElementById("wiz-pool-mat-all");
  if (allMaster) allMaster.checked = allCbs.length > 0 && allCbs.length === checkedCbs.length;
  updateWizardPoolCounts();
}

function getSelectedPoolMaterialIds() {
  const allMaster = document.getElementById("wiz-pool-mat-all");
  if (allMaster && allMaster.checked) return "all";
  const checked = Array.from(document.querySelectorAll('input[name="wiz-pool-mat"]:checked')).map((cb) => cb.value);
  return checked.length > 0 ? checked : [];
}

function updateWizardPoolCounts() {
  const scope = getSelectedPoolMaterialIds();
  let poolQuestions = allApprovedQuestions;

  if (Array.isArray(scope)) {
    const scopeSet = new Set(scope);
    poolQuestions = poolQuestions.filter((q) => scopeSet.has(q.material_id));
  }

  if (wizardState.strategy === "hybrid") {
    poolQuestions = poolQuestions.filter((q) => !wizardState.selectedManualIds.has(q.id));
  } else if (wizardState.strategy === "manual") {
    poolQuestions = allApprovedQuestions.filter((q) => wizardState.selectedManualIds.has(q.id));
  }

  const easy = poolQuestions.filter((q) => q.difficulty === "Easy").length;
  const med = poolQuestions.filter((q) => q.difficulty === "Medium").length;
  const hard = poolQuestions.filter((q) => q.difficulty === "Hard").length;

  wizardState.poolCounts = { easy, medium: med, hard, total: poolQuestions.length };

  const easyBadge = document.getElementById("pool-count-easy");
  const medBadge = document.getElementById("pool-count-medium");
  const hardBadge = document.getElementById("pool-count-hard");
  const totalBadge = document.getElementById("pool-count-total");
  if (easyBadge) easyBadge.textContent = `Easy: ${easy} available`;
  if (medBadge) medBadge.textContent = `Medium: ${med} available`;
  if (hardBadge) hardBadge.textContent = `Hard: ${hard} available`;
  if (totalBadge) totalBadge.textContent = `Total Pool: ${poolQuestions.length}`;

  const easyHint = document.getElementById("wiz-easy-pool-hint");
  const medHint = document.getElementById("wiz-medium-pool-hint");
  const hardHint = document.getElementById("wiz-hard-pool-hint");
  if (easyHint) easyHint.textContent = `Available: ${easy}`;
  if (medHint) medHint.textContent = `Available: ${med}`;
  if (hardHint) hardHint.textContent = `Available: ${hard}`;
}

function handleDifficultyInputChanged() {
  const easy = parseInt(document.getElementById("wiz-easy")?.value, 10) || 0;
  const med = parseInt(document.getElementById("wiz-medium")?.value, 10) || 0;
  const hard = parseInt(document.getElementById("wiz-hard")?.value, 10) || 0;
  const sum = easy + med + hard;
  const target =
    wizardState.strategy === "hybrid"
      ? wizardState.totalQuestions - wizardState.selectedManualIds.size
      : wizardState.totalQuestions;

  document.getElementById("wiz-diff-sum").textContent = sum;
  document.getElementById("wiz-diff-target").textContent = target;

  const statusBadge = document.getElementById("wiz-diff-status-badge");
  const shortageAlert = document.getElementById("wiz-shortage-alert");
  const nextBtn = document.getElementById("wiz-btn-to-step4");

  const pool = wizardState.poolCounts;
  let hasShortage = false;
  let shortageMsg = "";

  if (easy > pool.easy) {
    hasShortage = true;
    shortageMsg += `Easy requested: ${easy}, available: ${pool.easy}. `;
  }
  if (med > pool.medium) {
    hasShortage = true;
    shortageMsg += `Medium requested: ${med}, available: ${pool.medium}. `;
  }
  if (hard > pool.hard) {
    hasShortage = true;
    shortageMsg += `Hard requested: ${hard}, available: ${pool.hard}. `;
  }

  if (shortageAlert) {
    shortageAlert.style.display = hasShortage ? "block" : "none";
    if (hasShortage) document.getElementById("wiz-shortage-text").textContent = shortageMsg;
  }

  if (sum === target && !hasShortage) {
    if (statusBadge) statusBadge.innerHTML = `<span class="badge badge-approved">Counts Match Target (${target})</span>`;
    if (nextBtn) nextBtn.disabled = false;
  } else {
    if (statusBadge) statusBadge.innerHTML = `<span class="badge badge-rejected">Sum (${sum}) does not match Target (${target})</span>`;
    if (nextBtn) nextBtn.disabled = true;
  }
}

async function fetchQuizPreview() {
  const listContainer = document.getElementById("wiz-preview-list");
  const summaryBar = document.getElementById("wiz-preview-summary-bar");
  if (!listContainer) return;

  listContainer.innerHTML = `<div style="text-align: center; padding: 36px;"><span class="spinner"></span> Loading preview...</div>`;

  try {
    const scope = getSelectedPoolMaterialIds();
    const payload = {
      title: wizardState.title,
      total_questions: wizardState.totalQuestions,
      easy_count: wizardState.easyCount,
      medium_count: wizardState.mediumCount,
      hard_count: wizardState.hardCount,
      selection_strategy: wizardState.strategy,
      material_ids: Array.isArray(scope) ? scope : null,
      manual_question_ids: Array.from(wizardState.selectedManualIds),
    };

    const res = await fetch(`${API_BASE}/api/quizzes/preview`, {
      method: "POST",
      headers: { ...Auth.getHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json();

    if (data.success && data.questions) {
      wizardState.previewQuestions = data.questions;
      renderQuizPreviewList();
    } else {
      listContainer.innerHTML = `<p style="color:var(--danger); padding:20px;">Preview failed: ${escapeHtml(data.message)}</p>`;
      if (summaryBar) summaryBar.textContent = `Preview error: ${data.message}`;
    }
  } catch (err) {
    listContainer.innerHTML = `<p style="color:var(--danger); padding:20px;">Preview error: ${escapeHtml(err.message)}</p>`;
  }
}

function renderQuizPreviewList() {
  const listContainer = document.getElementById("wiz-preview-list");
  const summaryBar = document.getElementById("wiz-preview-summary-bar");
  if (!listContainer) return;

  const easy = wizardState.previewQuestions.filter((q) => q.difficulty === "Easy").length;
  const med = wizardState.previewQuestions.filter((q) => q.difficulty === "Medium").length;
  const hard = wizardState.previewQuestions.filter((q) => q.difficulty === "Hard").length;

  if (summaryBar) {
    summaryBar.innerHTML = `
      <div class="review-stat-pill">Previewing: <strong>${wizardState.previewQuestions.length}</strong></div>
      <div class="review-stat-pill pool-badge easy">Easy: <strong>${easy}</strong></div>
      <div class="review-stat-pill pool-badge medium">Medium: <strong>${med}</strong></div>
      <div class="review-stat-pill pool-badge hard">Hard: <strong>${hard}</strong></div>
      <div class="review-stat-pill" style="margin-left:auto; font-size:12px;">Strategy: <strong>${escapeHtml(wizardState.strategy.toUpperCase())}</strong></div>
    `;
  }

  listContainer.innerHTML = wizardState.previewQuestions
    .map((q, idx) => {
      const diffClass =
        q.difficulty === "Easy" ? "badge-easy" : q.difficulty === "Medium" ? "badge-medium" : "badge-hard";
      return `
      <div class="review-card" style="margin-bottom:4px;">
        <div class="review-card-top">
          <div style="display:flex; align-items:center; gap:8px;">
            <span class="review-card-qnum">#${idx + 1}</span>
            <span class="badge ${diffClass}">${escapeHtml(q.difficulty)}</span>
          </div>
          <div style="font-size:12px; color:var(--text-muted);">
            ${q.study_materials?.title ? escapeHtml(q.study_materials.title) : ""}
          </div>
        </div>
        <div class="question-text" style="font-size:14px;">${escapeHtml(q.question_text)}</div>
        <div class="question-options-grid" style="margin:10px 0 0;">
          ${(q.options || [])
            .map((opt, optIdx) => {
              const isCorrect = String(opt).trim() === String(q.correct_answer || "").trim();
              const letter = String.fromCharCode(65 + optIdx);
              return `
                <div class="option-pill ${isCorrect ? "correct" : ""}" style="font-size:12.5px; padding:6px 10px;">
                  <strong class="mono">${letter}.</strong>
                  <span style="flex:1;">${escapeHtml(opt)}</span>
                  ${isCorrect ? Icons.check : ""}
                </div>
              `;
            })
            .join("")}
        </div>
      </div>
    `;
    })
    .join("");
}

async function rerandomizeQuizPreview() {
  showToast("Re-randomizing questions from pool...", "info");
  await fetchQuizPreview();
}

function renderConfirmationSummary() {
  const container = document.getElementById("wiz-confirmation-details");
  if (!container) return;

  const stratLabel =
    wizardState.strategy === "manual"
      ? "Manual Selection"
      : wizardState.strategy === "random"
      ? "Random from Eligible Pool"
      : "Hybrid Selection";

  container.innerHTML = `
    <div style="display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:16px;">
      <div>
        <div style="font-size:11.5px; color:var(--text-muted); text-transform:uppercase; font-weight:700;">Quiz Title</div>
        <div style="font-size:15.5px; font-weight:700; color:var(--text-main); margin-top:2px;">${escapeHtml(wizardState.title)}</div>
      </div>
      <div>
        <div style="font-size:11.5px; color:var(--text-muted); text-transform:uppercase; font-weight:700;">Selection Strategy</div>
        <div style="font-size:14.5px; font-weight:600; color:var(--primary); margin-top:2px;">${escapeHtml(stratLabel)}</div>
      </div>
      <div>
        <div style="font-size:11.5px; color:var(--text-muted); text-transform:uppercase; font-weight:700;">Duration & Visibility</div>
        <div style="font-size:13.5px; margin-top:4px;">
          <strong class="mono">${wizardState.duration}</strong> Minutes
          <span class="meta-sep">·</span>
          <span class="badge ${wizardState.isPublished ? "badge-approved" : "badge-pending"}">${wizardState.isPublished ? "Published" : "Draft"}</span>
        </div>
      </div>
      <div>
        <div style="font-size:11.5px; color:var(--text-muted); text-transform:uppercase; font-weight:700;">Difficulty Breakdown</div>
        <div style="display:flex; gap:6px; flex-wrap:wrap; margin-top:4px;">
          <span class="pool-badge easy">${wizardState.easyCount} Easy</span>
          <span class="pool-badge medium">${wizardState.mediumCount} Medium</span>
          <span class="pool-badge hard">${wizardState.hardCount} Hard</span>
          <span class="badge badge-pending">Total: ${wizardState.totalQuestions}</span>
        </div>
      </div>
    </div>
    ${
      wizardState.description
        ? `<div style="margin-top:14px; padding-top:12px; border-top:1px solid var(--border-color); font-size:13px; color:var(--text-secondary);"><strong>Instructions:</strong> ${escapeHtml(wizardState.description)}</div>`
        : ""
    }
  `;
}

async function submitCreateQuizWizard() {
  const submitBtn = document.getElementById("wiz-submit-btn");
  const errorBox = document.getElementById("wiz-create-error");
  const successContainer = document.getElementById("wiz-success-container");
  const submitFooter = document.getElementById("wiz-submit-footer");

  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.innerHTML = `<span class="spinner"></span> Saving Quiz...`;
  }
  if (errorBox) errorBox.style.display = "none";

  try {
    const scope = getSelectedPoolMaterialIds();
    const payload = {
      title: wizardState.title,
      description: wizardState.description,
      duration_minutes: wizardState.duration,
      total_questions: wizardState.totalQuestions,
      easy_count: wizardState.easyCount,
      medium_count: wizardState.mediumCount,
      hard_count: wizardState.hardCount,
      is_published: wizardState.isPublished,
      selection_strategy: wizardState.strategy,
      material_ids: Array.isArray(scope) ? scope : null,
      manual_question_ids: Array.from(wizardState.selectedManualIds),
    };

    const res = await fetch(`${API_BASE}/api/quizzes`, {
      method: "POST",
      headers: { ...Auth.getHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json();

    if (data.success) {
      showToast("Quiz created successfully.", "success");
      if (successContainer) {
        successContainer.style.display = "block";
        document.getElementById("wiz-success-message").textContent = `"${wizardState.title}" with ${wizardState.totalQuestions} questions is saved.`;
        const codeBox = document.getElementById("wiz-success-code-box");
        if (codeBox && data.quiz?.access_code) {
          codeBox.innerHTML = `
            <span style="font-size:13px; color:var(--text-muted); margin-right:8px;">Student Join Code:</span>
            <button type="button" class="access-code-chip" onclick="copyAccessCode('${escapeHtml(data.quiz.access_code)}')" title="Copy access code">
              ${escapeHtml(data.quiz.access_code)}
            </button>
          `;
        }
      }
      if (submitFooter) submitFooter.style.display = "none";
      loadTeacherQuizzesList();
      loadDashboardData();
    } else {
      if (errorBox) {
        errorBox.style.display = "block";
        errorBox.textContent = data.message || "Failed to create quiz.";
      }
      showToast(data.message || "Quiz creation failed.", "error");
    }
  } catch (err) {
    if (errorBox) {
      errorBox.style.display = "block";
      errorBox.textContent = "Server error: " + err.message;
    }
    showToast("Server error: " + err.message, "error");
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = "Confirm & Create Quiz";
    }
  }
}

function resetQuizWizard() {
  wizardState.currentStep = 1;
  wizardState.title = "";
  wizardState.description = "";
  wizardState.duration = 15;
  wizardState.totalQuestions = 10;
  wizardState.isPublished = true;
  wizardState.strategy = "manual";
  wizardState.selectedManualIds.clear();
  wizardState.previewQuestions = [];

  document.getElementById("wiz-title").value = "";
  document.getElementById("wiz-description").value = "";
  document.getElementById("wiz-duration").value = 15;
  document.getElementById("wiz-total-q").value = 10;
  document.getElementById("wiz-is-published").checked = true;

  autoDistributeDifficulties(10);
  selectStrategy("manual");

  document.getElementById("wiz-success-container").style.display = "none";
  document.getElementById("wiz-submit-footer").style.display = "flex";
  goToWizardStep(1);
}

function scrollToExistingQuizzes() {
  document.getElementById("existing-quizzes-card")?.scrollIntoView({ behavior: "smooth" });
}

// ====================================================================
// 5. EXISTING QUIZZES, ACCESS CODES, PRINTABLE EXAM & DEEP ANALYTICS
// ====================================================================
async function loadTeacherQuizzesList() {
  const container = document.getElementById("teacher-quizzes-list");
  if (!container) return;

  try {
    const res = await fetch(`${API_BASE}/api/quizzes/teacher`, { headers: Auth.getHeaders() });
    const data = await res.json();

    if (!data.success || !data.quizzes.length) {
      teacherQuizzesCache = [];
      container.innerHTML = `<p style="color:var(--text-muted); padding:12px 0;">No quizzes created yet. Use the 5-step builder above to create your first quiz.</p>`;
      return;
    }

    teacherQuizzesCache = data.quizzes;

    container.innerHTML = data.quizzes
      .map(
        (q) => `
      <div style="background:var(--bg-card); border:1px solid var(--border-color); border-radius:var(--radius-md); padding:18px; margin-bottom:12px; display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:14px;">
        <div style="min-width: 240px; flex: 1;">
          <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
            <span style="font-weight:700; font-size:15.5px; color:var(--text-main);">${escapeHtml(q.title)}</span>
            <span class="badge ${q.is_published ? "badge-approved" : "badge-pending"}">${q.is_published ? "Published" : "Draft"}</span>
            ${
              q.access_code
                ? `<button type="button" class="access-code-chip" onclick="copyAccessCode('${escapeHtml(q.access_code)}')" title="Copy 6-character join code" style="cursor:pointer; display:inline-flex; align-items:center; gap:5px;">
                    <span>${escapeHtml(q.access_code)}</span>
                    ${Icons.copy}
                  </button>`
                : ""
            }
          </div>
          <div class="meta-line" style="margin-top:6px;">
            <span>${q.total_questions} Questions (${q.easy_count} Easy, ${q.medium_count} Med, ${q.hard_count} Hard)</span>
            <span class="meta-sep">·</span>
            <span>${q.duration_minutes} min</span>
            ${q.selection_strategy ? `<span class="meta-sep">·</span><span>${escapeHtml(q.selection_strategy.toUpperCase())}</span>` : ""}
            <span class="meta-sep">·</span>
            <span>${q.completedCount || 0} Submissions</span>
            <span class="meta-sep">·</span>
            <span>Avg: ${q.averageScorePercentage !== null ? q.averageScorePercentage + "%" : "N/A"}</span>
          </div>
        </div>
        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          <button type="button" class="btn btn-secondary btn-sm" onclick="toggleQuizPublish('${escapeHtml(q.id)}', ${!q.is_published})">
            ${q.is_published ? "Unpublish" : "Publish"}
          </button>
          <button type="button" class="btn btn-secondary btn-sm" onclick="openPrintExamModal('${escapeHtml(q.id)}')">
            ${Icons.printer} Print / Key
          </button>
          <button type="button" class="btn btn-secondary btn-sm" onclick="viewQuizDeepAnalytics('${escapeHtml(q.id)}')">
            ${Icons.chart} Analytics
          </button>
          <button type="button" class="btn btn-ghost-danger btn-sm" onclick="deleteQuiz('${escapeHtml(q.id)}')">
            Delete
          </button>
        </div>
      </div>
    `
      )
      .join("");
  } catch (err) {
    console.error("Quiz load error:", err);
  }
}

async function copyAccessCode(code) {
  try {
    await navigator.clipboard.writeText(code);
    showToast(`Access code ${code} copied to clipboard.`, "success");
  } catch {
    showToast(`Access code: ${code}`, "info");
  }
}

async function openPrintExamModal(quizId) {
  const body = document.getElementById("print-exam-body");
  if (body) body.innerHTML = `<div style="text-align:center; padding:36px;"><span class="spinner"></span> Preparing exam sheet...</div>`;
  openModal("print-exam-modal");

  try {
    const res = await fetch(`${API_BASE}/api/quizzes/${quizId}/export`, {
      headers: Auth.getHeaders(),
    });
    const data = await res.json();
    if (!data.success) {
      body.innerHTML = `<p style="color:var(--danger);">${escapeHtml(data.message || "Could not export quiz.")}</p>`;
      return;
    }
    printExamData = data;
    renderPrintableExam();
  } catch (err) {
    body.innerHTML = `<p style="color:var(--danger);">Export error: ${escapeHtml(err.message)}</p>`;
  }
}

function renderPrintableExam() {
  const body = document.getElementById("print-exam-body");
  if (!body || !printExamData) return;

  const includeKey = Boolean(document.getElementById("print-include-key")?.checked);
  const { quiz, questions } = printExamData;

  body.innerHTML = `
    <div style="color: var(--text-main);">
      <div style="border-bottom: 2px solid var(--border-strong); padding-bottom: 14px; margin-bottom: 18px;">
        <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:12px; flex-wrap:wrap;">
          <div>
            <h2 style="font-size:20px; font-weight:800;">${escapeHtml(quiz.title)}</h2>
            ${quiz.description ? `<p style="font-size:13px; color:var(--text-muted); margin-top:4px;">${escapeHtml(quiz.description)}</p>` : ""}
          </div>
          <div style="text-align:right; font-size:12.5px; color:var(--text-secondary);">
            <div>Duration: <strong>${quiz.durationMinutes} Minutes</strong></div>
            <div>Questions: <strong>${questions.length}</strong></div>
            <div>Code: <span class="mono">${escapeHtml(quiz.accessCode || "")}</span></div>
          </div>
        </div>
        <div style="display:grid; grid-template-columns: 1fr 1fr; gap:16px; margin-top:14px; font-size:13px;">
          <div style="border-bottom:1px solid var(--border-strong); padding-bottom:4px;">Student Name:</div>
          <div style="border-bottom:1px solid var(--border-strong); padding-bottom:4px;">Date / ID:</div>
        </div>
      </div>

      ${questions
        .map(
          (q, idx) => `
        <div style="margin-bottom: 18px; page-break-inside: avoid;">
          <div style="font-weight: 600; font-size: 14px; margin-bottom: 8px;">
            <span class="mono">${idx + 1}.</span> ${escapeHtml(q.question_text)}
            <span style="font-size:11.5px; color:var(--text-muted); font-weight:500;">(${escapeHtml(q.difficulty || "Medium")})</span>
          </div>
          <div style="display:grid; grid-template-columns: 1fr 1fr; gap:6px 16px; padding-left:18px; font-size:13.5px;">
            ${(q.options || [])
              .map((opt, oIdx) => {
                const letter = String.fromCharCode(65 + oIdx);
                const isCorrect = String(opt).trim() === String(q.correct_answer || "").trim();
                return `
                  <div style="${includeKey && isCorrect ? "font-weight:700; color:var(--success-text);" : ""}">
                    <span class="mono">${letter}.</span> ${escapeHtml(opt)} ${includeKey && isCorrect ? "(Key)" : ""}
                  </div>
                `;
              })
              .join("")}
          </div>
          ${
            includeKey && q.explanation
              ? `<div style="margin-top:6px; margin-left:18px; font-size:12px; color:var(--text-muted);"><strong>Answer Note:</strong> ${escapeHtml(q.explanation)}</div>`
              : ""
          }
        </div>
      `
        )
        .join("")}
    </div>
  `;
}

async function toggleQuizPublish(id, is_published) {
  try {
    const res = await fetch(`${API_BASE}/api/quizzes/${id}`, {
      method: "PUT",
      headers: { ...Auth.getHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ is_published }),
    });
    const data = await res.json();
    if (data.success) {
      showToast(`Quiz ${is_published ? "published" : "unpublished"}.`, "success");
      loadTeacherQuizzesList();
    } else {
      showToast(data.message || "Publish toggle failed", "error");
    }
  } catch (err) {
    showToast("Update failed: " + err.message, "error");
  }
}

function deleteQuiz(id) {
  confirmAction(
    "Delete Quiz",
    "Are you sure you want to delete this quiz and its associated attempts?",
    async () => {
      try {
        const res = await fetch(`${API_BASE}/api/quizzes/${id}`, {
          method: "DELETE",
          headers: Auth.getHeaders(),
        });
        const data = await res.json();
        if (data.success) {
          showToast("Quiz deleted.", "success");
          loadTeacherQuizzesList();
          loadDashboardData();
        } else {
          showToast(data.message || "Delete failed", "error");
        }
      } catch (err) {
        showToast("Delete failed: " + err.message, "error");
      }
    }
  );
}

async function viewQuizDeepAnalytics(quizId) {
  try {
    const res = await fetch(`${API_BASE}/api/analytics/teacher/quiz/${quizId}`, {
      headers: Auth.getHeaders(),
    });
    const data = await res.json();

    if (!data.success) {
      showToast(data.message || "Could not load quiz analytics.", "error");
      return;
    }

    const modalBody = document.getElementById("quiz-analytics-modal-body");
    const modalFooter = document.getElementById("quiz-analytics-modal-footer");
    if (!modalBody) return;

    modalBody.innerHTML = `
      <div style="margin-bottom:16px;">
        <h3 style="font-size:17px; font-weight:700;">${escapeHtml(data.quiz.title)}</h3>
        <div class="meta-line" style="margin-top:4px;">
          <span>${data.quiz.totalQuestions} Questions</span>
          <span class="meta-sep">·</span>
          <span>${data.quiz.durationMinutes} Minutes</span>
        </div>
      </div>

      <div class="stats-grid stats-grid-3" style="margin-bottom:20px;">
        <div class="stat-card" style="padding:14px;">
          <div class="stat-label">Average Score</div>
          <div class="stat-value" style="font-size:22px;">${data.stats.averageScore}%</div>
        </div>
        <div class="stat-card" style="padding:14px;">
          <div class="stat-label">Highest Score</div>
          <div class="stat-value" style="font-size:22px; color:var(--success);">${data.stats.highestScore}%</div>
        </div>
        <div class="stat-card" style="padding:14px;">
          <div class="stat-label">Completed</div>
          <div class="stat-value" style="font-size:22px;">${data.stats.totalCompleted}</div>
        </div>
      </div>

      <h4 style="font-size:14px; font-weight:700; margin-bottom:8px;">Question-Level Performance (Lowest Accuracy First)</h4>
      <div class="table-responsive" style="max-height:220px; overflow-y:auto; margin-bottom:20px; border:1px solid var(--border-color); border-radius:var(--radius-sm);">
        <table class="table">
          <thead>
            <tr>
              <th>Question</th>
              <th>Difficulty</th>
              <th>Accuracy</th>
            </tr>
          </thead>
          <tbody>
            ${
              data.questionPerformance.length === 0
                ? `<tr><td colspan="3" style="text-align:center; color:var(--text-muted);">No answers submitted yet.</td></tr>`
                : data.questionPerformance
                    .map(
                      (qp) => `
                <tr>
                  <td style="font-size:13px;">${escapeHtml((qp.questionText || "").substring(0, 72))}${(qp.questionText || "").length > 72 ? "..." : ""}</td>
                  <td><span class="badge ${qp.difficulty === "Easy" ? "badge-easy" : qp.difficulty === "Medium" ? "badge-medium" : "badge-hard"}">${escapeHtml(qp.difficulty)}</span></td>
                  <td class="mono"><strong>${qp.accuracyPercentage}%</strong> (${qp.timesAnswered})</td>
                </tr>
              `
                    )
                    .join("")
            }
          </tbody>
        </table>
      </div>

      <h4 style="font-size:14px; font-weight:700; margin-bottom:8px;">Student Submissions</h4>
      <div class="table-responsive" style="max-height:180px; overflow-y:auto; border:1px solid var(--border-color); border-radius:var(--radius-sm);">
        <table class="table">
          <thead>
            <tr>
              <th>Student</th>
              <th>Score</th>
              <th>Date</th>
            </tr>
          </thead>
          <tbody>
            ${
              data.studentSubmissions.length === 0
                ? `<tr><td colspan="3" style="text-align:center; color:var(--text-muted);">No student attempts yet.</td></tr>`
                : data.studentSubmissions
                    .map(
                      (sub) => `
                <tr>
                  <td>${escapeHtml(sub.studentName)}</td>
                  <td><span class="badge ${sub.percentage >= 50 ? "badge-approved" : "badge-rejected"}">${sub.score}/${sub.total} (${sub.percentage}%)</span></td>
                  <td>${escapeHtml(formatDate(sub.completedAt))}</td>
                </tr>
              `
                    )
                    .join("")
            }
          </tbody>
        </table>
      </div>
    `;

    if (modalFooter) {
      modalFooter.innerHTML = `
        <button type="button" class="btn btn-secondary" onclick="exportQuizCsvById('${escapeHtml(quizId)}')">${Icons.download} Export CSV</button>
        <button type="button" class="btn btn-primary" onclick="closeModal('quiz-analytics-modal')">Close</button>
      `;
    }

    openModal("quiz-analytics-modal");
  } catch (err) {
    showToast("Analytics error: " + err.message, "error");
  }
}

// ====================================================================
// 5. AI DBMS ANALYTICS, PGVECTOR SIMILAR SEARCH & ITEM IMPROVEMENT
// ====================================================================
let improvingQuestionId = null;
let improvingSource = "bank";

async function loadAiUsageQuota() {
  const el = document.getElementById("ask-ai-quota");
  if (!el) return;
  try {
    const res = await fetch(`${API_BASE}/api/analytics/ai-usage`, { headers: Auth.getHeaders() });
    const data = await res.json();
    if (data.success && data.quota) {
      el.textContent = `Daily AI calls: ${data.quota.used ?? 0} / ${data.quota.limit}`;
    }
  } catch (err) {
    console.error("Quota load error:", err);
  }
}

function setupAskDataForm() {
  const form = document.getElementById("ask-data-form");
  if (!form) return;

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const input = document.getElementById("ask-data-input");
    const question = input?.value.trim();
    if (!question) return;
    await executeAskDataQuery(question);
  });
}

function runSampleAskQuery(questionText) {
  const input = document.getElementById("ask-data-input");
  if (input) input.value = questionText;
  executeAskDataQuery(questionText);
}

async function executeAskDataQuery(question) {
  const btn = document.getElementById("ask-data-submit-btn");
  const sqlWrapper = document.getElementById("ask-sql-wrapper");
  const sqlOut = document.getElementById("ask-sql-output");
  const metaOut = document.getElementById("ask-query-meta");
  const resultsEl = document.getElementById("ask-results-container");

  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<span class="spinner"></span> Querying...`;
  }
  if (resultsEl) {
    resultsEl.innerHTML = `<div style="padding:18px; text-align:center;"><span class="spinner"></span> Translating to read-only SQL...</div>`;
  }

  try {
    const res = await fetch(`${API_BASE}/api/analytics/ask`, {
      method: "POST",
      headers: { ...Auth.getHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ question }),
    });
    const data = await res.json();

    if (data.quota) {
      const qEl = document.getElementById("ask-ai-quota");
      if (qEl) qEl.textContent = `Daily AI calls: ${data.quota.used ?? 0} / ${data.quota.limit}`;
    } else {
      loadAiUsageQuota();
    }

    if (!data.success) {
      if (data.sql && sqlWrapper && sqlOut) {
        sqlWrapper.style.display = "block";
        sqlOut.textContent = data.sql;
        if (metaOut) metaOut.textContent = "Rejected by guardrail";
      } else if (sqlWrapper) {
        sqlWrapper.style.display = "none";
      }
      if (resultsEl) {
        resultsEl.innerHTML = `<div style="padding:12px 14px; background:var(--danger-light); border:1px solid var(--danger-border); border-radius:var(--radius-sm); color:var(--danger-text); font-size:13px;">${escapeHtml(data.message || "Query rejected.")}</div>`;
      }
      return;
    }

    if (sqlWrapper && sqlOut) {
      sqlWrapper.style.display = "block";
      sqlOut.textContent = data.sql || "";
      if (metaOut) {
        const cacheLabel = data.cached ? "Cached AI plan" : "Fresh AI plan";
        metaOut.textContent = `${data.rowCount ?? (data.rows || []).length} row(s) · ${cacheLabel}`;
      }
    }

    renderAskSqlResults(data.rows || [], data.explanation);
  } catch (err) {
    if (resultsEl) {
      resultsEl.innerHTML = `<div style="color:var(--danger); font-size:13px;">Error: ${escapeHtml(err.message)}</div>`;
    }
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "Run Query";
    }
  }
}

function renderAskSqlResults(rows, explanation) {
  const resultsEl = document.getElementById("ask-results-container");
  if (!resultsEl) return;

  if (!Array.isArray(rows) || rows.length === 0) {
    resultsEl.innerHTML = `
      <div style="padding:16px; background:var(--bg-subtle); border:1px solid var(--border-color); border-radius:var(--radius-sm); font-size:13px; color:var(--text-muted);">
        ${explanation ? `<div style="margin-bottom:4px; color:var(--text-main);"><strong>Summary:</strong> ${escapeHtml(explanation)}</div>` : ""}
        Query returned 0 rows.
      </div>`;
    return;
  }

  const cols = Object.keys(rows[0]).filter((c) => c !== "teacher_id");
  resultsEl.innerHTML = `
    ${explanation ? `<div style="font-size:12.5px; color:var(--text-muted); margin-bottom:8px;">${escapeHtml(explanation)}</div>` : ""}
    <div class="table-responsive" style="max-height: 300px; overflow-y: auto; border: 1px solid var(--border-color); border-radius: var(--radius-sm);">
      <table class="table">
        <thead>
          <tr>${cols.map((c) => `<th>${escapeHtml(c.replace(/_/g, " "))}</th>`).join("")}</tr>
        </thead>
        <tbody>
          ${rows
            .map(
              (r) =>
                `<tr>${cols
                  .map((c) => {
                    const val = r[c];
                    const txt = val === null || val === undefined ? "-" : typeof val === "object" ? JSON.stringify(val) : String(val);
                    return `<td style="font-size:13px;">${escapeHtml(txt.length > 110 ? txt.substring(0, 110) + "..." : txt)}</td>`;
                  })
                  .join("")}</tr>`
            )
            .join("")}
        </tbody>
      </table>
    </div>
  `;
}

async function loadTopicAnalytics() {
  const tbody = document.getElementById("analytics-topics-tbody");
  const bloomEl = document.getElementById("analytics-bloom-breakdown");
  if (!tbody && !bloomEl) return;

  try {
    const res = await fetch(`${API_BASE}/api/analytics/topics`, { headers: Auth.getHeaders() });
    const data = await res.json();
    if (!data.success) return;

    if (tbody) {
      const topics = data.topics || [];
      if (topics.length === 0) {
        tbody.innerHTML = `<tr><td colspan="4" style="text-align:center; color:var(--text-muted); padding:20px;">No topic tags recorded yet.</td></tr>`;
      } else {
        tbody.innerHTML = topics
          .map(
            (t) => `
          <tr>
            <td style="font-weight:600;">${escapeHtml(t.topicName)}</td>
            <td class="mono" style="text-align:right;">${t.questionCount}</td>
            <td class="mono" style="text-align:right;">${t.timesAnswered}</td>
            <td class="mono" style="text-align:right;">${t.accuracyPercentage !== null ? `${t.accuracyPercentage}%` : "-"}</td>
          </tr>
        `
          )
          .join("");
      }
    }

    if (bloomEl) {
      const bloom = data.bloomBreakdown || {};
      const order = ["Remember", "Understand", "Apply", "Analyze", "Evaluate", "Create"];
      const total = order.reduce((s, k) => s + (bloom[k] || 0), 0);
      bloomEl.innerHTML = order
        .map((level) => {
          const val = bloom[level] || 0;
          const pct = total > 0 ? Math.round((val / total) * 100) : 0;
          const cls = level === "Evaluate" || level === "Create" ? "danger" : level === "Analyze" || level === "Apply" ? "warning" : "";
          return `
            <div class="bar-chart-row">
              <span style="font-weight:600; color:var(--text-secondary);">${escapeHtml(level)}</span>
              <div class="bar-track"><div class="bar-fill ${cls}" style="width:${pct}%;"></div></div>
              <span class="mono" style="text-align:right; color:var(--text-muted);">${val} (${pct}%)</span>
            </div>
          `;
        })
        .join("");
    }
  } catch (err) {
    console.error("Topic analytics error:", err);
  }
}

async function loadItemAnalysisTable() {
  const tbody = document.getElementById("analytics-item-analysis-tbody");
  const quizId = document.getElementById("item-analysis-quiz-filter")?.value || "all";
  if (!tbody) return;

  try {
    const base = API_BASE || window.location.origin;
    const url = new URL(`${base}/api/analytics/item-analysis`, window.location.origin);
    if (quizId && quizId !== "all") url.searchParams.append("quizId", quizId);

    const res = await fetch(url, { headers: Auth.getHeaders() });
    const data = await res.json();
    if (!data.success) {
      tbody.innerHTML = `<tr><td colspan="7" style="text-align:center; color:var(--danger);">${escapeHtml(data.message || "Load failed")}</td></tr>`;
      return;
    }

    const items = data.items || [];
    if (items.length === 0) {
      tbody.innerHTML = `<tr><td colspan="7" style="text-align:center; color:var(--text-muted); padding:24px;">No questions available for item analysis yet.</td></tr>`;
      return;
    }

    tbody.innerHTML = items
      .map((item) => {
        const pDisplay = item.difficultyIndex !== null && item.difficultyIndex !== undefined ? Number(item.difficultyIndex).toFixed(2) : "-";
        const dDisplay = item.discriminationIndex !== null && item.discriminationIndex !== undefined ? Number(item.discriminationIndex).toFixed(2) : "-";
        const healthBadge =
          item.healthFlag === "Healthy"
            ? "badge-approved"
            : item.healthFlag === "No Attempts"
            ? "badge-pending"
            : "badge-rejected";

        return `
        <tr>
          <td style="max-width:300px; font-size:13px;">${escapeHtml((item.questionText || "").substring(0, 82))}${(item.questionText || "").length > 82 ? "..." : ""}</td>
          <td style="font-size:12.5px;">${escapeHtml(item.difficulty)} · ${escapeHtml(item.bloomLevel || "Understand")}</td>
          <td class="mono" style="text-align:right;">${item.timesAnswered}</td>
          <td class="mono" style="text-align:right;">${pDisplay}</td>
          <td class="mono" style="text-align:right;">${dDisplay}</td>
          <td><span class="badge ${healthBadge}">${escapeHtml(item.healthFlag)}</span></td>
          <td>
            <button type="button" class="btn btn-secondary btn-sm" onclick="openImproveModal('${escapeHtml(item.questionId)}', 'analytics')">
              ${Icons.sparkles} Improve question
            </button>
          </td>
        </tr>
      `;
      })
      .join("");
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="7" style="text-align:center; color:var(--danger);">${escapeHtml(err.message)}</td></tr>`;
  }
}

// Semantic Similarity Search Modal (pgvector)
function openSimilarSearchModal() {
  const input = document.getElementById("similar-search-input");
  const results = document.getElementById("similar-search-results");
  if (input) input.value = "";
  if (results) {
    results.innerHTML = `<p style="font-size:13px; color:var(--text-muted);">Uses 768-dimensional embeddings and cosine similarity to locate semantically related questions (&gt;85% triggers duplicate warnings).</p>`;
  }
  openModal("similar-search-modal");
}

function openSimilarSearchForQuestion(questionId) {
  const q =
    currentQuestions.find((item) => item.id === questionId) ||
    generatedQuestions.find((item) => item.id === questionId);
  const input = document.getElementById("similar-search-input");
  if (input) input.value = q?.question_text || "";
  openModal("similar-search-modal");
  runSimilarSearch({ questionId, query: q?.question_text || "" });
}

function setupSimilarSearchModal() {
  const form = document.getElementById("similar-search-form");
  if (!form) return;
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const query = document.getElementById("similar-search-input")?.value.trim() || "";
    if (!query) return;
    await runSimilarSearch({ query });
  });
}

async function runSimilarSearch({ query = "", questionId = null }) {
  const resultsEl = document.getElementById("similar-search-results");
  const btn = document.getElementById("similar-search-btn");
  if (btn) btn.disabled = true;
  if (resultsEl) {
    resultsEl.innerHTML = `<div style="text-align:center; padding:24px;"><span class="spinner"></span> Searching embedding space...</div>`;
  }

  try {
    const res = await fetch(`${API_BASE}/api/questions/similar`, {
      method: "POST",
      headers: { ...Auth.getHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ query, questionId, threshold: 0.35, limit: 10 }),
    });
    const data = await res.json();
    if (!data.success) {
      if (resultsEl) resultsEl.innerHTML = `<p style="color:var(--danger);">${escapeHtml(data.message || "Search failed")}</p>`;
      return;
    }

    const matches = data.matches || [];
    if (matches.length === 0) {
      if (resultsEl) resultsEl.innerHTML = `<p style="color:var(--text-muted); padding:14px;">No similar questions matched above cosine similarity 0.35.</p>`;
      return;
    }

    if (resultsEl) {
      resultsEl.innerHTML = matches
        .map((m) => {
          const pct = Math.round(Number(m.similarity || 0) * 100);
          const isDup = Number(m.similarity || 0) > 0.85;
          return `
          <div class="question-card" style="padding:14px; margin-bottom:10px;">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:6px; flex-wrap:wrap;">
              <div style="display:flex; gap:8px; align-items:center;">
                <span class="badge ${isDup ? "badge-rejected" : "badge-medium"}">${pct}% Cosine Match${isDup ? " (Duplicate Risk)" : ""}</span>
                <span class="badge badge-pending">${escapeHtml(m.difficulty || "Medium")}</span>
                ${m.bloom_level ? `<span class="badge badge-pending">${escapeHtml(m.bloom_level)}</span>` : ""}
              </div>
              <span style="font-size:12px; color:var(--text-muted);">${escapeHtml(m.status || "")}</span>
            </div>
            <div style="font-size:14px; font-weight:600; color:var(--text-main);">${escapeHtml(m.question_text)}</div>
            ${Array.isArray(m.topics) && m.topics.length ? `<div style="font-size:12px; color:var(--text-muted); margin-top:4px;">Topics: ${escapeHtml(m.topics.join(", "))}</div>` : ""}
          </div>
        `;
        })
        .join("");
    }
  } catch (err) {
    if (resultsEl) resultsEl.innerHTML = `<p style="color:var(--danger);">${escapeHtml(err.message)}</p>`;
  } finally {
    if (btn) btn.disabled = false;
  }
}

// Improve Question Modal (Teacher approves before saving)
async function openImproveModal(questionId, source = "bank") {
  improvingQuestionId = questionId;
  improvingSource = source;

  const loadingEl = document.getElementById("improve-loading-state");
  const contentEl = document.getElementById("improve-content-state");
  const approveBtn = document.getElementById("improve-approve-btn");

  if (loadingEl) loadingEl.style.display = "block";
  if (contentEl) contentEl.style.display = "none";
  if (approveBtn) approveBtn.disabled = true;
  openModal("improve-question-modal");

  try {
    const res = await fetch(`${API_BASE}/api/questions/${questionId}/improve`, {
      method: "POST",
      headers: { ...Auth.getHeaders(), "Content-Type": "application/json" },
    });
    const data = await res.json();

    if (!data.success) {
      showToast(data.message || "Could not generate improvement.", "error");
      closeModal("improve-question-modal");
      return;
    }

    const orig = data.original || {};
    const sug = data.suggestion || {};
    const metrics = data.itemStats || {};

    const rationaleEl = document.getElementById("improve-rationale-box");
    if (rationaleEl) {
      rationaleEl.innerHTML = `<strong>AI Distractor Critique:</strong> ${escapeHtml(sug.rationale || "Weak distractors tightened for clearer discrimination.")}${data.cached ? " <em>(Cached)</em>" : ""}`;
    }

    const origStem = document.getElementById("improve-orig-stem");
    if (origStem) origStem.textContent = orig.question_text || "";

    const origOpts = document.getElementById("improve-orig-options");
    if (origOpts) {
      origOpts.innerHTML = (orig.options || [])
        .map((o) => {
          const isKey = String(o).trim() === String(orig.correct_answer || "").trim();
          return `<li>${escapeHtml(o)}${isKey ? " <strong>(Key)</strong>" : ""}</li>`;
        })
        .join("");
    }

    const metricsEl = document.getElementById("improve-metrics-summary");
    if (metricsEl) {
      const pTxt = metrics.difficultyIndex !== null && metrics.difficultyIndex !== undefined ? Number(metrics.difficultyIndex).toFixed(2) : "N/A";
      const dTxt = metrics.discriminationIndex !== null && metrics.discriminationIndex !== undefined ? Number(metrics.discriminationIndex).toFixed(2) : "N/A";
      metricsEl.innerHTML = `
        <div><strong>Attempts:</strong> <span class="mono">${metrics.timesAnswered ?? 0}</span></div>
        <div><strong>Difficulty Index (p):</strong> <span class="mono">${pTxt}</span></div>
        <div><strong>Discrimination Index (D):</strong> <span class="mono">${dTxt}</span></div>
        <div><strong>Current Bloom:</strong> ${escapeHtml(orig.bloom_level || "Understand")}</div>
      `;
    }

    document.getElementById("improve-q-text").value = sug.question || orig.question_text || "";
    const sugOpts = Array.isArray(sug.options) && sug.options.length === 4 ? sug.options : orig.options || ["", "", "", ""];
    document.getElementById("improve-opt-0").value = sugOpts[0] || "";
    document.getElementById("improve-opt-1").value = sugOpts[1] || "";
    document.getElementById("improve-opt-2").value = sugOpts[2] || "";
    document.getElementById("improve-opt-3").value = sugOpts[3] || "";

    const matchIdx = sugOpts.findIndex((o) => String(o).trim() === String(sug.correctAnswer || orig.correct_answer || "").trim());
    const radio = document.getElementById(`improve-radio-${matchIdx >= 0 ? matchIdx : 0}`);
    if (radio) radio.checked = true;

    const bloomSel = document.getElementById("improve-bloom");
    if (bloomSel) bloomSel.value = sug.bloomLevel || orig.bloom_level || "Understand";

    document.getElementById("improve-explanation").value = sug.explanation || orig.explanation || "";

    if (loadingEl) loadingEl.style.display = "none";
    if (contentEl) contentEl.style.display = "block";
    if (approveBtn) approveBtn.disabled = false;
    loadAiUsageQuota();
  } catch (err) {
    showToast("Improve error: " + err.message, "error");
    closeModal("improve-question-modal");
  }
}

function setupImproveQuestionModal() {
  const form = document.getElementById("improve-question-form");
  const approveBtn = document.getElementById("improve-approve-btn");
  if (!form) return;

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!improvingQuestionId) return;

    const question_text = document.getElementById("improve-q-text").value.trim();
    const options = [
      document.getElementById("improve-opt-0").value.trim(),
      document.getElementById("improve-opt-1").value.trim(),
      document.getElementById("improve-opt-2").value.trim(),
      document.getElementById("improve-opt-3").value.trim(),
    ];
    const correctIdx = parseInt(document.querySelector('input[name="improve-correct-opt"]:checked')?.value || "0", 10);
    const correct_answer = options[correctIdx];
    const bloom_level = document.getElementById("improve-bloom")?.value || "Understand";
    const explanation = document.getElementById("improve-explanation").value.trim();

    if (approveBtn) {
      approveBtn.disabled = true;
      approveBtn.innerHTML = `<span class="spinner"></span> Saving...`;
    }

    try {
      const res = await fetch(`${API_BASE}/api/questions/${improvingQuestionId}`, {
        method: "PUT",
        headers: { ...Auth.getHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ question_text, options, correct_answer, bloom_level, explanation }),
      });
      const data = await res.json();
      if (data.success) {
        closeModal("improve-question-modal");
        showToast("Improved question approved and saved.", "success");

        if (improvingSource === "generated") {
          const target = generatedQuestions.find((q) => q.id === improvingQuestionId);
          if (target) {
            target.question_text = question_text;
            target.options = options;
            target.correct_answer = correct_answer;
            target.bloom_level = bloom_level;
            target.explanation = explanation;
            saveGeneratedReviewSession();
            renderGeneratedQuestionsReview();
          }
        }
        loadQuestions();
        loadItemAnalysisTable();
        loadTopicAnalytics();
      } else {
        showToast(data.message || "Failed to save improved question.", "error");
      }
    } catch (err) {
      showToast("Save failed: " + err.message, "error");
    } finally {
      if (approveBtn) {
        approveBtn.disabled = false;
        approveBtn.textContent = "Approve & Save";
      }
    }
  });
}
