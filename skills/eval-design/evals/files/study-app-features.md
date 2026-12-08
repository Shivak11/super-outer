# Study app: features and where they trace

The app's number is weekly active learners who record or ask at least once.

| Feature | What it does | AI involved | Langfuse project |
|---|---|---|---|
| Ask the tutor | A chat bot answers course questions from the course database | Model with tools | `tutor-bot` |
| Voice journal | Learners record a voice note; it is transcribed and summarised | Speech model and a summary model | `study-app` |
| Weekly summary | Each Sunday, a summary of the learner's own notes | Model | `study-app` |
| Mock interview | A model plays an interviewer and asks follow-up questions | Model, voice | `study-app` |
| Reminders | Push messages built from the learner's own notes | Model | `study-app` |
| Settings | Profile, password, notifications | None | none |

The tutor bot is a separate service and sends its traces to its own project.
