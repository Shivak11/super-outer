# Principles behind the eval-design skill

## Contents

- Where the principles come from
- The twelve principles
- Two rules beside them
- Sources

## Where the principles come from

They were gathered on 7 December 2026 from six conference talks and three
written guides on evals. Each principle below is stated by at least two
independent sources. They apply to an agent, an MCP server, a skill, or a
product feature such as voice notes or a practice interview. Read this file
when the owner asks why the skill works the way it does.

## The twelve principles

### 1. Start from what the product is for

Every source starts from the user's job and derives the metrics from it.
Google tests "critical user journeys" written the way a user would ask. Brooke
Hopkins (Coval) says outbound sales makes response delay critical while refund
support tolerates it, so the same agent needs different measures in different
products. Nishant Gupta (Meta) ranks evals by business outcomes: task
completion, escalation rate, cost and recovery. In the skill, every feature is
tied to the product's one scoreboard number, and quality evals act as
guardrails beneath it.

### 2. Read real data before writing any criteria

Hamel Husain and Shreya Shankar read about 100 real traces, write open notes on
what went wrong, group the notes into failure types and count them. The rubric
comes out of this reading, and writing it first is the common mistake. Hopkins
reads simulated conversations before deciding what to measure. Phil Hetzel
(Braintrust) starts with a thumbs up or down and one written reason per output.

### 3. One person owns the definition of good

Husain: one domain expert who understands the users decides what counts as
good, and the error analysis is never handed to someone else. Other people can
contribute cases. In the skill that person is the product owner.

### 4. Grade what actually happened

Anthropic: a booking agent that says "booked" passes only if the booking
exists. Google checks the database state after every run. Cline asks whether
the fix worked and whether it broke anything else. The path (which tools, in
what order, how many wasted calls) is graded too, mainly to explain failures.

### 5. Use the cheapest grader that is reliable

Code checks come first: the tool was called, the arguments were right, a number
matches its source, a banned phrase is absent. Hetzel: "You don't have to use
LLMs to judge other LLMs." A model judge is used only where judgement is needed,
as yes or no questions. Husain argues against 1 to 5 scales because judges and
people drift to the middle. Anthropic's guide allows rubric scores and
comparisons between two answers when there is a reason. A judge may also answer
"not enough information".

### 6. Treat every model judge as a classifier that must be tested

Calibrate each judge against the owner's labels before trusting it. Husain
suggests 100 to 200 labelled examples per failure type, split into a set for
writing the prompt and a held-back set for testing it, and reports how often
the judge catches real failures and how often it passes real successes.
Hopkins tunes on 10 to 100 labelled conversations before scoring 10,000.
Anthropic: recalibrate as the product changes.

### 7. Measure how often a case passes

Agents give different answers on different runs. Hopkins reruns a failed
scenario 100 times: 50 failures means the agent is guessing, and 1 failure means
the problem is rare. Anthropic separates two numbers. "Passed at least once in k
tries" suits tools where one good result is enough. "Passed all k tries" suits
anything a user meets directly. At 75% per try, passing all three tries happens
about 42% of the time.

### 8. Test journeys with a simulated user, at the realism the question needs

Google and Hopkins both use a second model that plays the user from a short
script and answers the agent's questions. Scripts that fix every turn break as
soon as the agent words something differently. Grading uses reusable criteria
such as "resolved the request", "repeated itself" or "said something
prohibited", in place of one fixed answer per turn. Hopkins matches realism to
the question: text for logic and tool calls, simple voice for interruptions and
delay, realistic audio only for accents and noise.

### 9. Keep a suite to improve against and a suite to protect

Anthropic: capability evals should start at a low pass rate and show progress,
while regression evals should sit near 100% and run before every change.
Hopkins: every production failure gets an owner and becomes a regression test,
and a fix must pass the whole regression set. Husain: a suite at 100% has stopped
teaching anything; make it harder or move it into the regression set.

### 10. Production is the largest dataset

Gupta: "Production is the largest and the most representative evaluation data",
and evaluation runs all the time. Ameya Bhatawdekar (Braintrust) mines live
traces for new kinds of failure as well as new examples of known ones, and
changes the evals when the architecture changes. What users do next (ask again,
go quiet, ask for a person, retry) is an eval signal too.

### 11. Isolate and reset every run

Google resets all state after each run so leftovers cannot move the next
number. Cline runs each task in its own environment. Ara Khan (Cline) separates
what the model contributes from what the harness and the task contribute,
because changing timeouts or resources moved Cline's own score.

### 12. Every component must earn its cost

Google runs each skill on and off with the same model and journeys and keeps it
only if it raises completion or cuts tokens. Khan: build tasks from your own
users' work; Cline paid opted-in users for real tasks and built an 89-task
suite. Hopkins: "Benchmark on your own data."

## Two rules beside them

Safety and privacy obligations are evaluated whether or not they move the
scoreboard: one user never sees another's data, the product never takes an
action it was not allowed to take, never follows instructions hidden in user
content, never gives a harmful answer and never refuses a legitimate request.

A number that the team works to improve stops being a fair measure of quality.
The skill therefore keeps a held-back set nobody tunes against, has the owner
review a fresh random sample each month, and checks outcomes beyond the
scoreboard.

Evals grade the system and never the end user. A product that must not grade
its users still gets evals on whether it reflected them faithfully and whether
they came back.

## Sources

- Kurtis Van Gent and Haoyu Wang, Google, "Building an Agentic Eval Pipeline",
  AGNTCon + MCPCon, November 2026. https://youtu.be/0cBJ4X1LS1A
- Brooke Hopkins, Coval, "From Self-driving to Autonomous Voice Agents", AI
  Engineer World's Fair 2025.
  https://ai.engineer/talks/from-self-driving-to-autonomous-voice-agents-brooke-hopkins-coval
- Ameya Bhatawdekar, Braintrust, "Your Agent Evolved. Your Evals Didn't.", AI
  Engineer World's Fair 2026.
  https://ai.engineer/talks/nxokqOq1imY-your-agent-evolved-your-evals-didnt
- Nishant Gupta, Meta, "Production Evals for Agentic AI Systems", AI Engineer
  World's Fair 2026.
  https://ai.engineer/talks/vljxQZfJ9wY-production-evals-agentic-ai-systems
- Ara Khan, Cline, "Evals Are Broken, Use Them Anyway", AI Engineer Europe 2026.
  https://www.ai.engineer/talks/QuuIywMG4s8-evals-are-broken-use-them-anyway
- Phil Hetzel, Braintrust, "The maturity phases of running evals", AI Engineer
  Europe 2026. https://www.ai.engineer/talks/FB-MLPhL9Ms-maturity-phases-running-evals
- Anthropic, "Demystifying evals for AI agents", January 2026.
  https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents
- Hamel Husain and Shreya Shankar, "AI Evals FAQ".
  https://hamel.dev/blog/posts/evals-faq/
- Hamel Husain, "Automating Error Analysis".
  https://hamel.dev/notes/llm/ai-product-engineering/evals-error-analysis.html
