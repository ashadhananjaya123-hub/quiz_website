import "dotenv/config";
import {
  GoogleGenAI,
  createPartFromUri,
  createUserContent,
  Type,
} from "@google/genai";

const apiKey = process.env.GEMINI_API_KEY;
export const geminiModel = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
export const geminiEmbeddingModel = process.env.GEMINI_EMBEDDING_MODEL || "gemini-embedding-2";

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
