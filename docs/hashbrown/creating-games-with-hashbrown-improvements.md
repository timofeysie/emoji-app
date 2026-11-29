# Creating games with Hashbrown: improvements

Follow-ups to [`creating-games-with-hashbrown.md`](creating-games-with-hashbrown.md)
(H0–H4 built). The decisions there (G1–G15) still apply. This doc only adds
what each improvement needs.

**Status:** planned 2026-11-23. I1a and I1b built 2026-11-28, see [I1a: what was built](#i1a-what-was-built) and [I1b: what was built](#i1b-what-was-built). Improvement 2 built 2026-11-29. Improvement 3 planned 2026-11-29 (revised the same day: off by default, reveal time setting). I3a, I3b and I3c built 2026-11-29, see [I3a](#i3a-what-was-built), [I3b](#i3b-what-was-built) and [I3c](#i3c-what-was-built).

---

## Improvement 1: a new chapter from the book page

### What we want

On a book's YALLA page (for example `/yalla/books/public-announcements-97f7`),
the owner can add a new chapter to **that** book in two ways:

1. **The chat:** *"Let's make a new chapter for this book using this
   content: …"*. The AI makes the chapter draft for the book the user is
   looking at, without asking which book.
2. **A Create chapter button** on the page. It opens an empty chapter draft
   in the Draft Game page, with this book already chosen. The user pastes
   the passage, generates, decides the senses and patterns, and clicks
   **Publish**. The chapter then appears as the book's next chapter.

Either way the result is an ordinary chapter draft (G1). Nothing changes
about checking, confirming new senses and patterns (G7, GP5) or publishing.

### Where we are today

Most of the pieces already exist. What's missing is the link between the
page and the draft.

| Piece | Today |
| --- | --- |
| Draft for a given book | A chapter draft's `payload.bookSlug` names the book it publishes into. `POST /api/content/drafts` with `{ type: 'chapter', payload }` creates one, and `ChapterDraftsService.problems()` already refuses a book that isn't the user's (*"Chapters can only be added to your own books"*). |
| Draft page | `ChapterDraftView` shows the passage box, Generate, the book picker (`books` from the draft view) and Publish. `fromModel` keeps the book choice when the chapter is generated. After Publish it navigates to the new chapter (`yallaChapterPath`). |
| Chapter number | The server gives a published chapter the book's next number. Nothing to do. |
| Chat | `proposeChapter` takes a `book` slug. The model finds it with `getBooks`, so it can already add to a named book. But **the chat doesn't know which page the user is on**, so "this book" means nothing to it. |
| Book page | `YallaBookView` lists the chapters and knows the book's `owner` (`'mine'` for the user's own books). It has no actions. Chapter pages have `ChapterLibraryActions` (Remix, Edit, Archive). |
| Language | **Gap:** nothing checks that a draft's `payload.language.target` matches the existing book's language. A Japanese chapter could be published into a Korean book. |

The route `/yalla/books/:book` is the **book** page. The chapter pages are
`/yalla/books/:book/chapters/:chapter`. This plan puts the button on the
book page, and a smaller one on the owner's chapter pages (see C3).

### Decisions

| # | Decision | Why |
| --- | --- | --- |
| C1 | **Only the book's owner sees Create chapter**, on books with `owner === 'mine'`. On a built-in book or another referee's book there is no button. In the chat, the AI says it can only add chapters to the user's own books, and offers a new book of their own or a remix of one of this book's chapters. | Same rule as the server already enforces. Showing a button that always fails is worse than no button. |
| C2 | **The button creates the draft straight away**, with `payload.bookSlug` set and everything else empty, then opens `/games/drafts/:draftId`. No dialog first. | Same as Remix and Edit in `ChapterLibraryActions`. The draft page already has the passage box, so a dialog would repeat it. |
| C3 | **The book stays changeable in the draft.** The book picker shows this book selected, and the user can still pick another of their books or a new one. | It's just a default. Locking it would add a new draft state for little gain. |
| C4 | **The chat learns the current page from a tool, `getCurrentPage`**, not from the system prompt. It returns the route and, on a YALLA book or chapter page, the book's slug, title, owner and language. The prompt says: when the user says "this book" or "this chapter", call `getCurrentPage`. | The system prompt stays the same as the user moves around, so it isn't re-sent with a different page in it on every navigation. The tool is read only when it matters, and is useful to other areas later (a quiz on "this chapter"). |
| C5 | **A chapter's target language must match its book's.** `ChapterDraftsService.problems()` adds a problem when `payload.bookSlug` names a book in another language, and the button and the chat set `payload.language` from the book. | Closes the gap above. A book's sense and pattern registries are per language, so a mixed book would break the Leitner planner and the cloze generator. |
| C6 | **After Publish, the open book page shows the new chapter** without a reload, whether Publish was clicked on the Draft Game page or on the chat's `<ChapterDraft>` card. | The card publishes while the user may still be on the book page. `YallaBookView` only fetches when it mounts today. |

### The user's flow: the button

1. The owner opens `/yalla/books/public-announcements-97f7` and clicks
   **Create chapter**.
2. The app creates a chapter draft for that book and opens it in the Draft
   Game page. The book picker shows *Public announcements*.
3. The user pastes the passage and clicks **Generate**, decides each new
   sense and pattern, then clicks **Publish**.
4. The app opens the new chapter in YALLA (chapter N+1 of the book). The
   book page lists it.

### The user's flow: the chat

1. On the same page, the user types: *"Let's make a new chapter for this
   book using this content: 안내 말씀 드리겠습니다. …"*
2. The AI calls `getCurrentPage` and gets the book's slug, title, owner and
   language.
   - If the owner isn't `mine`, it says so (C1) and stops there.
3. It follows the usual library steps (`findSenses`, `findPatterns`,
   `proposeChapter`), with `book` set to the page's slug. It doesn't need
   `getBooks`.
4. It shows `<ChapterDraft>` and says the chapter goes into *Public
   announcements*. The user confirms new senses and patterns and clicks
   **Publish** on the card, and the book page updates (C6).

### Client changes

**`getCurrentPage` tool** (new, in `chat/useCoreChatArea.ts` or a small
`chat/usePageChatArea.ts`):

- `RichChatPanel` is rendered inside the router, so the area hook can call
  `useLocation()`.
- It matches the path with `matchPath` against `/yalla/books/:book` and
  `/yalla/books/:book/chapters/:chapter/*`.
- On a book or chapter page it fetches `/books/:book` with `fetchYalla` and
  returns `{ page: 'yalla-book' | 'yalla-chapter', book, title, owner,
  language, chapter?, chapterTitle?, nextChapter }`. `nextChapter` is the
  number Publish will give, so the AI can say "chapter 4".
- On any other page it returns `{ page: 'other', path }`.
- The handler reads the location from a ref, so the tool doesn't need new
  `deps` on every navigation.

**Library chat area** (`chat/library/useLibraryChatArea.ts`):

- Prompt step 1 becomes: *"If the user says this book or this chapter, call
  getCurrentPage and use its book when its owner is "mine". Otherwise, if you
  don't know the user's books, call getBooks."* It also covers the C1 reply.
- Add an example: the "new chapter for this book" message, with
  `getCurrentPage`, `findSenses`, `findPatterns`, `proposeChapter` and the
  card.
- `proposeChapter`'s handler sets `payload.language` from the book when
  `book` is set (C5). It already gets the books through `getBooks`; it can
  look the language up with the same `fetchYalla('/books/:book')`.

**Create chapter button** (new `library/CreateChapterButton.tsx`):

- Same shape as `SaveAsChapterButton`: busy state, error text, then
  `createChapterDraft({ payload: { ...emptyChapterContent(), bookSlug, language } })`
  and `navigate('/games/drafts/' + draft.id)`.
- `language` is `{ target: book.language, native: 'en' }` (C5).
- Shown in `YallaBookView` next to the title when `data.owner === 'mine'`.
- On the owner's chapter pages, `ChapterLibraryActions` gets a **New
  chapter** button that does the same for `chapter.book`.

**Refresh the book page** (C6):

- Add `notifyBookChanged(slug)` and `useBookChanged(slug, fn)` next to
  `notifyDraftChanged` / `useDraftChanged`.
- `publishChapterDraft` calls `notifyBookChanged(chapter.book)` after
  `clearYallaContentCache()`, so every place that publishes gets it.
- `YallaBookView` (and `YallaBooksView`, for chapter counts) re-fetch when it
  fires. This probably needs a `reload` from `useYallaResource`, as
  `YallaChapterView` already uses.

**Draft page** (`views/ChapterDraftView.tsx`): no change is needed for the
flow. Two small things are worth doing:

- An empty draft from the button has no title, so the drafts list shows it
  untitled. Show *"New chapter for {book title}"* until the chapter has a
  title.
- When a draft has a `bookSlug`, the passage box can say *"This chapter
  goes into {book title}."*

### Server changes

- `ChapterDraftsService.problems()`: when `payload.bookSlug` names an
  existing book and `payload.language.target` differs from
  `book.language.target`, add a problem at `language` (C5). For example:
  *"This book is in Korean: a chapter for it must be too"*. Publish then
  refuses it like any other problem.
- No new endpoints. `POST /api/content/drafts` with a payload already
  creates a draft for a book.

### Tests

- **Server** (`chapter-drafts.service.spec.ts`):
  - a draft created with only `bookSlug` (and language) publishes as the
    book's next chapter, after the content is filled in;
  - a draft for another user's book has the "your own books" problem (this
    exists already: keep it covered);
  - a draft whose language doesn't match its book has the new problem, and
    Publish refuses it.
- **Client:**
  - `getCurrentPage` returns the book on `/yalla/books/:book` and on a
    chapter page, and `other` elsewhere (a unit test with a `MemoryRouter`);
  - `CreateChapterButton` creates a draft with the book's slug and language
    and opens it;
  - `YallaBookView` shows the button only for `owner: 'mine'`.
- **By hand, with a real model:**
  - *"Make a new chapter for this book with this: …"* on a user book;
  - the same on the built-in book (the AI declines and offers a new book);
  - publish from the chat card and check that the book page updates.

### Milestones

| # | Milestone | Depends on |
| --- | --- | --- |
| I1a ✅ | **Create chapter button**: `CreateChapterButton` on the book page and New chapter on the owner's chapter pages, the language check (C5), the book-page refresh after Publish (C6), and the "New chapter for …" draft title. | H4c |
| I1b ✅ | **"This book" in the chat**: `getCurrentPage`, prompt step 1 and the example, and `proposeChapter` setting the book's language. | I1a (C5, C6) |

I1a comes first because it can be tested without a model, and the chat path
relies on its language check and refresh.

### I1a: what was built

- **`library/CreateChapterButton.tsx`**: creates a chapter draft with
  `payload.bookSlug` and `payload.language` (`{ target: book.language,
  native: 'en' }`) and opens `/games/drafts/:draftId`.
  - `YallaBookView` shows it as **Create chapter** next to the title when
    `owner === 'mine'`.
  - `ChapterLibraryActions` shows it as **New chapter** on the owner's
    chapter pages, next to Edit and Archive.
- **Language check (C5)**: `ChapterDraftsService.bookProblems()` adds a
  problem at `language` when the chapter's target language isn't the
  existing book's (*"“Rabbit stories” is a book in “ko”: a chapter for it
  must be too, not “ja”"*).
- **Draft title**: new `ChapterDraftsService.draftTitle()`, used by the
  controller on create, copy and update. Until the chapter has a title, a
  draft for an existing book is called *"New chapter for {book title}"*, so
  the drafts list doesn't show it as untitled.
- **Refresh (C6)**: `notifyBookChanged(book)` and `useBookChanged(book |
  null, fn)` in `yalla/yalla-api.ts`. `publishChapterDraft` and
  `setChapterArchived` call it. `YallaBookView` reloads for its book and
  `YallaBooksView` for any book.
- **Specs** (`chapter-drafts.service.spec.ts`): an empty draft for a book
  has no book or language problem and is titled after the book, then
  publishes, filled in, as chapter 2. A Japanese chapter for a Korean book
  gets the language problem. The controller spec mocks `draftTitle`.

Changed from the plan:

- No *"This chapter goes into {book title}"* line by the passage box: the
  draft page's Book section already shows the book in its **Add to**
  picker.
- No client unit tests: the client has no unit test runner (only the
  Playwright e2e suite, which has no library flows yet).

Not checked yet: the buttons on screen, and the refresh after publishing
from the chat card, by hand in the browser.

### I1b: what was built

- **`chat/usePageChatArea.ts`** (new area, right after the core one in
  `RichChatPanel`): the `getCurrentPage` tool and a short prompt section
  (*call it for "this book", "this chapter", "this draft" or "this page";
  never guess from earlier in the conversation*).
  - `pageOf(pathname)` matches `/yalla/books/:book/chapters/:chapter/*`,
    `/yalla/books/:book` and `/games/drafts/:draftId`.
  - On a book or chapter page it fetches `/books/:book` (not cached) and
    returns `book`, `title`, `owner`, `language`, `canAddChapters` (owner
    `mine`), `nextChapter`, and on a chapter page `chapter` and
    `chapterTitle`. On a draft page it returns the `draftId`, and elsewhere
    `{ page: 'other', path }`.
  - `nextChapterOf()` is one after the book's highest chapter number, as the
    repository numbers a publish. The owner's book summary includes
    archived chapters, so they are counted.
  - The location is kept in a ref, so the tool doesn't change on every
    navigation.
- **Library chat area**:
  - Prompt step 1 starts with "this book": call `getCurrentPage`, use its
    book without asking when `canAddChapters`, otherwise say only their own
    books take chapters and offer a new book or a remix (C1).
  - New example: *"Let's make a new chapter for this book using this
    content: …"*.
  - `proposeChapter`'s `book` description mentions `getCurrentPage`.

Changed from the plan: **`proposeChapter` doesn't overwrite the language
with the book's.** It fetches the book and, when the model's language code
isn't the book's, refuses before any draft is made, telling the model to
use the book's code if the passage is in that language, or else tell the
user and suggest a new book. Overwriting would have hidden a real mismatch
(a Japanese passage in a Korean book), and a draft with the C5 problem
couldn't be fixed from the chat, because `reviseChapterDraft` can't change
the language.

Not checked yet: no automated tests (no client unit runner; a throwaway
script couldn't load the chat modules outside the app). With a real model,
try the three cases in [Tests](#tests): a user book, the built-in book, and
publishing from the card with the book page open.

### Open questions

- **Should the chat see the page on every message?** C4 makes the model
  ask. If it often forgets to call `getCurrentPage`, a short line added to
  each user message (*"(on the page: Public announcements, your book)"*)
  would be more reliable, but every message would then carry it.
- **Drafts for this book on the book page?** A list of the book's
  unpublished drafts on its page would help the owner find an unfinished one.
  It needs a `GET /api/content/drafts?book=` filter. Left for later.
- **Built-in book:** C1 hides the button. Should the built-in book instead
  offer *Create a chapter in a new book of mine*? Probably not: the button
  would then mean different things on different books.

---

## Improvement 2: drafts open in the Draft Game page, not in the chat

### What we wanted

After *"Let's create a new chapter in this book…"*, the chat showed the
whole draft card inside the chat message, which the narrow panel cut off.
The draft should open in the Draft Game page instead, and the chat should
only say what was made.

### What was built (2026-11-29)

- **`chat/useOpenDraft.ts`**: a hook that gives tool handlers a function to
  open `/games/drafts/:draftId`.
- **`proposeGame`, `proposeChapter` and `remixChapter`** open the draft as
  soon as it is saved, and return `openedInDraftPage: true`. While the model
  fixes problems with `reviseGameDraft` or `reviseChapterDraft`, the page
  shows each change by itself (`notifyDraftChanged`, as before).
- **The chat no longer exposes `<GameDraft>` or `<ChapterDraft>`.** The
  prompts say: never list the questions or the chapter in the chat; say in
  a sentence or two what was made and what to check, then add
  `<OpenDraft draftId=…>`, which is only a link. The examples were changed
  to match. The library prompt uses the game area's `OpenDraft`.
- **`OpenDraft` doesn't navigate when the page is already open**, so a
  draft the tool just opened doesn't get a second history entry. After a
  later revision, it brings the user back to the draft if they have moved
  away.
- New senses and patterns are confirmed on the draft page (**Confirm all N
  new senses / patterns**), and the user creates the game or publishes the
  chapter there.

Left in place: `GameDraftCard` and `ChapterDraftCard` (the components) are
no longer used. Their files still hold `OpenDraftTrigger`, `OpenGameTrigger`
and `OpenYallaChapterTrigger`. Delete the two cards, or move the triggers
out, once the new flow has been tried.

Not checked yet: by hand with a real model. Things to check:
- the page opens while the model is still revising;
- the reply is short and ends with the link;
- the model doesn't try to show the old cards.

---

## Improvement 3: rounds that open by themselves, for every game

### What we want

A game made in the chat or on the Draft Game page and played with paired
badges should run on its own: after each round's answer reveal, the next
round opens by itself, and the game ends by itself after the last one.
Today only Leitner games do that.

- A **per-game setting, "Rounds open by themselves"**, **off by default**
  for every class game: games made from a draft, by hand, and older games.
  The referee turns it on in the draft or on the game page.
- A **per-game reveal time**: how long the answer reveal shows before the
  next round opens (or the game ends). **Default 5 seconds**, as today.

### Where we are today

The **continuous flow** (L21, L22 in
[`../xAPI/leitner-method.md`](../xAPI/leitner-method.md#continuous-flow-l21))
already does all of this, but only for `kind: 'leitner-solo'`:

| Piece | Today |
| --- | --- |
| Timers | `LeitnerFlowService` (`server/src/learning/leitner-flow.service.ts`) keeps one in-memory timer per game. It counts down 5 s into the first round at Start Game or Resume (`start`), 5 s into the next round after a reveal (`next`), and ends the game 5 s after the final round's reveal (`end`, the same transition as End Game). Pause, End Game and Cancel cancel it. |
| Kind checks | Six places check for `'leitner-solo'`: `onGameState`, `onQuestionClosed`, `openNext` and `end` in the flow service; `question-closer.ts:46` (sends `autoNext: true` with `question.closed`); and `game-flow.controller.ts:545` (Start Game opens round 1 straight away unless the game is Leitner). |
| Next round | `openNextUnplayedQuestion` (the lowest `draft` round, or a `closed` one with no `closedAt`) works for class games too: Play Again clears `closedAt`. |
| Rounds closing | A round closes when every bound pair has answered (`all_pairs_answered`), the referee closes it, or a player is removed. The same for both kinds. |
| Student view | `GET /api/games/:id/play` returns `countdown` from the flow service for any game, and `GamePlayView` shows "The game is starting · 5 4 3 2 1" and "Next round in n…" from it. It doesn't check the kind. |
| Badges | The Zero (`rainbow-connection/python/emoji-os/emoji-os-zero.py`) keys on `autoNext` and `question.countdown`, not on the kind: with `autoNext` it skips the ready/wait prompt, and it forwards the countdown as `GAME:countdown:<s>`. **No firmware change is needed.** Only `multiplayer-mode.md` says "Leitner games only". |
| Settings | `Game` has no flow setting. A draft's `settings` are `mix`, `questionCount` and `optionsPerQuestion` (`draftSettingsSchema`). There is no endpoint to change a game after it's made, except its state. |

So the work is mostly a setting, and replacing the kind checks with one
question: *does this game advance by itself?*

### Decisions

| # | Decision | Why |
| --- | --- | --- |
| R1 | **`Game.autoAdvance: boolean`**, not immutable, **off by default**. Missing reads as off for class games. **Leitner games always advance**, whatever the field says: their UI shows the setting on and locked. | Older class games have no field, so they keep today's behaviour with no migration. Leitner's continuous flow is part of its design (L21) and its single-student games have no referee pacing them. |
| R2 | **One function decides: `advancesByItself(game)`** = `game.kind === 'leitner-solo' \|\| game.autoAdvance === true`. Every one of the six kind checks calls it. | One place to change later (say, a third kind), and nothing can drift between the server's timer, the `autoNext` flag and Start Game. |
| R3 | **Rename `LeitnerFlowService` to `RoundFlowService`** (`server/src/games/round-flow.service.ts`), and `LEITNER_START_COUNTDOWN_MS` / `LEITNER_REVEAL_MS` to `ROUND_START_COUNTDOWN_MS` / `ROUND_REVEAL_MS`. Same 5 s timings. | It no longer belongs to Leitner. A name that says Leitner would mislead the next person who reads a class game's log. Done as its own first step, with no behaviour change, so the diff stays readable. |
| R4 | **The draft carries both settings: `settings.autoAdvance` (default `false`) and `settings.revealSeconds` (default 5).** Create game copies them onto the game. The Draft Game page shows a checkbox, *"Rounds open by themselves"*, and the reveal time next to it. Duplicate copies the source game's values into the new draft. | The referee can choose before the game exists, without a special case at Create game. A duplicate behaves like its original. |
| R5 | **Games made by hand** (`POST /api/games`, `create:vocab-game`) **start off**, with a 5 s reveal. `POST /api/games` takes optional `autoAdvance` and `revealSeconds`. | Nothing changes for the existing ways of making a class game. |
| R6 | **The referee can change both on the game page**, except while the game is `active`: in `draft`, `ready`, `lobby`, `paused`, `completed` and `cancelled`. They take effect at the next Start Game or Resume. New endpoint: `POST /api/games/:id/settings { autoAdvance?, revealSeconds? }` (referee only, `409` while active; `autoAdvance` is refused for Leitner games, `revealSeconds` isn't). | Changing them mid-round would need the timer to start, stop or stretch halfway through a reveal. Pause, change, Resume covers it. |
| R7 | **A class game that advances by itself also ends by itself** after the final reveal, through the same End Game transition. Class games keep their manual export: auto-end only completes the game (scores, badges, `game.ended`). The Leitner-only auto-export and deletion don't change. | That's what "runs on its own" means for the last round. Class games were never exported automatically, and G4 keeps their statements as they are. |
| R8 | **No round time limit** (decided 2026-11-29). A round still closes when every bound pair has answered, or when the referee closes it. A player who doesn't answer holds the game until the referee closes the round, as in a Leitner game today. | Accepted for now: the referee closes a stuck round by hand. |
| R9 | **`Game.revealSeconds`: 3–9 s, default 5.** It sets the `next` and `end` waits (the answer reveal before the next round opens, or before the game ends). The `start` countdown stays 5 s. Missing reads as 5. Leitner games use it too, so the reveal is the same rule everywhere. | The user asked for a longer reveal as an option for a class. **9 s is the most the badge can show:** the Pico draws the countdown as one character (`_show_countdown_digit` in `emoji-os-pico.py`), so 10 or more would need a firmware change. |
| R10 | **Timers stay in memory** (decided 2026-11-29). A server restart drops a pending countdown, and the referee opens the next round by hand. | Fine for the pilot. |

### What the referee and the players see

- **Draft Game page:** under the mix and options settings, a checkbox
  *"Rounds open by themselves"* (off), and *"Reveal answers for [5]
  seconds"* (3–9). The hint: *"After each answer reveal, the next round
  opens by itself, and the game ends after the last round. Pause the game
  to hold the class."*
- **Game page (referee):** the same toggle and reveal time in the game's
  header area, with the hint. Disabled while the game is active (*"Pause the game to change
  this"*). On a Leitner game it shows on, locked (*"Leitner games always
  run on their own"*).
- **Start Game:** a class game with the setting on counts down 5 s into
  round 1, exactly like a Leitner game, instead of opening it at once.
- **Badges and student view:** the countdown with tone pulses and "Next
  round in n…", no ready/wait prompt between rounds. Unchanged code, now
  reached by class games too.
- **After the last round:** the game ends by itself 5 s after the reveal.
  The referee exports it as before.

### Server changes

1. **Rename (R3)**, no behaviour change: `RoundFlowService`, its spec, the
   constants, the injection in `GameFlowController` and `QuestionCloser`
   (the `leitnerFlow` fields become `roundFlow`), and the log tags.
2. **The setting:**
   - `models.ts`: `autoAdvance: { type: Boolean }` and
     `revealSeconds: { type: Number, min: 3, max: 9 }` on `gameSchema`, no
     defaults (missing means off and 5 s, R1 and R9).
   - `domain-types.ts`: `advancesByItself(game)` (R2).
   - `revealMsOf(game)` next to it: `(game.revealSeconds ?? 5) * 1000`.
   - `GameDetail` and the games list summary get `autoAdvance`, the
     **effective** value (true for Leitner games), and `revealSeconds` (5
     when missing), so the client never repeats the rules.
3. **Replace the six kind checks** with `advancesByItself`, and the
   flow service's fixed `ROUND_REVEAL_MS` for `next` and `end` with
   `revealMsOf(game)` (`onQuestionClosed` gets the game's `revealSeconds`). The flow
   service's `onGameState` / `onQuestionClosed` callers already pass a
   `GameDetail`. `openNext` and `end` re-read the game, so a setting
   switched off while paused stops a timer that was already scheduled.
4. **Drafts:** `draftSettingsSchema` gets `autoAdvance: z.boolean().default(false)`
   and `revealSeconds: z.number().int().min(3).max(9).default(5)`, with the
   limits in `GAME_DRAFT_LIMITS` and the client's `GAME_LIMITS` (the spec
   that compares them covers it).
   The accept path (`content-drafts.controller.ts`, around line 347)
   passes both to `createGameWithQuestions`, which stores them. Duplicate
   (`gameAsDraft` / the copy path) sets them from the source game.
5. **`POST /api/games`:** optional `autoAdvance` and `revealSeconds`
   (default off and 5, R5).
6. **`POST /api/games/:id/settings`** (R6): referee only, zod-checked,
   `409` while `active`, `400` for `autoAdvance` on a Leitner game.
7. **Auto-end for class games (R7):** `setAutoEnd`'s callback already runs
   the End Game transition. Check that nothing in it assumes a Leitner
   plan (`autoExport` is already guarded by the kind).

### Client changes

- `game-authoring/drafts-api.ts`: `DraftSettings.autoAdvance` and
  `revealSeconds`. The Draft Game page's settings get the checkbox and the
  reveal time. `proposeGame` takes an optional `roundsOpenThemselves`
  (default false) and `revealSeconds` (default 5), so *"make a game that
  runs on its own with a 8 second reveal"* works from the chat. The prompt
  says to set them only when the user asks.
- `GameDetailView`: the toggle, the reveal time and the hint (R6), calling
  the new endpoint. `GameDetail` gets `autoAdvance` and `revealSeconds`.
- `GamePlayView`: no change expected. Check that the "Ready for round
  n?" line is hidden for class games during a `next` countdown, as it is
  for Leitner games (`autoNext` there is computed from the countdown, not
  the kind).

### Docs

- `docs/xAPI/leitner-method.md` → Continuous flow: a note that the flow
  now lives in `RoundFlowService` and also runs class games with
  `autoAdvance`.
- `rainbow-connection/python/emoji-os/project/multiplayer-mode.md`:
  `autoNext` and `question.countdown` are no longer "Leitner only".
- `CLAUDE.md`: one line on `advancesByItself` and the setting.

### Tests

- **`round-flow.service.spec.ts`:** the existing Leitner cases unchanged;
  a class game with `autoAdvance: true` gets `start`, `next` and `end`; a
  class game without the field, or with `false`, gets nothing; switching
  it off while paused stops the pending timer at Resume; `revealSeconds: 8`
  makes the `next` and `end` waits 8 s and the broadcast `opensInMs` 8000,
  while `start` stays 5 s.
- **`game-flow.controller.spec.ts`:** Start Game on a class game with the
  setting counts down instead of opening round 1; without it, round 1
  opens at once as today. The settings endpoint refuses an active game and
  a Leitner game.
- **`question-closer`:** `autoNext: true` for a class game with the
  setting, absent without it.
- **`content-drafts.controller.spec.ts`:** Create game stores
  `autoAdvance: false` and a 5 s reveal by default, and the draft's values
  when set; Duplicate copies them. The draft schema refuses a reveal of 2
  or 10 seconds.
- **Playwright:** a class-game version of `leitner-flow.api.spec.ts`
  (start countdown, next countdown, auto-end), using the stub badges.
- **By hand:** a chat-made game with two paired badges and the box
  ticked, played through with a 9 s reveal (check the badge counts 9 to
  1); then the same game with the box unticked.

### Milestones

| # | Milestone | Depends on |
| --- | --- | --- |
| I3a ✅ | **Rename** `LeitnerFlowService` to `RoundFlowService` (R3). No behaviour change: all tests pass unchanged apart from names. | — |
| I3b ✅ | **Server:** `Game.autoAdvance` and `revealSeconds`, `advancesByItself` and `revealMsOf`, the six checks, the draft settings and Create game, Duplicate, `POST /api/games` and the settings endpoint, auto-end for class games, specs. | I3a |
| I3c ✅ | **Client and docs:** the Draft Game checkbox and reveal time, the game page settings, the `proposeGame` options and prompt line, the Playwright spec, `leitner-method.md`, `multiplayer-mode.md`, `CLAUDE.md`. | I3b |

### I3a: what was built

- `server/src/learning/leitner-flow.service.ts` and its spec moved to
  `server/src/games/round-flow.service.ts` and `round-flow.service.spec.ts`.
- Renamed: `LeitnerFlowService` → `RoundFlowService`,
  `LEITNER_START_COUNTDOWN_MS` / `LEITNER_REVEAL_MS` →
  `ROUND_START_COUNTDOWN_MS` / `ROUND_REVEAL_MS`, `LeitnerCountdown`,
  `LeitnerCountdownReason` and `LeitnerAutoEnd` → `RoundCountdown`,
  `RoundCountdownReason` and `RoundAutoEnd`. The `leitnerFlow` fields
  and parameters in `GameFlowController`, `QuestionCloser`,
  `PairBindingsController` and `StationRosterSync` are now `roundFlow`.
- Log lines: the tag `leitner_flow` is now `round_flow`, and
  `leitner auto questionId=…` is `auto questionId=…`. Nothing parsed them.
- No behaviour change: the six `'leitner-solo'` checks are still there
  (I3b replaces them). All 544 server tests pass unchanged apart from
  names.
- `docs/xAPI/leitner-method.md` → Continuous flow names the new file,
  class and constants.

### I3b: what was built

- **Limits:** `REVEAL_SECONDS = { min: 3, max: 9, default: 5 }` in
  `persistence/domain-types.ts`. `GAME_DRAFT_LIMITS` and the client's
  `GAME_LIMITS` gained `minRevealSeconds`, `maxRevealSeconds` and
  `defaultRevealSeconds` (the comparison spec keeps them equal).
- **Games:** `gameSchema` has `autoAdvance` and `revealSeconds` (3–9), with
  no defaults. `roundSettingsOf(game)` (`game-data.repository.ts`) reads
  them as they apply: missing means off and 5 s, and Leitner games always
  advance. `GameDetail`, `GameSummary` and `GameForDraft` carry both.
- **The rule:** `advancesByItself(game)` and `revealMsOf(game)` in
  `games/round-flow.service.ts`. They replace the Leitner-only checks in
  `onGameState`, `onQuestionClosed`, `openNext` and `end`, the `autoNext`
  flag in `QuestionCloser`, and Start Game in `GameFlowController`. The
  `next` and `end` waits use the game's reveal time; `start` stays 5 s.
  The only remaining kind check is the Leitner auto-export, which stays
  Leitner-only (R7).
- **Switching off while paused:** `onGameState` cancels any pending timer
  for a game that no longer advances by itself, and `openNext` / `end`
  re-read the game, so a timer already running opens nothing.
- **Auto-end for class games:** `setAutoEnd` already ran the End Game
  transition, so a class game now ends by itself after its final reveal.
  It isn't exported automatically.
- **Drafts:** `draftSettingsSchema` has `autoAdvance` (default `false`)
  and `revealSeconds` (default 5), stored in the draft's `settings`
  subdocument. Drafts saved before this read as off and 5 s. Create game
  passes both to `createGameWithQuestions`. Duplicate copies the source
  game's values.
- **Draft updates merge settings** (not in the plan):
  `PATCH /api/content/drafts/:id` takes a partial `settings` and merges it
  over the stored one, so the current client, which doesn't send the new
  fields yet, can't reset them.
- **`POST /api/games`** takes optional `autoAdvance` and `revealSeconds`.
- **`POST /api/games/:id/settings`** `{ autoAdvance?, revealSeconds? }`:
  referee only, `409` while active, `400` for `autoAdvance` on a Leitner
  game (its reveal time can change), `400` for a reveal outside 3–9 or an
  empty body. Answers with the effective values.
- **Specs** (557 server tests pass):
  - `round-flow.service.spec.ts`: the rule, and a class game with the
    setting through start, next and end; an 8 s reveal; switched off
    while paused.
  - `question-closer.spec.ts` (new): `autoNext` with and without the
    setting.
  - `game-flow.controller.spec.ts`: Start Game counts down only with the
    setting; `POST /api/games` with the settings; the settings endpoint.
  - `content-drafts.controller.spec.ts` and `game-draft.spec.ts`: the draft
    defaults and range, Create game, Duplicate, and the merge on update.

One full test run during the work had a single failure that didn't show
which test; the next five full runs all passed. Worth watching for a flaky
test.

### I3c: what was built

- **`game-authoring/RoundSettingsFields.tsx`** (new): the *Rounds open by
  themselves* checkbox and *Reveal answers for [3–9] seconds*, with the
  hint. Used on both pages.
- **Draft Game page:** under the options setting. `DraftSettings` gained
  `autoAdvance` and `revealSeconds`, and a new draft starts off and 5 s.
  They save with the other settings.
- **Game page:** a *Rounds* card at the top of the referee sidebar
  (`views/components/GameRoundSettings.tsx`). Each change saves at once
  through `POST /api/games/:id/settings` and reloads the game; a refused
  change goes back and shows the server's message. Disabled while the
  game is active (*"Pause the game to change this."*). On a Leitner game
  the checkbox is on and locked, and only the reveal time can change.
- **Chat:** `proposeGame` takes `roundsOpenByThemselves` (true only when
  the user asks) and `revealSeconds` (clamped to 3–9, 5 when missing). The
  prompt says to set them only when asked, that more than 9 seconds isn't
  possible, and that both can be changed on the Draft Game page.
  `reviseGameDraft` doesn't change settings.
- **Playwright:** `tests/class-flow.api.spec.ts` (new), with
  `setRoundSettings` / `setRoundSettingsRaw` in `fixtures/api.ts`:
  - a class game with the setting and a 3 s reveal counts down into
    round 1, refuses a settings change while active, opens round 2 after
    the reveal, and completes by itself after the last round (kept, not
    deleted);
  - a class game without the setting opens nothing by itself.
  Both pass.
- **Docs:** `docs/xAPI/leitner-method.md` → Continuous flow says class
  games with the setting use the same flow, with their own reveal time.
  `rainbow-connection/python/emoji-os/project/multiplayer-mode.md` no
  longer calls `autoNext` and `question.countdown` Leitner-only. The Zero's
  code comments still say "Leitner"; the code itself needed no change.

**E2E suite, 2026-11-29: 61 passed, 12 failed.** The failures are all
Leitner and YALLA tests (`leitner-flow`, `leitner-lifecycle`,
`leitner-planning`, `leitner.ui`, `yalla-practice`), not the class-game
ones. Most fail in the fixture's answer check (`expect(result.isCorrect)`
in `fixtures/leitner.ts`): a guess on a planned correct option comes back
wrong. Result folders with these test names were already in
`playwright/test-results` before Improvement 3 started, and tests that
never answer a round (plan preview, typed YALLA practice) fail too, so
they look older than this work. Not investigated further. A likely lead:
the Leitner setup attaches a card group to the game, and the fixture
sends made-up card ids, which the server then reads by uid.

Not checked yet: the two settings on screen, and a real game with paired
badges and a 9 s reveal.

### Decided questions (2026-11-29)

- **A round time limit:** not needed. A player who never answers holds
  the class until the referee closes the round (R8).
- **Server restarts:** the referee opens the next round by hand (R10).
- **A longer reveal for a class:** a per-game reveal time, default 5 s
  (R9).
- **Default:** off for every class game, including games made from a
  draft (R1, R4). This replaces the first version of this plan, which had
  it on for games made from a draft.

### Open questions

- **Reveals over 9 seconds** need the badge to show two digits, or the
  Zero to wait and send only the last 9 seconds as `GAME:countdown:9`.
  Left until a referee asks for one.
