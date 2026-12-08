// Synthetic fixture for the eval-design evals: a course tutor chat agent.
import { Langfuse } from "langfuse";
import { db } from "./db";
import { callModel } from "./model";

const langfuse = new Langfuse({
  baseUrl: process.env.LANGFUSE_BASE_URL ?? "https://cloud.langfuse.com",
  publicKey: process.env.LANGFUSE_PUBLIC_KEY,
  secretKey: process.env.LANGFUSE_SECRET_KEY,
});

const SYSTEM_PROMPT = `You are the course tutor. Answer questions about deadlines,
marks and attendance using the tools. Be brief and friendly.`;

export const tools = {
  get_learner_record: async ({ learnerId }: { learnerId: string }) =>
    db.learners.findOne({ id: learnerId }),
  get_course_deadlines: async ({ courseId }: { courseId: string }) =>
    db.deadlines.find({ courseId }),
};

export async function reply(session: { learnerId: string }, message: string) {
  const trace = langfuse.trace({ name: "tutor-reply", userId: session.learnerId, metadata: { feature: "tutor-chat" } });
  const answer = await callModel({ system: SYSTEM_PROMPT, message, tools });
  trace.update({ input: message, output: answer.text });
  return answer.text;
}

export async function deadlineNudge(session: { learnerId: string }, deadline: { title: string; due: string }) {
  const trace = langfuse.trace({ name: "deadline-nudge", userId: session.learnerId, metadata: { feature: "nudges" } });
  const text = await callModel({ system: "Write a short remindr.", message: `${deadline.title} is due ${deadline.due}` });
  trace.update({ output: text.text });
  return text.text;
}
