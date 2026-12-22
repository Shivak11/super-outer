# The report

The report is written for the owner, in full, plain sentences. It is built from the persons' terse notes, which are never pasted into it.

Save it as `.engineering/super-outer/cabinet/runs/<yyyy-mm-dd>/report.md`, with the screenshots in the same folder. Make sure `.engineering/super-outer/cabinet/runs/` is ignored by git before writing; add it to `.gitignore` if not, because screenshots can show test accounts and made-up data.

## Sections, in order

1. **Title and one paragraph:** what was tested, which build or commit, where (local or staging URL), on what data, who ran it (Claude or Codex) and on which model, whether it was a follow-up run on the changed parts or a full run, and the owner's goal for each group in the owner's words.
2. **The cabinet:** one line per person: name, role, technical comfort and sharpness. When the cabinet comes from the people record, name the card behind each person as `card <n>, people v<N>`, and mark each invented person with the gap it fills. When the gather wrote no cards, say that the cards are missing and that the people came from the journey map, marked `assumed`. In a follow-up run, say who ran again and why.
3. **Result for each goal:** one section per group. Say how far each person got toward the goal, with their timings from `TOTALS` (own work, waiting, stops to think) and where each stop came from. A person who could not finish leads the section. When `.engineering/super-outer/people/first-contact.md` exists, set what each person found against what that person expected there, in one sentence each, for example "Riya expected a Start button and a progress bar; she found a settings screen first".
4. **Defects, ranked by how much they hurt:** a table with number, step, person, what happened, and screenshot file. Rank first by whether it stopped someone reaching the goal, then by how many people hit it, then by how far it pulls the experience from the owner's goal. Quote the exact on-screen text.
5. **What the cabinet would want next:** a table of wishes, ranked by how many people asked, each with who asked and why in their own words.
6. **One section per person:** a short table of times, actions and stops from their notes, then the words that confused them and what they wanted and could not do.
7. **What this run did not cover:** for example a first-run screen nobody saw because every person used an existing account, a step that a blocker kept anyone from reaching, or the parts a follow-up run carried without testing again.
8. **Problems with this computer:** anything marked `ENV`, kept apart from the defects: what broke, who it stopped, and what to fix on the computer. Leave the section out when there were none.

## Wording

Connected sentences about what each person did and what happened, with the evidence quoted. No dramatic phrasing. State what was observed; mark anything inferred as inferred.

## Across rounds

In a follow-up run, add a short section at the top from the plan and `super-outer review ledger --check cabinet`: each earlier defect marked fixed, partly fixed or still open, with the evidence for each, and the ones carried, not re-tested, because nothing they sit on changed. A carried defect is never called fixed.
