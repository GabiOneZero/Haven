# Implementation Plan: Real Event Creation in Google Calendar

> Sub-plan of `GOOGLE_CALENDAR_IMPLEMENTATION_PLAN.md`. Covers **creation only**
> (the first part of Paso 6 "Añadir creación, edición y borrado"). Editing,
> deletion, recurrences, guests and offline writes are out of scope.
>
> This document is written for AI coding agents: every section is an executable
> unit with exact file paths, contracts, constraints and acceptance criteria.
> Follow sections in order. Do not expand scope.

## 1. Objective

Make the new-event form (`/tabs/event-form`) create a real event in Google
Calendar: form submit → `CalendarService.createEvent` → Supabase Edge Function
action `create-event` → Google Calendar API `events.insert`. After success the
user returns to the calendar view, which picks up the new event.

## 2. Recorded product decisions

- **D1 — Category mapping.** The form category (`gabi` / `aldara` / `juntos`)
  maps to a Google **event label** resolved **by name** (trim +
  case-insensitive) against the target calendar's `labelProperties.eventLabels`.
  If the label does not exist on that calendar, the event is created **without**
  a label. Never block creation on a missing label. If the label lookup itself
  fails (network, permissions, Google error), the event is still created
  without a label and a warning is logged (`console.warn`).
- **D2 — Time zone.** The device IANA zone
  (`Intl.DateTimeFormat().resolvedOptions().timeZone`) is computed in the
  client service and sent with the request; timed events carry it in
  `start.timeZone` / `end.timeZone`.
- **D3 — Times.** When not all-day: `startTime` is required and `endTime` is
  required by the Edge Function. The client applies a default **start + 1 hour**
  only when the result stays on the same civil day. If the default would reach
  or cross midnight, the client rejects with `invalid_input` and asks for an
  explicit end time. The server has **no** default end time.
- **D4 — All-day events.** Civil dates; Google exclusive end = date + 1 day.
  All-day requests must omit `startTime`/`endTime`.
- **D5 — Destination.** `personal` → calendar `primary`; `shared` →
  environment `GOOGLE_SHARED_CALENDAR_ID`.
- **D6 — Midnight crossing.** For timed events, end must be after start on the
  same day. The client rejects a default that would cross midnight; the server
  rejects `endTime <= startTime`, so a cross-midnight event can never be
  created.
- **D7 — Post-create refresh.** After success the form navigates back to
  `/tabs/calendar?focusDate=<date>`; the calendar view focuses that month/day
  and force-refreshes when re-entered (aligned with the master plan's "se
  actualiza al abrir la vista"). Month navigation also reloads events for the
  newly visible range.
- **D8 — Source of truth.** Google Calendar remains the single source of
  truth. No Haven-side event persistence, no new tables.
- **D9 — No new Supabase artifacts.** No migrations, no new RPCs, no new env
  vars. The only Supabase-side change is redeploying the existing
  `google-calendar-oauth` Edge Function with the updated repo code (manual,
  user task, see §9).

## 3. Execution order (strict)

1. Edge Function: refactor shared helpers + new `create-event` action (§4).
2. Client: `CalendarService.createEvent` + `CalendarError` (§5).
3. View: reactive-form conversion of `event-form` with loading/error/success
   states (§6).
4. View: calendar page refresh on re-entry (§7).
5. Unit tests (§8).
6. One final `ng build` as verification. Do not run builds or vitest earlier
   than this step.

## 4. Edge Function — `supabase/functions/google-calendar-oauth/index.ts`

### 4.1 Refactor: extract helpers (no behavior change for `events`)

- `getValidAccessToken(...)`: extract the current block that loads the
  connection (`get_google_calendar_connection`), decrypts/refreshes the access
  token and persists it via `update_google_calendar_access` (today inline in
  the `events` action, roughly lines 374–416). It must return the decrypted
  `accessToken` and surface the existing typed failures (`not_connected` 409,
  `authorization_revoked` 409). Reuse it verbatim for both `events` and
  `create-event`. Do not duplicate the block.
- `fetchEventLabels(accessToken, calendarId)`: extract the current
  `calendars/{id}` fetch that reads `labelProperties.eventLabels` (today
  inline in `fetchSource`) into a helper returning the labels list. Reuse it in
  `fetchSource` and in `create-event` (label resolution, D1).

After the refactor, the `events` action must behave exactly as before.

### 4.2 New action: `create-event` (POST)

Routing follows the existing convention: the action is the last path segment;
the client calls `${functionsUrl}/google-calendar-oauth/create-event` with the
same auth headers as `events` (publishable `apikey` + user `Authorization`).

**Request body** (JSON; reject unknown `calendar` values):

```json
{
  "calendar": "personal | shared",
  "title": "string, non-empty after trim",
  "date": "YYYY-MM-DD (real civil date)",
  "allDay": "boolean (must be an actual JSON boolean)",
  "startTime": "HH:mm — required when allDay=false, omit otherwise",
  "endTime": "HH:mm — required when allDay=false, omit otherwise; must be after startTime",
  "timeZone": "IANA string — optional; the client service always sends it",
  "location": "string — optional",
  "description": "string — optional",
  "category": "\"gabi\" | \"aldara\" | \"juntos\" — optional"
}
```

**Validation failures →** `400 { code: "invalid_input" }`: body is not a JSON
object, empty/whitespace title, malformed or non-existent `date`, missing or
non-boolean `allDay`, timed event without `startTime`/`endTime`, times not
`HH:mm`, `endTime <= startTime` (timed events, D6), times present on an
all-day event, or unknown `calendar` value.

**Pre-flight checks (in order):**

1. Load the connection exactly like `events` (same helper). Missing/revoked
   connection or missing refresh token → `409 not_connected` /
   `409 authorization_revoked` (same codes and messages as `events`).
2. Scope check: `connection.scopes` must include
   `https://www.googleapis.com/auth/calendar.events` **or**
   `https://www.googleapis.com/auth/calendar`; otherwise
   `409 { code: "scope_missing", message: "Vuelve a conectar Google Calendar para habilitar la creación de eventos." }`.
3. Destination (D5): `shared` without `GOOGLE_SHARED_CALENDAR_ID` →
   `503 { code: "shared_calendar_missing" }` (same code as `events`).

**Google API call:**

`POST https://www.googleapis.com/calendar/v3/calendars/{calendarId}/events`
with `Authorization: Bearer <accessToken>`, where `calendarId` is `primary`
or the shared id (D5).

Timed event body:

```json
{
  "summary": "<title>",
  "start": { "dateTime": "<date>T<startTime>", "timeZone": "<timeZone>" },
  "end":   { "dateTime": "<date>T<endTime>",   "timeZone": "<timeZone>" },
  "location": "<optional>",
  "description": "<optional>",
  "eventLabelId": "<resolved, optional>"
}
```

All-day event body (D4, exclusive end):

```json
{
  "summary": "<title>",
  "start": { "date": "<date>" },
  "end":   { "date": "<date + 1 day>" },
  "location": "<optional>",
  "description": "<optional>",
  "eventLabelId": "<resolved, optional>"
}
```

Omit keys that are absent (no empty strings).

**Label resolution (D1):** when `category` is present, fetch the target
calendar's labels via `fetchEventLabels`, match by trimmed lower-case name; if a
match exists, include its `id` as `eventLabelId` (and return the label in the
response); if not, proceed without it. If the label lookup throws, log a
warning with `console.warn` and create the event without a label.

**Response mapping:**

| Situation | Status | Body |
| --- | --- | --- |
| Created | 201 | `{ "event": { id, calendarId, eventId, title, start, end, allDay, eventLabelId?, eventLabel?, location?, etag } }` — `start`/`end` (and `title`/`location` when present) come from Google's insert response, with a fallback to the submitted values; same field formats as the `events` action so the client reuses its parsing (`eventId` = Google event id, `calendarId` = `primary` or the shared id, `start`/`end` as ISO strings for timed events or `YYYY-MM-DD` for all-day). |
| Google 403 | 403 | `{ code: "shared_permission_denied", message: "Tu cuenta Google no tiene permisos de escritura en el calendario." }` |
| Google 429 / 5xx | 502 | `{ code: "google_failure", message: "No se pudo procesar el evento en Google. Inténtalo de nuevo." }` |
| Google network failure | 502 | `{ code: "google_failure", message: "No se pudo conectar con Google. Inténtalo de nuevo." }` |
| Google 400 (defensive) | 400 | `{ code: "invalid_input", message: "Los datos del evento no son válidos." }` |

Do not return raw Google error bodies or secrets to the client.

## 5. Client service — `src/app/shared/services/calendar.service.ts`

Add the following. Do not change existing methods; the read path keeps its
current plain-`Error` behavior for now.

```ts
export interface CreateCalendarEventInput {
  calendar: CalendarSource; // 'personal' | 'shared'
  title: string;
  date: string;             // civil YYYY-MM-DD
  allDay: boolean;
  startTime?: string;      // HH:mm
  endTime?: string;        // HH:mm
  location?: string;
  description?: string;
  category?: 'gabi' | 'aldara' | 'juntos';
}

export type CalendarErrorCode =
  | 'not_connected'
  | 'authorization_revoked'
  | 'scope_missing'
  | 'shared_calendar_missing'
  | 'shared_permission_denied'
  | 'invalid_input'
  | 'google_failure'
  | 'unknown';

export class CalendarError extends Error {
  code: CalendarErrorCode;
}
```

`createEvent(input: CreateCalendarEventInput): Promise<CalendarEvent>`:

- Applies D2 (default `timeZone` = device IANA zone) and D3 (default end time
  = start + 1 h, only when the result stays on the same civil day; otherwise
  throws `invalid_input` asking for an explicit end time). These defaults live
  in exactly this one place.
- Throws `CalendarError('invalid_input')` when `!allDay` and `startTime` is
  missing or empty, when `startTime`/`endTime` are not `HH:mm`, or when
  `endTime <= startTime` (the form validators prevent these; the service
  guards them).
- POSTs to `create-event` using the existing private `getAuthHeaders()` and
  `getFunctionsUrl()` helpers (keep the hardcoded functions-URL pattern).
- On non-ok responses, reads `{ code, message }` and throws a
  `CalendarError` with that code and the server message; missing/unknown code
  or network/parse failures → `'unknown'` with a generic message.
- Maps the `event` payload to `CalendarEvent` with the same `start`/`end`
  parsing used by `getEvents` (extract that parsing into a small private
  helper if needed; keep `getEvents` behavior identical).

## 6. Event form — `src/app/views/calendar/components/event-form/`

File: `event-form.component.ts` + `event-form.component.html` (+ existing
`.spec.ts`, `.scss`). Preserve the existing markup, Tailwind classes, and
accessibility attributes; do not restyle the form.

- Convert the native form to **reactive forms** (`ReactiveFormsModule`,
  `formGroup` on `<form id="event-form">`, `formControlName` per input).
  Control names keep matching the existing `name` attributes:
  `title`, `date`, `startTime`, `endTime`, `allDay`, `calendar`,
  `location`, `description`, `category`.
- Validators:
  - `title`: required, non-empty after trim.
  - `date`: required.
  - `startTime`: required when `allDay` is unchecked (toggle with
    `setValidators`/`clearValidators` on change, or a group-level check).
  - `endTime`: optional; when both times are present, end must be after start
    (cross-control validation; surface a single group-level error message).
  - `calendar`: select with values `personal`/`shared`, default `personal`.
  - `category`: optional radio group (`gabi`/`aldara`/`juntos`).
- When `allDay` is checked: disable the `startTime`/`endTime` controls (visual
  disabled state), exclude them from validation, and do not send them.
- Component state (signals):
  - `submitting: boolean` — disables the submit button and shows its loading
    state while `createEvent` is in flight.
  - `error: CalendarError | null` — rendered as an inline alert above the
    submit button with `aria-live="polite"`. Show the server `message`. For
    `not_connected`, `authorization_revoked` or `scope_missing`, add an action
    link/button to `/tabs/calendar` (where the connect flow lives).
- Submit handler: build `CreateCalendarEventInput` from the valid group value
  (omit empty `location`/`description`), call
  `calendarService.createEvent(...)`. On success: navigate to
  `/tabs/calendar` with `queryParams: { focusDate: <event date> }` so the
  calendar can select the created day. On failure: set `error`, keep the form
  values intact so the user can fix and retry.
- Never log form values that include user content beyond what is already
  logged in the project's existing patterns; no sensitive data in logs.

## 7. Calendar page — `src/app/views/calendar/page/calendar.page.ts`

- In the existing `@HostListener('ionViewWillEnter') onViewWillEnter()`,
  track a private `hasEnteredView` boolean. First entry: do nothing extra
  (`ngOnInit` already triggers `refresh(false)`; `refresh` dedupes via
  `refreshPromise`). Subsequent entries: `void this.refresh(true)` (force:
  invalidates service caches and refetches), so an event created in the form
  appears when the user comes back (D7). No extra fetch on first entry.
- In the `queryParamMap` subscription, when `focusDate=YYYY-MM-DD` is present:
  switch to the calendar view, set `month` to the first day of that month and
  `selectedDate` to that day, force a refresh for that month's range, and then
  remove the `focusDate` param with `replaceUrl` so a later creation on the same
  date still triggers the jump.
- In `moveMonth`, call `void this.refresh(true)` after updating `month` and
  `selectedDate`, so previous/next month fetch their own event range instead
  of reusing the initial load.

## 8. Unit tests (implemented; run with `npm run test:unit`)

- New `src/app/shared/services/calendar.service.spec.ts` (Vitest, mock
  `fetch` and the auth/session path the same way other specs do):
  - `createEvent` POSTs to `${functionsUrl}/google-calendar-oauth/create-event`
    with the expected body (timed and all-day shapes) and auth headers.
  - Applies default end time (+1 h) and device `timeZone`.
  - Rejects a default end time that would cross midnight, a malformed
    `startTime`/`endTime`, and `endTime <= startTime`, without calling `fetch`.
  - Maps 409/403/502 responses to `CalendarError` with the right
    `code`/`message`, including `shared_calendar_missing` (503); missing code →
    `'unknown'`.
  - All-day requests send no times.
- Update `src/app/views/calendar/components/event-form/event-form.component.spec.ts`:
  - Invalid form does not call the service.
  - Valid submit calls `createEvent` with the expected input and navigates to
    `/tabs/calendar`.
  - `CalendarError` sets the inline error state and preserves form values.
  - Checking `allDay` disables the time controls.
- Update `src/app/views/calendar/page/calendar.page.spec.ts`:
  - A forced refresh that arrives during an in-flight load queues a second
    load; the cache is invalidated only when that queued load starts.
  - Navigating to another month triggers a refresh for that month's range.
  - A `focusDate` query param selects the created event's day/month, refreshes
    that month, and is removed from the URL.

## 9. Supabase side (manual, user task via dashboard/CLI)

- **No migrations, no new RPCs, no new env vars.** The default OAuth scope
  already includes `calendar.events`; `GOOGLE_SHARED_CALENDAR_ID` is already
  configured.
- **Redeploy the `google-calendar-oauth` Edge Function** with the updated repo
  code (dashboard → Edge Functions → deploy, or
  `supabase functions deploy google-calendar-oauth`). The repo file is the
  source of truth.
- Until it is redeployed, remote `create-event` returns `404` ("Acción no
  encontrada."); the form shows the generic creation error. Expected during
  development, not a bug.
- Optional (in the **Google Calendar** UI, not Supabase): create the event
  labels "Gabi", "Aldara" and "Juntos" on the shared calendar so category
  colors appear in the lists (see `event-tag.utils.ts`). Missing labels never
  block creation (D1).

## 10. Out of scope

- Event editing, deletion, recurrences/exceptions, guests, offline writes,
  iOS.
- Migrating the read path (`getEvents`, `getConnectionStatus`) to
  `CalendarError` (possible follow-up; keeps this change focused).
- Timed events that cross midnight.
- Any new Haven-side persistence of events.

## 11. Definition of done

- [ ] `create-event` action in the Edge Function; `events` behavior unchanged
      after the helper refactor.
- [ ] `CalendarService.createEvent` + `CalendarError` (typed, stable codes).
- [ ] Reactive event form: validation, disabled times on all-day, loading
      state, inline error with retry/reconnect, success returns to calendar.
- [ ] Calendar view force-refreshes on re-entry and shows the new event.
- [ ] Unit tests in place (§8).
- [ ] `ng build` passes (single final run).
- [ ] Manual E2E after the user redeploys the function: create a personal and
      a shared event from the form; both appear in Google Calendar and in
      Haven after returning.

