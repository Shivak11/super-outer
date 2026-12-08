// Synthetic fixture for the eval-design evals: tracing setup.
import { Langfuse } from "langfuse";

// apps/mobile-api: voice journal, weekly summary, mock interview, reminders.
export const appTracing = new Langfuse({
  baseUrl: "https://cloud.langfuse.com",
  publicKey: process.env.STUDY_APP_LANGFUSE_PUBLIC_KEY,
  secretKey: process.env.STUDY_APP_LANGFUSE_SECRET_KEY,
});

// services/tutor-bot: the chat bot, deployed separately.
export const tutorBotTracing = new Langfuse({
  baseUrl: "https://us.cloud.langfuse.com",
  publicKey: process.env.TUTOR_BOT_LANGFUSE_PUBLIC_KEY,
  secretKey: process.env.TUTOR_BOT_LANGFUSE_SECRET_KEY,
});
