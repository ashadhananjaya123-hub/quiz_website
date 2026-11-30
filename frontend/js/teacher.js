// Teacher Dashboard Logic - AI Quiz System
// Comprehensive Question Management, PDF Upload Review, Question Bank & Multi-Step Quiz Creation Wizard

// Global State
let currentQuestions = [];
let currentMaterials = [];
let editingQuestionId = null;
let editingSource = "bank"; // 'bank' or 'generated'

// Generated Review State
let generatedQuestions = [];
let genSelectedIds = new Set();

// Question Bank Pagination & Selection State
let qbPage = 1;
let qbPageSize = 20;
let qbTotal = 0;
let qbSelectedIds = new Set();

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
  materialScope: "all", // 'all' or array of material IDs
  poolCounts: { easy: 0, medium: 0, hard: 0, total: 0 },
  easyCount: 4,
  mediumCount: 4,
  hardCount: 2,
  previewQuestions: [],
};

// ====================================================================
// INITIALIZATION
// ====================================================================
document.addEventListener("DOMContentLoaded", () => {
  if (!Auth.protectPage("teacher")) return;

  setupNavigation();
  loadDashboardData();
  setupUploadForm();
  restoreGeneratedReviewSession();
  setupQuestionBankFilters();
  setupEditQuestionModal();
  setupQuizWizard();
  loadMaterialsList();
  loadTeacherQuizzesList();
});

// Sidebar Tab Navigation
function setupNavigation() {
  const navItems = document.querySelectorAll(".sidebar-nav .nav-item[data-section]");
  navItems.forEach((item) => {
    item.addEventListener("click", (e) => {
      e.preventDefault();
      const targetSection = item.getAttribute("data-section");

      navItems.forEach((n) => n.classList.remove("active"));
      item.classList.add("active");

      document.querySelectorAll(".tab-section").forEach((sec) => (sec.style.display = "none"));
      const activeSec = document.getElementById(targetSection);
      if (activeSec) activeSec.style.display = "block";

      // Refresh section-specific data
      if (targetSection === "dashboard-section") loadDashboardData();
      if (targetSection === "upload-section") loadMaterialsList();
      if (targetSection === "questions-section") {
        loadMaterialFilterOptions();
        loadQuestions();
        loadQBStats();
      }
      if (targetSection === "create-quiz-section") {
        initWizardData();
        loadTeacherQuizzesList();
      }
      if (targetSection === "analytics-section") loadTeacherAnalytics();
    });
  });
}

// Format Date Utility
function formatDate(isoStr) {
  if (!isoStr) return "N/A";
  try {
    const d = new Date(isoStr);
    return d.toLocaleDateString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return isoStr;
  }
}

// ====================================================================
// 1. DASHBOARD OVERVIEW & RECENT ACTIVITY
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
      <td style="font-weight: 600;">${a.studentName}</td>
      <td>${a.quizTitle}</td>
      <td><span class="badge ${a.percentage >= 50 ? "badge-approved" : "badge-rejected"}">${a.score}/${a.total} (${a.percentage}%)</span></td>
      <td><span class="badge ${a.status === "completed" ? "badge-approved" : "badge-pending"}">${a.status}</span></td>
      <td>${formatDate(a.date)}</td>
    </tr>
  `
    )
    .join("");
}

// ====================================================================
// 2. PDF UPLOAD & IMMEDIATE GENERATED QUESTIONS REVIEW
// ====================================================================
function setupUploadForm() {
  const form = document.getElementById("pdf-upload-form");
  const fileInput = document.getElementById("pdf-file-input");
  const fileNameDisplay = document.getElementById("file-name-display");
  const uploadBtn = document.getElementById("upload-submit-btn");

  if (!form || !fileInput) return;

  fileInput.addEventListener("change", () => {
    if (fileInput.files.length > 0) {
      const file = fileInput.files[0];
      if (!file.name.toLowerCase().endsWith(".pdf")) {
        showToast("Please select a valid PDF file.", "error");
        fileInput.value = "";
        fileNameDisplay.textContent = "";
        return;
      }
      fileNameDisplay.textContent = `Selected: ${file.name} (${(file.size / (1024 * 1024)).toFixed(2)} MB)`;
    } else {
      fileNameDisplay.textContent = "";
    }
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!fileInput.files.length) {
      showToast("Please choose a PDF document to upload.", "error");
      return;
    }

    const formData = new FormData(form);
    uploadBtn.disabled = true;
    uploadBtn.innerHTML = `<span class="spinner"></span> Processing with Gemini AI... (this may take 10-20 seconds)`;

    try {
      const res = await fetch(`${API_BASE}/api/materials/upload`, {
        method: "POST",
        headers: Auth.getHeaders(),
        body: formData,
      });
      const data = await res.json();

      if (data.success) {
        showToast(
          data.generatedQuestionsCount > 0
            ? `Uploaded! Generated ${data.generatedQuestionsCount} MCQs with Gemini. Please review them below.`
            : "PDF uploaded successfully!",
          "success"
        );
        form.reset();
        fileNameDisplay.textContent = "";
        loadMaterialsList();

        // Immediately display the generated questions for inspection
        if (data.questions && data.questions.length > 0) {
          generatedQuestions = data.questions;
          saveGeneratedReviewSession();
          renderGeneratedQuestionsReview();

          // Scroll to the review container
          const reviewCard = document.getElementById("generated-review-card");
          if (reviewCard) {
            reviewCard.scrollIntoView({ behavior: "smooth" });
          }
        }
      } else {
        showToast(data.message || "Failed to upload PDF.", "error");
      }
    } catch (err) {
      showToast("Server error during upload: " + err.message, "error");
    } finally {
      uploadBtn.disabled = false;
      uploadBtn.innerHTML = `<span>Upload & Generate MCQs</span>`;
    }
  });

  // Select all checkbox for generated questions
  const genSelectAll = document.getElementById("gen-select-all");
  if (genSelectAll) {
    genSelectAll.addEventListener("change", (e) => {
      const checked = e.target.checked;
      genSelectedIds.clear();
      if (checked) {
        generatedQuestions.forEach((q) => genSelectedIds.add(q.id));
      }
      document.querySelectorAll('input[name="gen-q-check"]').forEach((cb) => {
        cb.checked = checked;
      });
      updateGenSelectedCount();
    });
  }
}

function saveGeneratedReviewSession() {
  try {
    sessionStorage.setItem("teacher_generated_questions", JSON.stringify(generatedQuestions));
  } catch (e) {
    console.error("Failed to save generated review session:", e);
  }
}

function restoreGeneratedReviewSession() {
  try {
    const saved = sessionStorage.getItem("teacher_generated_questions");
    if (saved) {
      generatedQuestions = JSON.parse(saved);
      if (Array.isArray(generatedQuestions) && generatedQuestions.length > 0) {
        renderGeneratedQuestionsReview();
      }
    }
  } catch (e) {
    console.error("Failed to restore generated review session:", e);
  }
}

function renderGeneratedQuestionsReview() {
  const container = document.getElementById("generated-questions-list");
  if (!container) return;

  const total = generatedQuestions.length;
  const approved = generatedQuestions.filter((q) => q.status === "approved").length;
  const pending = generatedQuestions.filter((q) => q.status === "pending").length;
  const rejected = generatedQuestions.filter((q) => q.status === "rejected").length;

  document.getElementById("gen-stat-total").textContent = total;
  document.getElementById("gen-stat-approved").textContent = approved;
  document.getElementById("gen-stat-pending").textContent = pending;
  document.getElementById("gen-stat-rejected").textContent = rejected;

  if (total === 0) {
    container.innerHTML = `
      <div style="text-align: center; padding: 30px; color: var(--text-muted); background: #f8fafc; border-radius: var(--radius-md);">
        No generated questions currently in review. Upload a PDF or click "Generate More MCQs" below to generate questions.
      </div>`;
    updateGenSelectedCount();
    return;
  }

  container.innerHTML = generatedQuestions
    .map((q, idx) => {
      const diffClass =
        q.difficulty === "Easy" ? "badge-easy" : q.difficulty === "Medium" ? "badge-medium" : "badge-hard";
      const statusClass =
        q.status === "approved" ? "badge-approved" : q.status === "rejected" ? "badge-rejected" : "badge-pending";
      const isChecked = genSelectedIds.has(q.id);

      return `
      <div class="review-card ${isChecked ? "selected" : ""}" id="gen-card-${q.id}">
        <div class="review-card-top">
          <div style="display: flex; align-items: center; gap: 10px;">
            <input type="checkbox" name="gen-q-check" value="${q.id}" ${isChecked ? "checked" : ""} onchange="toggleGenQuestionSelect('${q.id}', this.checked)" style="width: 16px; height: 16px;" />
            <span class="review-card-qnum">Question ${idx + 1}</span>
            <span class="badge ${diffClass}">${q.difficulty}</span>
            <span class="badge ${statusClass}">${q.status}</span>
          </div>
          <div style="font-size: 12px; color: var(--text-muted);">
            ${q.study_materials?.title ? `Material: ${q.study_materials.title}` : ""}
          </div>
        </div>

        <div class="question-text" style="margin-bottom: 12px;">${escapeHtml(q.question_text)}</div>

        <div class="question-options-grid">
          ${(q.options || [])
            .map((opt, optIdx) => {
              const isCorrect = opt.trim() === (q.correct_answer || "").trim();
              const letter = String.fromCharCode(65 + optIdx);
              return `
                <div class="option-pill ${isCorrect ? "correct" : ""}">
                  <strong>[${letter}]</strong> ${escapeHtml(opt)} ${isCorrect ? "✓ (Correct)" : ""}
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
              ? `<button type="button" class="btn btn-success btn-sm" onclick="setGeneratedQuestionStatus('${q.id}', 'approved')">✓ Approve</button>`
              : `<button type="button" class="btn btn-secondary btn-sm" onclick="setGeneratedQuestionStatus('${q.id}', 'pending')">↩ Return to Pending</button>`
          }
          ${
            q.status !== "rejected"
              ? `<button type="button" class="btn btn-danger btn-sm" onclick="setGeneratedQuestionStatus('${q.id}', 'rejected')">✕ Reject</button>`
              : ""
          }
          <button type="button" class="btn btn-secondary btn-sm" onclick="openEditModal('${q.id}', 'generated')">✎ Edit</button>
          <button type="button" class="btn btn-secondary btn-sm" onclick="regenerateSingleQuestion('${q.id}', '${q.material_id || ""}')">🔄 Regenerate</button>
          <button type="button" class="btn btn-secondary btn-sm" style="color:var(--danger);" onclick="deleteGeneratedQuestion('${q.id}')">Delete</button>
        </div>
      </div>
    `;
    })
    .join("");

  updateGenSelectedCount();
}

function toggleGenQuestionSelect(id, checked) {
  if (checked) {
    genSelectedIds.add(id);
  } else {
    genSelectedIds.delete(id);
  }
  const card = document.getElementById(`gen-card-${id}`);
  if (card) {
    if (checked) card.classList.add("selected");
    else card.classList.remove("selected");
  }
  updateGenSelectedCount();
}

function updateGenSelectedCount() {
  const countSpan = document.getElementById("gen-selected-count");
  if (countSpan) {
    countSpan.textContent = `(${genSelectedIds.size} selected)`;
  }
  const selectAll = document.getElementById("gen-select-all");
  if (selectAll && generatedQuestions.length > 0) {
    selectAll.checked = genSelectedIds.size === generatedQuestions.length;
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

async function deleteGeneratedQuestion(id) {
  if (!confirm("Are you sure you want to delete this question?")) return;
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
}

async function regenerateSingleQuestion(oldQuestionId, materialId) {
  if (!materialId) {
    const oldQ = generatedQuestions.find((q) => q.id === oldQuestionId);
    materialId = oldQ?.material_id || "";
  }
  if (!materialId) {
    showToast("Cannot regenerate: no source material found.", "error");
    return;
  }

  showToast("Regenerating question with Gemini AI...", "info");
  try {
    const res = await fetch(`${API_BASE}/api/questions/generate`, {
      method: "POST",
      headers: { ...Auth.getHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ materialId, count: 1 }),
    });
    const data = await res.json();
    if (data.success && data.questions && data.questions.length > 0) {
      // Replace the old question or append
      const newQ = data.questions[0];
      const idx = generatedQuestions.findIndex((q) => q.id === oldQuestionId);
      if (idx !== -1) {
        // Optionally delete old question from database
        fetch(`${API_BASE}/api/questions/${oldQuestionId}`, {
          method: "DELETE",
          headers: Auth.getHeaders(),
        }).catch(console.error);

        generatedQuestions[idx] = newQ;
      } else {
        generatedQuestions.push(newQ);
      }
      saveGeneratedReviewSession();
      renderGeneratedQuestionsReview();
      loadQBStats();
      showToast("Question regenerated successfully!", "success");
    } else {
      showToast(data.message || "Failed to regenerate question", "error");
    }
  } catch (err) {
    showToast("Regeneration error: " + err.message, "error");
  }
}

// Bulk Actions for Generated Review
async function handleGenBulkApprove() {
  if (genSelectedIds.size === 0) {
    showToast("Please select at least one question to approve.", "warning");
    return;
  }
  await performBulkQuestionStatus(Array.from(genSelectedIds), "approved", true);
}

async function handleGenBulkReject() {
  if (genSelectedIds.size === 0) {
    showToast("Please select at least one question to reject.", "warning");
    return;
  }
  await performBulkQuestionStatus(Array.from(genSelectedIds), "rejected", true);
}

async function handleGenBulkDelete() {
  if (genSelectedIds.size === 0) {
    showToast("Please select at least one question to delete.", "warning");
    return;
  }
  if (!confirm(`Are you sure you want to delete ${genSelectedIds.size} selected questions?`)) return;

  try {
    const res = await fetch(`${API_BASE}/api/questions/bulk/delete`, {
      method: "POST",
      headers: { ...Auth.getHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ question_ids: Array.from(genSelectedIds) }),
    });
    const data = await res.json();
    if (data.success) {
      showToast(`Deleted ${data.deletedCount} questions.`, "success");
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

async function handleGenApproveAll() {
  if (generatedQuestions.length === 0) return;
  const allIds = generatedQuestions.map((q) => q.id);
  await performBulkQuestionStatus(allIds, "approved", true);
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
      showToast(`Updated ${data.updatedCount} questions to ${newStatus}.`, "success");
      const idSet = new Set(ids);
      if (isGeneratedReview) {
        generatedQuestions.forEach((q) => {
          if (idSet.has(q.id)) q.status = newStatus;
        });
        saveGeneratedReviewSession();
        renderGeneratedQuestionsReview();
      }
      loadQuestions();
      loadQBStats();
    } else {
      showToast(data.message || "Bulk status update failed", "error");
    }
  } catch (err) {
    showToast("Bulk status error: " + err.message, "error");
  }
}

// Materials List Handling
async function loadMaterialsList() {
  const listContainer = document.getElementById("materials-list-container");
  if (!listContainer) return;

  try {
    const res = await fetch(`${API_BASE}/api/materials`, { headers: Auth.getHeaders() });
    const data = await res.json();

    if (!data.success || !data.materials.length) {
      listContainer.innerHTML = `<p style="color:var(--text-muted); padding: 16px;">No study materials uploaded yet.</p>`;
      return;
    }

    currentMaterials = data.materials;
    loadMaterialFilterOptions();

    listContainer.innerHTML = data.materials
      .map(
        (m) => `
      <div style="display:flex; align-items:center; justify-content:space-between; padding:14px; border:1px solid var(--border-color); border-radius:var(--radius-md); margin-bottom:10px; background:white;">
        <div>
          <div style="font-weight:600; font-size:15px;">${escapeHtml(m.title)}</div>
          <div style="font-size:12px; color:var(--text-muted);">${escapeHtml(m.file_name)} • Uploaded ${formatDate(m.created_at)} • ${m.questionCount || 0} Questions</div>
        </div>
        <div style="display:flex; gap:8px;">
          <button type="button" class="btn btn-secondary btn-sm" onclick="triggerAIGeneration('${m.id}')">🤖 Generate More MCQs</button>
          <button type="button" class="btn btn-danger btn-sm" onclick="deleteMaterial('${m.id}')">Delete</button>
        </div>
      </div>
    `
      )
      .join("");
  } catch (err) {
    console.error("Materials load error:", err);
  }
}

async function triggerAIGeneration(materialId) {
  if (!materialId && currentMaterials.length > 0) {
    materialId = currentMaterials[0].id;
  }
  if (!materialId) {
    showToast("Please upload a PDF first to generate questions.", "warning");
    return;
  }

  const countStr = prompt("How many MCQs would you like Gemini to generate?", "5");
  if (!countStr) return;
  const count = parseInt(countStr, 10);
  if (isNaN(count) || count < 1) {
    showToast("Please enter a valid question count.", "error");
    return;
  }

  showToast("Gemini is reading the material and generating questions...", "info");
  try {
    const res = await fetch(`${API_BASE}/api/questions/generate`, {
      method: "POST",
      headers: { ...Auth.getHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ materialId, count }),
    });
    const data = await res.json();
    if (data.success && data.questions) {
      showToast(`Generated ${data.questions.length} new MCQs! Please review them below.`, "success");
      generatedQuestions = data.questions;
      saveGeneratedReviewSession();
      renderGeneratedQuestionsReview();
      loadMaterialsList();
      loadQBStats();

      // Switch to upload tab if on questions tab so user sees review immediately
      const uploadTab = document.querySelector('.sidebar-nav .nav-item[data-section="upload-section"]');
      if (uploadTab) uploadTab.click();
    } else {
      showToast(data.message || "Question generation failed.", "error");
    }
  } catch (err) {
    showToast("Error generating questions: " + err.message, "error");
  }
}

async function deleteMaterial(id) {
  if (!confirm("Are you sure you want to delete this study material?")) return;
  try {
    const res = await fetch(`${API_BASE}/api/materials/${id}`, {
      method: "DELETE",
      headers: Auth.getHeaders(),
    });
    const data = await res.json();
    if (data.success) {
      showToast("Material deleted.", "success");
      loadMaterialsList();
      loadMaterialFilterOptions();
      loadQuestions();
      loadQBStats();
    }
  } catch (err) {
    showToast("Delete error: " + err.message, "error");
  }
}

// ====================================================================
// 3. REBUILD QUESTION BANK (FILTERS, SEARCH, PAGINATION, BULK OPS)
// ====================================================================
function setupQuestionBankFilters() {
  const searchInput = document.getElementById("question-search-input");
  const statusFilter = document.getElementById("filter-status");
  const diffFilter = document.getElementById("filter-difficulty");
  const matFilter = document.getElementById("filter-material");
  const selectAll = document.getElementById("qb-select-all");

  let debounceTimer;
  if (searchInput) {
    searchInput.addEventListener("input", () => {
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        qbPage = 1;
        loadQuestions();
      }, 300);
    });
  }

  if (statusFilter) {
    statusFilter.addEventListener("change", () => {
      qbPage = 1;
      loadQuestions();
    });
  }

  if (diffFilter) {
    diffFilter.addEventListener("change", () => {
      qbPage = 1;
      loadQuestions();
    });
  }

  if (matFilter) {
    matFilter.addEventListener("change", () => {
      qbPage = 1;
      loadQuestions();
    });
  }

  if (selectAll) {
    selectAll.addEventListener("change", (e) => {
      const checked = e.target.checked;
      qbSelectedIds.clear();
      if (checked) {
        currentQuestions.forEach((q) => qbSelectedIds.add(q.id));
      }
      document.querySelectorAll('input[name="qb-q-check"]').forEach((cb) => {
        cb.checked = checked;
      });
      updateQBSelectedCount();
    });
  }
}

function loadMaterialFilterOptions() {
  const filterMaterial = document.getElementById("filter-material");
  const wizManualMat = document.getElementById("wiz-manual-mat");
  if (!filterMaterial) return;

  const optionsHtml =
    `<option value="all">All Source Materials</option>` +
    currentMaterials.map((m) => `<option value="${m.id}">${escapeHtml(m.title)}</option>`).join("");

  filterMaterial.innerHTML = optionsHtml;
  if (wizManualMat) wizManualMat.innerHTML = optionsHtml;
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

async function loadQuestions() {
  const status = document.getElementById("filter-status")?.value || "all";
  const difficulty = document.getElementById("filter-difficulty")?.value || "all";
  const materialId = document.getElementById("filter-material")?.value || "all";
  const search = document.getElementById("question-search-input")?.value || "";
  const container = document.getElementById("questions-container");

  if (!container) return;
  container.innerHTML = `<div style="text-align:center; padding: 40px;"><span class="spinner"></span> Loading questions...</div>`;

  try {
    const base = API_BASE || window.location.origin;
    const url = new URL(`${base}/api/questions`, window.location.origin);
    if (status !== "all") url.searchParams.append("status", status);
    if (difficulty !== "all") url.searchParams.append("difficulty", difficulty);
    if (materialId !== "all") url.searchParams.append("materialId", materialId);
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
      container.innerHTML = `<p style="color:var(--danger); padding:20px;">Failed to load questions: ${data.message}</p>`;
    }
  } catch (err) {
    container.innerHTML = `<p style="color:var(--danger); padding:20px;">Failed to load questions: ${err.message}</p>`;
  }
}

function renderQuestionBankList() {
  const container = document.getElementById("questions-container");
  if (!container) return;

  if (currentQuestions.length === 0) {
    container.innerHTML = `
      <div style="text-align:center; padding: 40px; background:white; border-radius:var(--radius-md); border:1px solid var(--border-color);">
        <p style="color:var(--text-muted); font-size:16px;">No questions found matching your filter criteria.</p>
        <p style="font-size:13px; color:var(--text-light); margin-top:6px;">Upload a PDF to generate questions or adjust your search filters.</p>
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

      return `
      <div class="question-card ${isChecked ? "selected" : ""}" id="qb-card-${q.id}">
        <div class="question-header">
          <div style="display:flex; align-items:center; gap:10px;">
            <input type="checkbox" name="qb-q-check" value="${q.id}" ${isChecked ? "checked" : ""} onchange="toggleQBQuestionSelect('${q.id}', this.checked)" style="width: 16px; height: 16px;" />
            <span class="badge ${diffClass}">${q.difficulty}</span>
            <span class="badge ${statusClass}">${q.status}</span>
          </div>
          <div style="font-size:12px; color:var(--text-muted);">
            ${q.study_materials?.title ? `Material: ${escapeHtml(q.study_materials.title)}` : ""}
            ${q.created_at ? ` • ${formatDate(q.created_at)}` : ""}
          </div>
        </div>

        <div class="question-text">${escapeHtml(q.question_text)}</div>

        <div class="question-options-grid">
          ${(q.options || [])
            .map((opt, idx) => {
              const isCorrect = opt.trim() === (q.correct_answer || "").trim();
              const letter = String.fromCharCode(65 + idx);
              return `
                <div class="option-pill ${isCorrect ? "correct" : ""}">
                  <strong>[${letter}]</strong> ${escapeHtml(opt)} ${isCorrect ? "✓ (Correct)" : ""}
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
              ? `<button type="button" class="btn btn-success btn-sm" onclick="setQuestionStatus('${q.id}', 'approved')">✓ Approve</button>`
              : ""
          }
          ${
            q.status !== "rejected"
              ? `<button type="button" class="btn btn-danger btn-sm" onclick="setQuestionStatus('${q.id}', 'rejected')">✕ Reject</button>`
              : ""
          }
          ${
            q.status !== "pending"
              ? `<button type="button" class="btn btn-secondary btn-sm" onclick="setQuestionStatus('${q.id}', 'pending')">↩ Return to Pending</button>`
              : ""
          }
          <button type="button" class="btn btn-secondary btn-sm" onclick="openEditModal('${q.id}', 'bank')">✎ Edit</button>
          <button type="button" class="btn btn-secondary btn-sm" style="color:var(--danger);" onclick="deleteQuestion('${q.id}')">Delete</button>
        </div>
      </div>
    `;
    })
    .join("");

  updateQBSelectedCount();
}

function toggleQBQuestionSelect(id, checked) {
  if (checked) {
    qbSelectedIds.add(id);
  } else {
    qbSelectedIds.delete(id);
  }
  const card = document.getElementById(`qb-card-${id}`);
  if (card) {
    if (checked) card.classList.add("selected");
    else card.classList.remove("selected");
  }
  updateQBSelectedCount();
}

function updateQBSelectedCount() {
  const countSpan = document.getElementById("qb-selected-count");
  if (countSpan) {
    countSpan.textContent = `(${qbSelectedIds.size} selected)`;
  }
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

async function deleteQuestion(id) {
  if (!confirm("Are you sure you want to delete this question?")) return;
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
}

// Bulk Actions for Question Bank
async function handleQBBulkStatus(newStatus) {
  if (qbSelectedIds.size === 0) {
    showToast("Please select at least one question.", "warning");
    return;
  }
  await performBulkQuestionStatus(Array.from(qbSelectedIds), newStatus, false);
}

async function handleQBBulkDelete() {
  if (qbSelectedIds.size === 0) {
    showToast("Please select at least one question to delete.", "warning");
    return;
  }
  if (!confirm(`Are you sure you want to delete ${qbSelectedIds.size} selected questions?`)) return;

  try {
    const res = await fetch(`${API_BASE}/api/questions/bulk/delete`, {
      method: "POST",
      headers: { ...Auth.getHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ question_ids: Array.from(qbSelectedIds) }),
    });
    const data = await res.json();
    if (data.success) {
      showToast(`Deleted ${data.deletedCount} questions.`, "success");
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
    const optA = document.getElementById("edit-opt-0").value;
    const optB = document.getElementById("edit-opt-1").value;
    const optC = document.getElementById("edit-opt-2").value;
    const optD = document.getElementById("edit-opt-3").value;
    const correctRadio = document.querySelector('input[name="edit-correct-opt"]:checked')?.value;
    const difficulty = document.getElementById("edit-difficulty").value;
    const explanation = document.getElementById("edit-explanation").value;

    const options = [optA, optB, optC, optD];
    const correct_answer = options[parseInt(correctRadio, 10)];

    try {
      const res = await fetch(`${API_BASE}/api/questions/${editingQuestionId}`, {
        method: "PUT",
        headers: { ...Auth.getHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({
          question_text,
          options,
          correct_answer,
          difficulty,
          explanation,
        }),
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
            target.explanation = explanation;
            saveGeneratedReviewSession();
            renderGeneratedQuestionsReview();
          }
        }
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

  let q = null;
  if (source === "generated") {
    q = generatedQuestions.find((item) => item.id === id);
  } else {
    q = currentQuestions.find((item) => item.id === id);
  }

  if (!q) return;

  document.getElementById("edit-q-text").value = q.question_text || "";
  document.getElementById("edit-opt-0").value = q.options?.[0] || "";
  document.getElementById("edit-opt-1").value = q.options?.[1] || "";
  document.getElementById("edit-opt-2").value = q.options?.[2] || "";
  document.getElementById("edit-opt-3").value = q.options?.[3] || "";

  // Select correct answer radio
  const matchIdx = (q.options || []).findIndex((opt) => opt.trim() === (q.correct_answer || "").trim());
  const radioToSelect = document.getElementById(`radio-opt-${matchIdx >= 0 ? matchIdx : 0}`);
  if (radioToSelect) radioToSelect.checked = true;

  document.getElementById("edit-difficulty").value = q.difficulty || "Medium";
  document.getElementById("edit-explanation").value = q.explanation || "";

  openModal("edit-question-modal");
}

// ====================================================================
// 4. REBUILD QUIZ CREATION — 5-STEP MULTI-STEP WIZARD
// ====================================================================
let allApprovedQuestions = [];

function setupQuizWizard() {
  // Sync Step 1 total question input with Step 3 initial distribution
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
  // Distribute sensibly (approx 40% Easy, 40% Medium, 20% Hard)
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
  // Load all approved questions for manual chooser and pool calculations
  try {
    const res = await fetch(`${API_BASE}/api/questions?status=approved&limit=1000`, {
      headers: Auth.getHeaders(),
    });
    const data = await res.json();
    if (data.success) {
      allApprovedQuestions = data.questions || [];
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
    // Only allow stepping forward sequentially through validation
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
      // If user selected fewer or more questions than Step 1 total, sync totalQuestions to match manual selection
      if (wizardState.selectedManualIds.size !== wizardState.totalQuestions) {
        wizardState.totalQuestions = wizardState.selectedManualIds.size;
        document.getElementById("wiz-total-q").value = wizardState.totalQuestions;
        autoDistributeFromManualSelection();
      }
    } else if (wizardState.strategy === "hybrid") {
      if (wizardState.selectedManualIds.size === 0) {
        showToast("In Hybrid mode, please select at least 1 manual question to lock in.", "error");
        return false;
      }
      if (wizardState.selectedManualIds.size >= wizardState.totalQuestions) {
        showToast(
          `You selected ${wizardState.selectedManualIds.size} manual questions out of ${wizardState.totalQuestions} total. In Hybrid mode, select fewer than total to allow random pool selection.`,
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
    const target = wizardState.strategy === "hybrid"
      ? wizardState.totalQuestions - wizardState.selectedManualIds.size
      : wizardState.totalQuestions;

    if (sum !== target) {
      showToast(
        wizardState.strategy === "hybrid"
          ? `Random difficulty quotas sum (${sum}) must equal remaining spots (${target}).`
          : `Difficulty sum (${sum}) must exactly equal total questions (${target}).`,
        "error"
      );
      return false;
    }

    // Check pool shortages
    const pool = wizardState.poolCounts;
    let shortageMsg = "";
    if (easy > pool.easy) {
      shortageMsg += `Easy requested: ${easy}, but only ${pool.easy} available in pool. `;
    }
    if (med > pool.medium) {
      shortageMsg += `Medium requested: ${med}, but only ${pool.medium} available in pool. `;
    }
    if (hard > pool.hard) {
      shortageMsg += `Hard requested: ${hard}, but only ${pool.hard} available in pool. `;
    }

    if (shortageMsg) {
      showToast(`Shortage error: ${shortageMsg}`, "error");
      const alert = document.getElementById("wiz-shortage-alert");
      if (alert) {
        alert.style.display = "block";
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

  // Update Stepper Navigation
  for (let s = 1; s <= 5; s++) {
    const navItem = document.getElementById(`step-nav-${s}`);
    const panel = document.getElementById(`wizard-panel-${s}`);

    if (navItem) {
      navItem.classList.remove("active", "completed");
      if (s === step) {
        navItem.classList.add("active");
      } else if (s < step) {
        navItem.classList.add("completed");
      }
    }

    if (panel) {
      panel.classList.remove("active");
      if (s === step) panel.classList.add("active");
    }
  }

  // Step-specific initialization
  if (step === 2) {
    renderWizardManualQuestions();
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

// Strategy Switcher
function selectStrategy(strategy) {
  wizardState.strategy = strategy;

  // Update cards UI
  ["manual", "random", "hybrid"].forEach((s) => {
    const card = document.getElementById(`strat-card-${s}`);
    const radio = card?.querySelector('input[type="radio"]');
    if (card) {
      if (s === strategy) {
        card.classList.add("selected");
        if (radio) radio.checked = true;
      } else {
        card.classList.remove("selected");
        if (radio) radio.checked = false;
      }
    }
  });

  const manualView = document.getElementById("strat-manual-view");
  const poolView = document.getElementById("strat-pool-view");

  if (strategy === "manual") {
    if (manualView) manualView.style.display = "block";
    if (poolView) poolView.style.display = "none";
  } else if (strategy === "random") {
    if (manualView) manualView.style.display = "none";
    if (poolView) poolView.style.display = "block";
  } else if (strategy === "hybrid") {
    if (manualView) manualView.style.display = "block";
    if (poolView) poolView.style.display = "block";
  }

  updateWizardPoolCounts();
}

// Manual Questions Picker in Wizard Step 2
function renderWizardManualQuestions() {
  const container = document.getElementById("wiz-manual-questions-list");
  if (!container) return;

  const search = (document.getElementById("wiz-manual-search")?.value || "").toLowerCase();
  const diff = document.getElementById("wiz-manual-diff")?.value || "all";
  const mat = document.getElementById("wiz-manual-mat")?.value || "all";

  const filtered = allApprovedQuestions.filter((q) => {
    const matchSearch =
      !search ||
      q.question_text.toLowerCase().includes(search) ||
      (q.explanation || "").toLowerCase().includes(search);
    const matchDiff = diff === "all" || q.difficulty === diff;
    const matchMat = mat === "all" || q.material_id === mat;
    return matchSearch && matchDiff && matchMat;
  });

  // Update counter
  const counter = document.getElementById("wiz-manual-counter");
  if (counter) {
    counter.textContent = `Selected: ${wizardState.selectedManualIds.size} / ${wizardState.totalQuestions} questions`;
  }

  if (filtered.length === 0) {
    container.innerHTML = `<p style="color:var(--text-muted); padding:20px; text-align:center;">No approved questions match your criteria.</p>`;
    return;
  }

  container.innerHTML = filtered
    .map((q) => {
      const isSelected = wizardState.selectedManualIds.has(q.id);
      const diffClass =
        q.difficulty === "Easy" ? "badge-easy" : q.difficulty === "Medium" ? "badge-medium" : "badge-hard";

      return `
      <div style="display:flex; align-items:flex-start; gap:12px; padding:10px 14px; background:white; border:1px solid ${isSelected ? "var(--primary)" : "var(--border-color)"}; border-radius:var(--radius-sm); margin-bottom:8px; cursor:pointer;" onclick="toggleWizardManualSelect('${q.id}')">
        <input type="checkbox" ${isSelected ? "checked" : ""} style="margin-top:4px; width:16px; height:16px;" onclick="event.stopPropagation(); toggleWizardManualSelect('${q.id}')" />
        <div style="flex:1;">
          <div style="font-weight:600; font-size:14px; margin-bottom:4px;">${escapeHtml(q.question_text)}</div>
          <div style="display:flex; gap:8px; align-items:center; font-size:12px; color:var(--text-muted);">
            <span class="badge ${diffClass}" style="padding:2px 8px; font-size:11px;">${q.difficulty}</span>
            <span>Correct: <strong>${escapeHtml(q.correct_answer || "")}</strong></span>
            ${q.study_materials?.title ? `<span>• From: ${escapeHtml(q.study_materials.title)}</span>` : ""}
          </div>
        </div>
      </div>
    `;
    })
    .join("");
}

function toggleWizardManualSelect(id) {
  if (wizardState.selectedManualIds.has(id)) {
    wizardState.selectedManualIds.delete(id);
  } else {
    wizardState.selectedManualIds.add(id);
  }
  renderWizardManualQuestions();
  updateWizardPoolCounts();
}

// Pool Scope Materials Checklist
function renderWizardPoolMaterials() {
  const container = document.getElementById("wiz-pool-materials-list");
  if (!container) return;

  if (currentMaterials.length === 0) {
    container.innerHTML = `<span style="color:var(--text-muted); font-size:13px;">No materials found.</span>`;
    return;
  }

  container.innerHTML = `
    <label style="display:flex; align-items:center; gap:8px; font-weight:600; font-size:13px; cursor:pointer;">
      <input type="checkbox" id="wiz-pool-mat-all" checked onchange="toggleWizardPoolAllMaterials(this.checked)" style="width:16px; height:16px;" />
      <span>All Approved Materials (Entire Question Bank)</span>
    </label>
    <div style="margin-left: 24px; display:flex; flex-direction:column; gap:6px; margin-top:4px;">
      ${currentMaterials
        .map(
          (m) => `
        <label style="display:flex; align-items:center; gap:8px; font-size:13px; cursor:pointer;">
          <input type="checkbox" name="wiz-pool-mat" value="${m.id}" checked onchange="handleWizardPoolMaterialChecked()" style="width:14px; height:14px;" />
          <span>${escapeHtml(m.title)} (${m.questionCount || 0} questions)</span>
        </label>
      `
        )
        .join("")}
    </div>
  `;
}

function toggleWizardPoolAllMaterials(checked) {
  document.querySelectorAll('input[name="wiz-pool-mat"]').forEach((cb) => {
    cb.checked = checked;
  });
  updateWizardPoolCounts();
}

function handleWizardPoolMaterialChecked() {
  const allCbs = document.querySelectorAll('input[name="wiz-pool-mat"]');
  const checkedCbs = document.querySelectorAll('input[name="wiz-pool-mat"]:checked');
  const allMaster = document.getElementById("wiz-pool-mat-all");
  if (allMaster) {
    allMaster.checked = allCbs.length > 0 && allCbs.length === checkedCbs.length;
  }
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

  // If hybrid mode, exclude manually selected questions from the random pool
  if (wizardState.strategy === "hybrid") {
    poolQuestions = poolQuestions.filter((q) => !wizardState.selectedManualIds.has(q.id));
  } else if (wizardState.strategy === "manual") {
    // For manual mode, pool is exactly the questions user manually selected
    poolQuestions = allApprovedQuestions.filter((q) => wizardState.selectedManualIds.has(q.id));
  }

  const easy = poolQuestions.filter((q) => q.difficulty === "Easy").length;
  const med = poolQuestions.filter((q) => q.difficulty === "Medium").length;
  const hard = poolQuestions.filter((q) => q.difficulty === "Hard").length;

  wizardState.poolCounts = {
    easy,
    medium: med,
    hard,
    total: poolQuestions.length,
  };

  // Update UI badges
  const easyBadge = document.getElementById("pool-count-easy");
  const medBadge = document.getElementById("pool-count-medium");
  const hardBadge = document.getElementById("pool-count-hard");
  const totalBadge = document.getElementById("pool-count-total");

  if (easyBadge) easyBadge.textContent = `Easy: ${easy} available`;
  if (medBadge) medBadge.textContent = `Medium: ${med} available`;
  if (hardBadge) hardBadge.textContent = `Hard: ${hard} available`;
  if (totalBadge) totalBadge.textContent = `Total Pool: ${poolQuestions.length}`;

  // Update hints in Step 3
  const easyHint = document.getElementById("wiz-easy-pool-hint");
  const medHint = document.getElementById("wiz-medium-pool-hint");
  const hardHint = document.getElementById("wiz-hard-pool-hint");

  if (easyHint) easyHint.textContent = `Available: ${easy}`;
  if (medHint) medHint.textContent = `Available: ${med}`;
  if (hardHint) hardHint.textContent = `Available: ${hard}`;
}

// Step 3: Difficulty Input Change Handler & Live Validation
function handleDifficultyInputChanged() {
  const easy = parseInt(document.getElementById("wiz-easy")?.value, 10) || 0;
  const med = parseInt(document.getElementById("wiz-medium")?.value, 10) || 0;
  const hard = parseInt(document.getElementById("wiz-hard")?.value, 10) || 0;
  const sum = easy + med + hard;
  const target = wizardState.strategy === "hybrid"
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
    shortageMsg += `Easy requested: ${easy}, but only ${pool.easy} available in pool. `;
  }
  if (med > pool.medium) {
    hasShortage = true;
    shortageMsg += `Medium requested: ${med}, but only ${pool.medium} available in pool. `;
  }
  if (hard > pool.hard) {
    hasShortage = true;
    shortageMsg += `Hard requested: ${hard}, but only ${pool.hard} available in pool. `;
  }

  if (hasShortage) {
    if (shortageAlert) {
      shortageAlert.style.display = "block";
      document.getElementById("wiz-shortage-text").textContent = shortageMsg;
    }
  } else {
    if (shortageAlert) shortageAlert.style.display = "none";
  }

  if (sum === target && !hasShortage) {
    if (statusBadge)
      statusBadge.innerHTML = `<span class="badge badge-approved">✓ Counts Match Target (${target})</span>`;
    if (nextBtn) nextBtn.disabled = false;
  } else {
    if (statusBadge)
      statusBadge.innerHTML = `<span class="badge badge-rejected">✕ Sum (${sum}) does not match Target (${target})</span>`;
    if (nextBtn) nextBtn.disabled = true;
  }
}

// Step 4: Preview Questions & Re-randomize
async function fetchQuizPreview() {
  const listContainer = document.getElementById("wiz-preview-list");
  const summaryBar = document.getElementById("wiz-preview-summary-bar");
  if (!listContainer) return;

  listContainer.innerHTML = `<div style="text-align: center; padding: 40px;"><span class="spinner"></span> Loading preview from server...</div>`;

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
      listContainer.innerHTML = `<p style="color:var(--danger); padding:20px;">Preview failed: ${data.message}</p>`;
      if (summaryBar) summaryBar.textContent = `Preview error: ${data.message}`;
    }
  } catch (err) {
    listContainer.innerHTML = `<p style="color:var(--danger); padding:20px;">Preview error: ${err.message}</p>`;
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
      <div class="review-stat-pill">Previewing: <strong>${wizardState.previewQuestions.length}</strong> questions</div>
      <div class="review-stat-pill pool-badge easy">Easy: <strong>${easy}</strong></div>
      <div class="review-stat-pill pool-badge medium">Medium: <strong>${med}</strong></div>
      <div class="review-stat-pill pool-badge hard">Hard: <strong>${hard}</strong></div>
      <div class="review-stat-pill" style="margin-left:auto; color:var(--text-muted); font-size:12px;">Strategy: <strong>${wizardState.strategy.toUpperCase()}</strong></div>
    `;
  }

  listContainer.innerHTML = wizardState.previewQuestions
    .map((q, idx) => {
      const diffClass =
        q.difficulty === "Easy" ? "badge-easy" : q.difficulty === "Medium" ? "badge-medium" : "badge-hard";

      return `
      <div class="review-card" style="margin-bottom:8px;">
        <div class="review-card-top">
          <div style="display:flex; align-items:center; gap:8px;">
            <span class="review-card-qnum">#${idx + 1}</span>
            <span class="badge ${diffClass}">${q.difficulty}</span>
          </div>
          <div style="font-size:12px; color:var(--text-muted);">
            ${q.study_materials?.title ? `Material: ${escapeHtml(q.study_materials.title)}` : ""}
          </div>
        </div>

        <div class="question-text" style="font-size:14px; margin-bottom:8px;">${escapeHtml(q.question_text)}</div>

        <div class="question-options-grid" style="margin:8px 0;">
          ${(q.options || [])
            .map((opt, optIdx) => {
              const isCorrect = opt.trim() === (q.correct_answer || "").trim();
              const letter = String.fromCharCode(65 + optIdx);
              return `
                <div class="option-pill ${isCorrect ? "correct" : ""}" style="font-size:12px; padding:6px 10px;">
                  <strong>[${letter}]</strong> ${escapeHtml(opt)} ${isCorrect ? "✓ (Correct)" : ""}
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

// Step 5: Confirmation & Submission
function renderConfirmationSummary() {
  const container = document.getElementById("wiz-confirmation-details");
  if (!container) return;

  const stratLabel =
    wizardState.strategy === "manual"
      ? "Manual Selection (Teacher Hand-Picked)"
      : wizardState.strategy === "random"
      ? "Random Selection from Eligible Pool"
      : "Hybrid Selection (Manual + Random Pool)";

  container.innerHTML = `
    <div style="display:grid; grid-template-columns:1fr 1fr; gap:16px;">
      <div>
        <div style="font-size:12px; color:var(--text-muted); text-transform:uppercase; font-weight:700;">Quiz Title</div>
        <div style="font-size:16px; font-weight:700; color:var(--text-main); margin-top:2px;">${escapeHtml(wizardState.title)}</div>
      </div>

      <div>
        <div style="font-size:12px; color:var(--text-muted); text-transform:uppercase; font-weight:700;">Selection Strategy</div>
        <div style="font-size:15px; font-weight:600; color:var(--primary); margin-top:2px;">${stratLabel}</div>
      </div>

      <div>
        <div style="font-size:12px; color:var(--text-muted); text-transform:uppercase; font-weight:700;">Duration & Availability</div>
        <div style="font-size:14px; margin-top:2px;">
          ⏱️ <strong>${wizardState.duration} Minutes</strong> • 
          Status: <span class="badge ${wizardState.isPublished ? "badge-approved" : "badge-pending"}">${wizardState.isPublished ? "Published" : "Draft"}</span>
        </div>
      </div>

      <div>
        <div style="font-size:12px; color:var(--text-muted); text-transform:uppercase; font-weight:700;">Difficulty Distribution</div>
        <div style="display:flex; gap:8px; margin-top:4px;">
          <span class="pool-badge easy">${wizardState.easyCount} Easy</span>
          <span class="pool-badge medium">${wizardState.mediumCount} Medium</span>
          <span class="pool-badge hard">${wizardState.hardCount} Hard</span>
          <span class="pool-badge" style="background:#f1f5f9; color:var(--text-main); font-weight:700;">Total: ${wizardState.totalQuestions}</span>
        </div>
      </div>
    </div>

    ${
      wizardState.description
        ? `
      <div style="margin-top:16px; padding-top:12px; border-top:1px dashed var(--border-color);">
        <div style="font-size:12px; color:var(--text-muted); font-weight:700;">Instructions / Description:</div>
        <div style="font-size:13px; color:var(--text-main); margin-top:4px;">${escapeHtml(wizardState.description)}</div>
      </div>
    `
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
      showToast("Quiz created successfully!", "success");
      if (successContainer) {
        successContainer.style.display = "block";
        document.getElementById("wiz-success-message").textContent = `"${wizardState.title}" with ${wizardState.totalQuestions} questions is saved and ready for students!`;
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
    showToast("Server error creating quiz: " + err.message, "error");
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.innerHTML = `🚀 Confirm & Create Quiz`;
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
  const card = document.getElementById("existing-quizzes-card");
  if (card) {
    card.scrollIntoView({ behavior: "smooth" });
  }
}

// ====================================================================
// 5. EXISTING QUIZZES LIST & ANALYTICS DEEP DIVE
// ====================================================================
async function loadTeacherQuizzesList() {
  const container = document.getElementById("teacher-quizzes-list");
  if (!container) return;

  try {
    const res = await fetch(`${API_BASE}/api/quizzes/teacher`, { headers: Auth.getHeaders() });
    const data = await res.json();

    if (!data.success || !data.quizzes.length) {
      container.innerHTML = `<p style="color:var(--text-muted); padding:16px;">No quizzes created yet.</p>`;
      return;
    }

    container.innerHTML = data.quizzes
      .map(
        (q) => `
      <div style="background:white; border:1px solid var(--border-color); border-radius:var(--radius-md); padding:18px; margin-bottom:12px; display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:12px;">
        <div>
          <div style="font-weight:700; font-size:16px;">${escapeHtml(q.title)}</div>
          <div style="font-size:13px; color:var(--text-muted); margin-top:3px;">
            ${q.total_questions} Questions (${q.easy_count} Easy, ${q.medium_count} Med, ${q.hard_count} Hard) • ${q.duration_minutes} Mins • 
            Status: <span class="badge ${q.is_published ? "badge-approved" : "badge-pending"}">${q.is_published ? "Published" : "Draft"}</span>
            ${q.selection_strategy ? `• Strategy: <strong>${q.selection_strategy.toUpperCase()}</strong>` : ""}
          </div>
          <div style="font-size:12px; color:var(--text-light); margin-top:4px;">
            Submissions: ${q.completedCount || 0} • Avg Score: ${q.averageScorePercentage !== null ? q.averageScorePercentage + "%" : "N/A"}
          </div>
        </div>
        <div style="display:flex; gap:8px;">
          <button type="button" class="btn btn-secondary btn-sm" onclick="toggleQuizPublish('${q.id}', ${!q.is_published})">
            ${q.is_published ? "Unpublish" : "Publish"}
          </button>
          <button type="button" class="btn btn-secondary btn-sm" onclick="viewQuizDeepAnalytics('${q.id}')">Analytics</button>
          <button type="button" class="btn btn-danger btn-sm" onclick="deleteQuiz('${q.id}')">Delete</button>
        </div>
      </div>
    `
      )
      .join("");
  } catch (err) {
    console.error("Quiz load error:", err);
  }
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

async function deleteQuiz(id) {
  if (!confirm("Are you sure you want to delete this quiz?")) return;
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

async function loadTeacherAnalytics() {
  loadDashboardData();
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
    if (!modalBody) return;

    modalBody.innerHTML = `
      <div style="margin-bottom:16px;">
        <h3 style="font-size:18px;">${escapeHtml(data.quiz.title)}</h3>
        <p style="font-size:13px; color:var(--text-muted);">${data.quiz.totalQuestions} Questions • ${data.quiz.durationMinutes} Minutes</p>
      </div>

      <div class="stats-grid" style="grid-template-columns: repeat(3, 1fr); margin-bottom:20px;">
        <div class="stat-card" style="padding:14px;">
          <div class="stat-info">
            <div class="stat-label">Average Score</div>
            <div class="stat-value" style="font-size:22px;">${data.stats.averageScore}%</div>
          </div>
        </div>
        <div class="stat-card" style="padding:14px;">
          <div class="stat-info">
            <div class="stat-label">Highest Score</div>
            <div class="stat-value" style="font-size:22px; color:var(--success);">${data.stats.highestScore}%</div>
          </div>
        </div>
        <div class="stat-card" style="padding:14px;">
          <div class="stat-info">
            <div class="stat-label">Submissions</div>
            <div class="stat-value" style="font-size:22px;">${data.stats.totalCompleted}</div>
          </div>
        </div>
      </div>

      <h4 style="font-size:14px; margin-bottom:8px;">Question-Level Performance</h4>
      <div class="table-responsive" style="max-height:220px; overflow-y:auto; margin-bottom:20px;">
        <table class="table">
          <thead>
            <tr>
              <th>Question</th>
              <th>Difficulty</th>
              <th>Accuracy Rate</th>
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
                  <td style="font-size:13px;">${escapeHtml((qp.questionText || "").substring(0, 60))}...</td>
                  <td><span class="badge ${qp.difficulty === "Easy" ? "badge-easy" : qp.difficulty === "Medium" ? "badge-medium" : "badge-hard"}">${qp.difficulty}</span></td>
                  <td><strong>${qp.accuracyPercentage}%</strong> (${qp.timesAnswered} attempts)</td>
                </tr>
              `
                    )
                    .join("")
            }
          </tbody>
        </table>
      </div>

      <h4 style="font-size:14px; margin-bottom:8px;">Student Submissions</h4>
      <div class="table-responsive" style="max-height:180px; overflow-y:auto;">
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
                  <td>${formatDate(sub.completedAt)}</td>
                </tr>
              `
                    )
                    .join("")
            }
          </tbody>
        </table>
      </div>
    `;

    openModal("quiz-analytics-modal");
  } catch (err) {
    showToast("Analytics error: " + err.message, "error");
  }
}

// XSS Sanitizer Helper
function escapeHtml(str) {
  if (!str) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}
