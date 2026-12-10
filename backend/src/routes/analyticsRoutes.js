import express from "express";
import { requireTeacher, requireStudent } from "../middleware/authMiddleware.js";
import {
  getTeacherAnalytics,
  getQuizAnalytics,
  exportQuizCsv,
  getStudentAnalytics,
  askAnalyticsData,
  getItemAnalysis,
  getTopicAnalytics,
  getAiUsageStats,
} from "../controllers/analyticsController.js";

const router = express.Router();

router.get("/teacher", requireTeacher, getTeacherAnalytics);
router.get("/teacher/quiz/:quizId", requireTeacher, getQuizAnalytics);
router.get("/teacher/quiz/:quizId/csv", requireTeacher, exportQuizCsv);
router.post("/ask", requireTeacher, askAnalyticsData);
router.get("/item-analysis", requireTeacher, getItemAnalysis);
router.get("/topics", requireTeacher, getTopicAnalytics);
router.get("/ai-usage", requireTeacher, getAiUsageStats);
router.get("/student", requireStudent, getStudentAnalytics);

export default router;
