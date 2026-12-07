import express from "express";
import { requireTeacher, requireStudent, requireAuth } from "../middleware/authMiddleware.js";
import {
  createQuiz,
  previewQuiz,
  getQuizPool,
  getTeacherQuizzes,
  getStudentQuizzes,
  joinQuizByCode,
  exportQuizForPrint,
  generateWeakPractice,
  updateQuiz,
  deleteQuiz,
  startQuizAttempt,
  submitQuizAttempt,
  getAttemptResult,
} from "../controllers/quizController.js";

const router = express.Router();

// Teacher routes
router.post("/preview", requireTeacher, previewQuiz);
router.post("/", requireTeacher, createQuiz);
router.get("/teacher", requireTeacher, getTeacherQuizzes);
router.get("/:id/pool", requireTeacher, getQuizPool);
router.get("/:id/export", requireTeacher, exportQuizForPrint);
router.put("/:id", requireTeacher, updateQuiz);
router.delete("/:id", requireTeacher, deleteQuiz);

// Student routes
router.get("/student", requireStudent, getStudentQuizzes);
router.post("/join", requireStudent, joinQuizByCode);
router.post("/practice-weak-areas", requireStudent, generateWeakPractice);
router.post("/start", requireStudent, startQuizAttempt);
router.post("/submit", requireStudent, submitQuizAttempt);
router.get("/result/:attemptId", requireAuth, getAttemptResult);
router.get("/results/:attemptId", requireAuth, getAttemptResult);

export default router;
