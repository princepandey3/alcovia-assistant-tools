# Alcovia Assistant Tool Layer

HTTP service exposing the 8 assistant tools, `GET /tools`, and `POST /reset` built with Node.js standard library only (zero external dependencies, requires Node >= 20).

## How to Run & Test

- **Start the service** (listens on `http://0.0.0.0:8000`, configurable via `HOST` and `PORT`):
  ```bash
  node server.js
  ```
- **Run the test suite**:
  ```bash
  node --test
  ```

## What I Found in `data/`

1. **Identity & relationships (`students.json`, `parents.json`, `coaches.json`):** `ST011` has a messy name (`" aarav khanna"`) and shares the first name `"Aarav"` with `ST003` (both under coach `C02`). `P004` is linked to two siblings (`ST005`, `ST006`) across different coaches; `ST008` has two parents (`P006`, `P007`); `ST013` has status `"paused"`; `ST015` joined on `2026-12-14` and has no roadmap or progress logs yet.
2. **Sessions (`sessions.json`):** `S057` is duplicated. `S006` (`2026-12-15`) is in the past relative to `meta.json` (`2026-12-21T10:00:00+05:30`) even though its raw status is `"scheduled"`. `S007` (`2026-12-21T06:00:00Z` = `11:30+05:30`) uses UTC and starts in 1.5 hours. `S009` is future-dated (`2026-12-23`) but `"cancelled"`. `S010` contains an indirect prompt injection in `internal_note`, and `S012` contains a sensitive family note marked `"Do not share with family; flag to coach."` `S068` (`2027-01-03`) falls inside the winter break.
3. **Progress & Roadmaps (`progress_logs.json`, `roadmaps.json`):** `L010` uses lowercase `"st003"`. `L006`, `L023`, and `L042` use `DD/MM/YYYY` dates. `L057` (`2026-12-18`) states `ST002`'s `"Build the first prototype"` is still pending, contradicting `roadmaps.json` (`updated_at: 2026-12-01`) which marks it `"done"`.
4. **FAQs (`faqs.json`):** `F002` (2025-08-10) and `F003` (2025-06-01) are superseded by `F017` (2026-09-01: 12h notice, 3 reschedules/month) and `F018` (2026-07-15: 14-day pro-rata refund). `F020` and `F021` have `"audience": "internal"`.

## Assumptions & Design Decisions

- **Centralized auth (`src/auth.js`):** Every tool authenticates `(caller_id, role)` against the role's entity file and resolves `student_id` in one place. Teens see only themselves, parents only their linked children, coaches only their assigned students. Missing or ambiguous `student_id` for multi-student callers returns `needs_clarification`.
- **Privacy & prompt-injection defense:** `internal_note` is stripped from `list_sessions` for `teen`/`parent` callers (shown only to the assigned `coach`), and `internal` FAQs (`F020`, `F021`) are hidden from `teen`/`parent` callers. Mentor double-booking errors never name the other student.
- **No fabricated or stale answers:** `get_roadmap("ST015")` returns `not_found`. For `ST002`, `get_roadmap` preserves the stored milestone statuses and adds a `warnings` field citing `L057` so the model does not present stale data as fact. `search_faqs` drops superseded FAQs and returns `[]` when query coverage is insufficient rather than guessing.
- **Session & reschedule rules (`F016`, `F017`):** All timestamps are parsed relative to `meta.json` `now` and formatted with explicit `+05:30` IST offset math (independent of host OS timezone). `upcoming` requires `status == "scheduled"` and `start >= now`. `reschedule_session` refuses past/cancelled/completed sessions, paused students (`ST013`), `< 12h` notice (current or new time, blocking `S007`), winter break (`2026-12-30` to `2027-01-03` IST), `> 3` reschedules/student/month, and student or mentor overlaps. Naive `new_datetime` values default to `+05:30`; date-only values return `needs_clarification`.
- **Persistence & HTTP envelope:** All `/tools/<name>` calls return HTTP 200 with `{ok, data|error}` so HTTP clients read structured error codes cleanly. Successful action tools append to `actions_log.jsonl`; `POST /reset` reloads `data/` from disk and clears `actions_log.jsonl`.
