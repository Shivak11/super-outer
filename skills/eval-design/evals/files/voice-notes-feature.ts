// Synthetic fixture for the eval-design evals: the voice note screen.
import { transcribe } from "./speech";
import { summarise } from "./model";
import { saveNote } from "./store";

export async function onRecordingFinished(userId: string, audio: Blob) {
  const transcript = await transcribe(audio, { language: "en-IN" });
  if (!transcript) return null;
  const summary = await summarise(`Summarise this voice note in one line:\n${transcript.text}`);
  return saveNote({ userId, transcript: transcript.text, summary: summary.text });
}
