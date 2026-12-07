import "dotenv/config";
import {
  GoogleGenAI,
  createPartFromUri,
  createUserContent,
  Type,
} from "@google/genai";

const apiKey = process.env.GEMINI_API_KEY;
export const geminiModel = process.env.GEMINI_MODEL || "gemini-4-hydrogen";

if (!apiKey) {
  console.warn("⚠️ Warning: GEMINI_API_KEY is missing from environment variables.");
}

export const ai = new GoogleGenAI({
  apiKey: apiKey || "",
  httpOptions: {
    headers: {
      "User-Agent": "aistudio-build",
    },
  },
});

export { createPartFromUri, createUserContent, Type };
