# The people record

Before anything is designed, the kit builds the people a product is for from
what real people have said in public, in their posts, comments, reviews and
videos, together with the owner's own data. It keeps those people in one record
per product. Every later stage works with the same people: discovery asks what
they struggle with, first contact asks what they expect when they arrive,
design starts from the apps they already use, testing has them use the build,
and real usage after launch corrects them. Without the record, each stage
invents its own people, the designing agent invents them, and its assumptions
pass through every stage without a check.

Contents:

- [When it runs](#when-it-runs)
- [The folder](#the-folder)
- [The person cards](#the-person-cards)
- [Stage 1. Gather the voices](#stage-1-gather-the-voices)
- [Where voices.md is kept](#where-voicesmd-is-kept)
- [Stage 2. Product discovery](#stage-2-product-discovery)
- [Stage 3. First contact](#stage-3-first-contact)
- [Stages 4 and 5. Design and testing](#stages-4-and-5-design-and-testing)
- [Stage 6. After launch](#stage-6-after-launch)
- [Versions and citations](#versions-and-citations)
- [When the owner corrects a card](#when-the-owner-corrects-a-card)
- [Cards stay in their repository](#cards-stay-in-their-repository)

## When it runs

| Work | People record |
|---|---|
| New product, new kind of system, overhaul, or new main surface | Stages 1 to 3 run by default, before the product brief's interview, the journey map and any design research. Do not ask whether to run them. A record under 90 days old is reused, including for a new main surface, unless the surface reaches a new group of people |
| Feature inside an existing product | Reuse the existing cards, and gather again when they are older than 90 days or the feature reaches a group no card describes. With no record, run gather only when the feature reaches people the product has not served |
| Small fix, backend change or replacement | Never runs. This includes a regression, maintenance, a change of words, a new database or a new payment provider. Read the record if it exists |
| A tool only the owner uses | No record |

A new main surface is a screen people will spend most of their time on, or the
first screen a new group of people meets.

When it is unclear whether a stage applies, run it. A request that already
authorises the build does not skip the stages; the work continues in the same
turn once `first-contact.md` is written. The cabinet skill's gather mode runs
stages 1 and 2, and its first contact mode runs stage 3
([test-with-a-user-cabinet](../../test-with-a-user-cabinet/SKILL.md)).

## The folder

The record lives in the product's own repository, in
`.engineering/super-outer/people/`, except `voices.md`:

- `people.md`: four to seven person cards. Its first line under the title is
  the version line, `Version: <N>, <YYYY-MM-DD>`.
- `voices.md`: the private evidence ledger. Each voice has its link, the
  platform, the date it was posted and a short quote of at most 30 words,
  grouped by the card it supports. When a page gives only a relative age,
  such as "3 months ago", the date is recorded as "about N months before
  <date read>", for example "about 3 months before 19 December 2026". It is
  kept outside the repository and never ships in a plugin, a package or any
  shared file. See [where voices.md is kept](#where-voicesmd-is-kept).
- `gaps.md`: the people the search could not reach, such as students who talk
  only in WhatsApp or Telegram groups, and each source that failed or was not
  callable, with what would fill each gap (the owner's own data, or a few
  real interviews).
- `discovery.md`: the ranked problems from stage 2.
- `first-contact.md`: the narrations from stage 3.

## The person cards

Each card is a composite built from many voices, never one real individual.
No handle, real name, photo, employer or other personal detail of a real
person appears in a card or in any file other than `voices.md`. Cards hold
paraphrase; quotes stay in `voices.md`. Number the cards in order, so later
stages can cite them as `card 2, people v3`. Each card says:

- a short descriptive name, such as "First-time team lead", and their
  situation;
- how many voices back it, and from which platforms;
- what they use today, and the words they use for the problem, each a short
  phrase of at most eight words;
- what they are trying to get done;
- what annoyed them in tools they tried, and what made them switch or quit;
- where they spend time online, named as communities and platforms (a
  subreddit, a kind of group, a platform), never an individual creator or
  channel owner, and how they find new tools;
- what would make them leave in the first minute.

A card resting on fewer than ten voices, or on voices from one platform only,
is marked `thin` beside its name. A card whose voices come mostly from
outside the target region is marked `outside region` the same way. Later
stages may use a marked card, and each one names the mark when it does.

## Stage 1. Gather the voices

1. **The owner's own data first.** The product's recordings and usage,
   interview notes, support messages, the wiki's notes on the audience, and
   past sessions. Real users outrank public posts. Use what the session can
   reach and name the rest in `gaps.md`.
2. **Find where the audience talks, with Parallel.** Use Parallel's web
   search, with `site:` filters such as `site:reddit.com`, to find the
   forums, subreddits, YouTube channels, comment sections and review pages
   where this kind of person discusses the problem, and the tools they use
   today; its fetch to read a page, and its find-all for lists, such as every
   review site for this kind of tool.
3. **Pull their words, with ScrapeCreators.** Through the `scrapecreators-api`
   skill or its MCP tools, pull threads and comments from Reddit, YouTube
   comments on competitor tutorials and reviews, TikTok and Instagram
   comments, LinkedIn posts, and video transcripts. ScrapeCreators needs
   `SCRAPECREATORS_API_KEY`, which the owner sets. The agent never asks for
   the key or handles it. When ScrapeCreators cannot be called, because no
   key is set or the session has no tool for it, fetch the same public pages
   with Parallel's fetch and name the gap in `gaps.md`.
4. **Group the voices into cards,** with the count and the platforms behind
   each card, and write `voices.md` and `gaps.md`.

A voice is one person's own post, comment or review about their own
experience. Leave out vendor posts and self-promotion, cross-posts of the same
text, and clusters of five-star reviews posted on the same day. Count voices
from the target region separately, and mark a card whose voices come mostly
from outside the target region as `outside region`.

Stage 1 writes cards only when it has at least 15 voices from at least two
sources, such as two platforms, or one platform and the owner's own data. With
fewer, it writes no cards and writes `gaps.md`. The journey map's people are
used in their place, marked `assumed`, and every later stage says that the
cards are missing.

Queries name the kind of product and the audience, such as "managers learning
to give feedback", never the owner's unreleased product, its name or its
features. When a source is slow, down, blocked or signed out, name it in
`gaps.md` and continue with the rest; the cards that rest on fewer sources are
marked `thin`. There is no spend cap on a round. The report to the owner names
the credits and calls used in one line, for example "Used 64 ScrapeCreators
credits and 22 Parallel calls".

## Where voices.md is kept

`voices.md` is always written outside the product's repository, at
`~/.local/share/super-outer/people/<owner>-<repo>/voices.md`, where `<owner>`
and `<repo>` come from the repository's remote. For a repository with no
remote, use the folder name in place of `<owner>-<repo>`. Record that path in
`people.md` under the version line, written with `~` and never expanded to
the full home folder.

## Stage 2. Product discovery

From the same voices, write `discovery.md`. Rank the problems by how many
voices raise them and how strongly, and name:

- the jobs people are trying to get done;
- what their current tools fail at;
- which group feels the problem most, as the first group to build for.

Each claim names the card and the number of voices behind it. Discovery feeds
the [product brief](product-brief.md) ("who uses it" and the most common
action) and the owner's decision on what to build first. It ends with two
lists for other kits:

- the places the people spend time, as the list of places to launch, named as
  communities and platforms (a subreddit, a kind of group, a platform), never
  an individual creator or channel owner;
- the people's own words for the problem, as the vocabulary for the product's
  copy and messages, each a short phrase of at most eight words.

## Stage 3. First contact

Each card becomes one fresh agent that arrives the way that person really
would, through the channel stage 1 found: a link in a class group, a search, a
friend's message. For existing users, a new tab or surface inside an existing product has the
arrival path "already a user, meets it in the app", and first contact covers
it the same way. Nothing is built yet, so nobody opens the product; each
person narrates from what they know and use today:

- what they expect to see in the first seconds, and which app this reminds
  them of;
- the one thing they try first;
- what would make them close it in the first minute;
- what would bring them back tomorrow.

The product is described by the kind of thing it is and what it is for,
without the brief's feature list. Each person is asked which app this reminds
them of before they are shown the tools on their card, so their answer comes
from the product's description alone.

When the gather wrote no cards, first contact runs with the journey map's
people, drafted as the journey map's [people section](journey-map.md#the-people)
describes and marked `assumed`, and `first-contact.md` says that the cards are
missing.

`first-contact.md` groups the narrations by those four questions and keeps
disagreements visible: when two people expect different things, both stay,
each with the card it came from. It cites the record's version. It feeds the
[journey map](journey-map.md)'s first three phases (finds it, signs up, first
use), the critical journeys in [design research](design-research.md) and the
[intake card](product-intent.md#the-intake-card).

## Stages 4 and 5. Design and testing

[Design research](design-research.md) takes its people, critical journeys and
familiar apps from the record. The cabinet's testing mode seats the cards and
checks each tester's report against that person's first-contact expectations
([test-with-a-user-cabinet](../../test-with-a-user-cabinet/SKILL.md)).

## Stage 6. After launch

Compare real usage, feedback and support messages with the cards. Mark a card
that no real user resembles. Write a new card for a group of real users that no
card describes. Raise the version, and start the next round of discovery from
the corrected cards.

## Versions and citations

A changed card raises the version in `people.md` and its date. Every stage
cites the cards and the version it used in one form, `card <n>, people v<N>`,
for example `card 2, people v3` or `cards 1 and 2, people v3`: `discovery.md`,
`first-contact.md`, the brief's people rows, the journey map, `research.md`
(where a `[P1]` entry reads `[P1] First-time team lead (card 2, people v3)`),
the intake card, the cabinet file and the cabinet report. A stage that finds a
citation older than the current version names the stale citation in its own
report and uses the current cards.

## When the owner corrects a card

Record the owner's correction against the card, such as "managers here use
WhatsApp, not Slack", rebuild the card from the voices and the correction,
and raise the version. The owner's word outranks the public voices for their
own audience. Read the correction for what it says about these people, not
only the fact it changes: "WhatsApp, not Slack" may mean they work from the
phone between other tasks, which also changes how long they will read and
when they reply. Check the other cards and the discovery findings against
that premise, and change what it contradicts
([learning loop](learning-loop.md#fix-the-source)).

## Cards stay in their repository

Cards never move between repositories. Two products that share an audience
each gather their own record, so one product's cards and voices never reach
another product's files.
