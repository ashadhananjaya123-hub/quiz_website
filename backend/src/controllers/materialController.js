import fs from "fs";
import { supabaseAdmin, isSupabaseConfigured } from "../config/supabase.js";
import { generateMCQsFromPDF } from "../services/geminiService.js";
import { localStore } from "../services/localStore.js";

/**
 * Encodes folder & sort metadata cleanly inside material title when stored in Supabase
 * so no external schema changes are required, while localStore also stores native fields.
 */
export function parseMaterialMeta(mat) {
  if (!mat) return mat;
  let cleanTitle = mat.title || "";
  let meta = {};
  const match = cleanTitle.match(/^<!--mat-meta:(.*?)-->([\s\S]*)$/);
  if (match) {
    try {
      meta = JSON.parse(match[1]);
      cleanTitle = match[2];
    } catch {}
  }
  const folder = String(mat.folder || meta.folder || "General").trim() || "General";
  const sortOrder = typeof mat.sort_order === "number" ? mat.sort_order : typeof meta.sort_order === "number" ? meta.sort_order : 0;

  return {
    ...mat,
    title: cleanTitle,
    folder,
    sort_order: sortOrder,
  };
}

export function encodeMaterialTitle(title, folder = "General", sortOrder = 0) {
  const cleanTitle = String(title || "").replace(/^<!--mat-meta:.*?-->/, "").trim();
  const cleanFolder = String(folder || "General").trim() || "General";
  if (isSupabaseConfigured) {
    return `<!--mat-meta:${JSON.stringify({ folder: cleanFolder, sort_order: sortOrder })}-->${cleanTitle}`;
  }
  return cleanTitle;
}

function ensureFolderExistsLocal(teacherId, folderName) {
  const clean = String(folderName || "").trim();
  if (!clean || clean === "General") return;
  const existing = localStore
    .get("folders")
    .find((f) => f.teacher_id === teacherId && f.name.toLowerCase() === clean.toLowerCase());
  if (!existing) {
    localStore.insert("folders", { teacher_id: teacherId, name: clean });
  }
}

async function processSingleUploadedFile(file, {
  title,
  folder,
  generateQuestions,
  questionCount,
  difficultyPreference,
  customInstructions,
  autoApprove,
  teacherId,
}) {
  const cleanFolder = String(folder || "General").trim() || "General";
  const cleanTitle = String(title || file.originalname.replace(/\.[^/.]+$/, "")).trim() || "Untitled Material";
  let storagePath = `materials/${Date.now()}_${file.originalname}`;
  let fileUrl = "";

  if (isSupabaseConfigured) {
    const fileBuffer = fs.readFileSync(file.path);
    const { error: storageError } = await supabaseAdmin.storage
      .from("study-materials")
      .upload(storagePath, fileBuffer, {
        contentType: file.mimetype || "application/pdf",
        upsert: true,
      });

    if (storageError) {
      console.warn("Storage upload notice:", storageError.message);
    }

    const { data: publicUrlData } = supabaseAdmin.storage
      .from("study-materials")
      .getPublicUrl(storagePath);
    fileUrl = publicUrlData?.publicUrl || "";
  } else {
    fileUrl = `/uploads/${file.filename}`;
    ensureFolderExistsLocal(teacherId, cleanFolder);
  }

  let materialRecord = null;
  if (isSupabaseConfigured) {
    const { data: material, error: dbError } = await supabaseAdmin
      .from("study_materials")
      .insert({
        teacher_id: teacherId,
        title: encodeMaterialTitle(cleanTitle, cleanFolder, 0),
        file_name: file.originalname,
        file_url: fileUrl,
        storage_path: storagePath,
        file_size: file.size,
      })
      .select()
      .single();

    if (dbError) {
      throw new Error("Failed to record study material in database: " + dbError.message);
    }
    materialRecord = parseMaterialMeta(material);
  } else {
    const existingInFolder = localStore
      .get("materials")
      .filter((m) => m.teacher_id === teacherId && (m.folder || "General") === cleanFolder);
    const maxOrder = existingInFolder.reduce((max, m) => Math.max(max, m.sort_order || 0), 0);
    const localMat = localStore.insert("materials", {
      teacher_id: teacherId,
      title: cleanTitle,
      folder: cleanFolder,
      sort_order: maxOrder + 1,
      file_name: file.originalname,
      file_url: fileUrl,
      storage_path: storagePath,
      file_size: file.size,
      local_file_path: file.path,
    });
    materialRecord = parseMaterialMeta(localMat);
  }

  const materialId = materialRecord.id;
  let generatedQuestions = [];

  if (generateQuestions) {
    try {
      const aiQuestions = await generateMCQsFromPDF(file.path, {
        count: questionCount,
        customInstructions,
        difficultyPreference,
      });

      const statusVal = autoApprove ? "approved" : "pending";
      const rowsToInsert = aiQuestions.map((q) => ({
        material_id: materialId,
        teacher_id: teacherId,
        question_text: q.question,
        options: q.options,
        correct_answer: q.correctAnswer,
        difficulty: q.difficulty,
        explanation: q.explanation,
        status: statusVal,
      }));

      if (isSupabaseConfigured && materialId) {
        const { data: insertedQuestions, error: qError } = await supabaseAdmin
          .from("questions")
          .insert(rowsToInsert)
          .select();

        if (!qError && insertedQuestions) {
          generatedQuestions = insertedQuestions.map((q) => ({
            ...q,
            study_materials: { id: materialId, title: cleanTitle, folder: cleanFolder },
          }));
        }
      } else {
        generatedQuestions = localStore.insertMany("questions", rowsToInsert).map((q) => ({
          ...q,
          study_materials: { id: materialId, title: cleanTitle, folder: cleanFolder },
        }));
      }
    } catch (aiError) {
      console.error("AI Generation Warning during upload:", aiError.message);
    }
  }

  if (isSupabaseConfigured) {
    try {
      if (fs.existsSync(file.path)) fs.unlinkSync(file.path);
    } catch {}
  }

  return {
    material: {
      ...materialRecord,
      questionCount: generatedQuestions.length,
    },
    questions: generatedQuestions,
  };
}

/**
 * Controller: Handles single PDF upload.
 */
export async function uploadMaterial(req, res) {
  const file = req.file;
  if (!file) {
    return res.status(400).json({ success: false, message: "No PDF file provided." });
  }

  const title = (req.body.title || file.originalname.replace(/\.[^/.]+$/, "")).trim();
  const folder = (req.body.folder || "General").trim() || "General";
  const generateQuestions = req.body.generateQuestions === "true" || req.body.generateQuestions === true;
  const questionCount = Math.min(25, Math.max(1, parseInt(req.body.questionCount, 10) || 5));
  const difficultyPreference = req.body.difficultyPreference || "Balanced";
  const customInstructions = req.body.customInstructions || "";
  const autoApprove = req.body.autoApprove === "true" || req.body.autoApprove === true;
  const teacherId = req.profile?.id || "default_teacher";

  try {
    const result = await processSingleUploadedFile(file, {
      title,
      folder,
      generateQuestions,
      questionCount,
      difficultyPreference,
      customInstructions,
      autoApprove,
      teacherId,
    });

    return res.status(201).json({
      success: true,
      message: "Study material uploaded successfully.",
      material: result.material,
      generatedQuestionsCount: result.questions.length,
      questions: result.questions,
    });
  } catch (error) {
    console.error("Upload error:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "Failed to process PDF upload.",
    });
  }
}

/**
 * Controller: Handles multi-file PDF upload into a Subject Folder.
 */
export async function uploadBatchMaterials(req, res) {
  const files = req.files || [];
  if (!files.length) {
    return res.status(400).json({ success: false, message: "Please select at least one PDF file." });
  }

  const folder = (req.body.folder || "General").trim() || "General";
  const baseTitle = (req.body.title || "").trim();
  const generateQuestions = req.body.generateQuestions === "true" || req.body.generateQuestions === true;
  const questionCount = Math.min(20, Math.max(1, parseInt(req.body.questionCount, 10) || 5));
  const difficultyPreference = req.body.difficultyPreference || "Balanced";
  const customInstructions = req.body.customInstructions || "";
  const autoApprove = req.body.autoApprove === "true" || req.body.autoApprove === true;
  const teacherId = req.profile?.id || "default_teacher";

  try {
    const uploadedMaterials = [];
    const allGeneratedQuestions = [];

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const fileStem = file.originalname.replace(/\.[^/.]+$/, "");
      const title =
        files.length === 1 && baseTitle
          ? baseTitle
          : baseTitle
          ? `${baseTitle} — ${fileStem}`
          : fileStem;

      const result = await processSingleUploadedFile(file, {
        title,
        folder,
        generateQuestions,
        questionCount,
        difficultyPreference,
        customInstructions,
        autoApprove,
        teacherId,
      });

      uploadedMaterials.push(result.material);
      allGeneratedQuestions.push(...result.questions);
    }

    return res.status(201).json({
      success: true,
      message: `Uploaded ${uploadedMaterials.length} file(s) to "${folder}" and generated ${allGeneratedQuestions.length} MCQs.`,
      folder,
      uploadedCount: uploadedMaterials.length,
      materials: uploadedMaterials,
      generatedQuestionsCount: allGeneratedQuestions.length,
      questions: allGeneratedQuestions,
    });
  } catch (error) {
    console.error("Batch upload error:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "Failed to process batch upload.",
    });
  }
}

/**
 * Controller: Get all subject folders for the teacher with file & question counts.
 */
export async function getFolders(req, res) {
  const teacherId = req.profile?.id || "default_teacher";

  try {
    let materials = [];
    let questions = [];
    let storedFolders = [];

    if (!isSupabaseConfigured) {
      materials = localStore
        .get("materials")
        .filter((m) => m.teacher_id === teacherId)
        .map(parseMaterialMeta);
      questions = localStore.get("questions").filter((q) => q.teacher_id === teacherId);
      storedFolders = localStore.get("folders").filter((f) => f.teacher_id === teacherId);
    } else {
      const { data: mats } = await supabaseAdmin
        .from("study_materials")
        .select("*")
        .eq("teacher_id", teacherId);
      materials = (mats || []).map(parseMaterialMeta);

      const { data: qs } = await supabaseAdmin
        .from("questions")
        .select("id, material_id, status")
        .eq("teacher_id", teacherId);
      questions = qs || [];
    }

    const matFolderMap = new Map(materials.map((m) => [m.id, m.folder]));
    const folderMap = new Map();

    const ensureEntry = (name) => {
      if (!folderMap.has(name)) {
        folderMap.set(name, {
          name,
          fileCount: 0,
          questionCount: 0,
          approvedCount: 0,
        });
      }
      return folderMap.get(name);
    };

    ensureEntry("General");
    storedFolders.forEach((f) => ensureEntry(f.name));
    materials.forEach((m) => {
      const entry = ensureEntry(m.folder || "General");
      entry.fileCount += 1;
    });
    questions.forEach((q) => {
      if (!q.material_id) return;
      const folderName = matFolderMap.get(q.material_id);
      if (!folderName) return;
      const entry = ensureEntry(folderName);
      entry.questionCount += 1;
      if (q.status === "approved") entry.approvedCount += 1;
    });

    const folders = Array.from(folderMap.values()).sort((a, b) => {
      if (a.name === "General") return -1;
      if (b.name === "General") return 1;
      return a.name.localeCompare(b.name);
    });

    return res.json({ success: true, folders });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
}

/**
 * Controller: Create a new subject folder.
 */
export async function createFolder(req, res) {
  const teacherId = req.profile?.id || "default_teacher";
  const name = String(req.body?.name || "").trim();

  if (!name || name.length > 60) {
    return res.status(400).json({ success: false, message: "Folder name is required (max 60 characters)." });
  }

  try {
    if (!isSupabaseConfigured) {
      const exists = localStore
        .get("folders")
        .find((f) => f.teacher_id === teacherId && f.name.toLowerCase() === name.toLowerCase());
      if (exists) {
        return res.json({ success: true, folder: exists, message: "Folder already exists." });
      }
      const created = localStore.insert("folders", { teacher_id: teacherId, name });
      return res.status(201).json({ success: true, folder: created, message: `Folder "${name}" created.` });
    }

    return res.status(201).json({
      success: true,
      folder: { name },
      message: `Folder "${name}" ready. Upload files into it to persist.`,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
}

/**
 * Controller: Get all study materials for the logged-in teacher, with optional folder & sort.
 */
export async function getMaterials(req, res) {
  try {
    const teacherId = req.profile?.id || "default_teacher";
    const { folder, sort = "newest" } = req.query;

    let rawMats = [];
    let allQs = [];

    if (!isSupabaseConfigured) {
      rawMats = localStore
        .get("materials")
        .filter((m) => m.teacher_id === teacherId)
        .map(parseMaterialMeta);
      allQs = localStore.get("questions").filter((q) => q.teacher_id === teacherId);
    } else {
      const { data: materials, error } = await supabaseAdmin
        .from("study_materials")
        .select("*")
        .eq("teacher_id", teacherId)
        .order("created_at", { ascending: false });

      if (error) {
        return res.status(500).json({ success: false, message: error.message });
      }
      rawMats = (materials || []).map(parseMaterialMeta);

      const { data: qs } = await supabaseAdmin
        .from("questions")
        .select("id, material_id, status")
        .eq("teacher_id", teacherId);
      allQs = qs || [];
    }

    let enriched = rawMats.map((m) => {
      const matQs = allQs.filter((q) => q.material_id === m.id);
      return {
        ...m,
        questionCount: matQs.length,
        approvedCount: matQs.filter((q) => q.status === "approved").length,
        pendingCount: matQs.filter((q) => q.status === "pending").length,
      };
    });

    if (folder && folder !== "all") {
      enriched = enriched.filter((m) => (m.folder || "General") === folder);
    }

    enriched.sort((a, b) => {
      if (sort === "oldest") return new Date(a.created_at) - new Date(b.created_at);
      if (sort === "name") return (a.title || "").localeCompare(b.title || "");
      if (sort === "questions") return (b.questionCount || 0) - (a.questionCount || 0);
      if (sort === "manual") return (a.sort_order || 0) - (b.sort_order || 0);
      return new Date(b.created_at) - new Date(a.created_at);
    });

    return res.json({ success: true, materials: enriched });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
}

/**
 * Controller: Update material folder, title, or sort_order.
 */
export async function updateMaterial(req, res) {
  const { id } = req.params;
  const teacherId = req.profile?.id || "default_teacher";
  const { folder, title, sort_order } = req.body || {};

  try {
    if (!isSupabaseConfigured) {
      const existing = localStore.findById("materials", id);
      if (!existing || existing.teacher_id !== teacherId) {
        return res.status(404).json({ success: false, message: "Material not found or unauthorized." });
      }
      const updates = {};
      if (folder !== undefined) {
        const cleanFolder = String(folder || "General").trim() || "General";
        ensureFolderExistsLocal(teacherId, cleanFolder);
        updates.folder = cleanFolder;
      }
      if (title !== undefined && String(title).trim()) {
        updates.title = String(title).trim();
      }
      if (sort_order !== undefined && !isNaN(Number(sort_order))) {
        updates.sort_order = Number(sort_order);
      }

      const updated = localStore.update("materials", id, updates);
      return res.json({ success: true, material: parseMaterialMeta(updated) });
    }

    const { data: existing, error: fetchErr } = await supabaseAdmin
      .from("study_materials")
      .select("*")
      .eq("id", id)
      .eq("teacher_id", teacherId)
      .single();

    if (fetchErr || !existing) {
      return res.status(404).json({ success: false, message: "Material not found or unauthorized." });
    }

    const parsed = parseMaterialMeta(existing);
    const nextTitle = title !== undefined && String(title).trim() ? String(title).trim() : parsed.title;
    const nextFolder = folder !== undefined ? String(folder || "General").trim() || "General" : parsed.folder;
    const nextOrder = sort_order !== undefined && !isNaN(Number(sort_order)) ? Number(sort_order) : parsed.sort_order;

    const { data: updated, error } = await supabaseAdmin
      .from("study_materials")
      .update({ title: encodeMaterialTitle(nextTitle, nextFolder, nextOrder) })
      .eq("id", id)
      .eq("teacher_id", teacherId)
      .select()
      .single();

    if (error) return res.status(500).json({ success: false, message: error.message });
    return res.json({ success: true, material: parseMaterialMeta(updated) });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
}

/**
 * Controller: Delete study material and associated storage.
 */
export async function deleteMaterial(req, res) {
  const { id } = req.params;
  const teacherId = req.profile?.id || "default_teacher";

  try {
    if (!isSupabaseConfigured) {
      const mat = localStore.findById("materials", id);
      if (!mat || mat.teacher_id !== teacherId) {
        return res.status(404).json({ success: false, message: "Material not found or access denied." });
      }
      if (mat?.local_file_path && fs.existsSync(mat.local_file_path)) {
        try { fs.unlinkSync(mat.local_file_path); } catch {}
      }
      localStore.delete("materials", id);
      return res.json({ success: true, message: "Study material deleted." });
    }

    const { data: material } = await supabaseAdmin
      .from("study_materials")
      .select("*")
      .eq("id", id)
      .eq("teacher_id", teacherId)
      .single();

    if (!material) {
      return res.status(404).json({ success: false, message: "Material not found or access denied." });
    }

    if (material.storage_path) {
      await supabaseAdmin.storage.from("study-materials").remove([material.storage_path]);
    }

    await supabaseAdmin.from("study_materials").delete().eq("id", id);

    return res.json({ success: true, message: "Study material deleted successfully." });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
}
