# Developer Automation Desktop (DAD)

Developer Automation Desktop (DAD) is a multi-tool desktop environment for developers, built with Electron, React, and TypeScript. Its first tool tab is **Agent Smith**, a terminal manager for OpenCode and GitHub Copilot CLI that lets you run multiple coding-agent sessions side by side, persists them across restarts via tmux, and wraps them in an Atompunk Pip-Boy aesthetic.

---

## Features

### Tool tab system
The app supports **tool tabs** — each tab hosts its own tool with its own panel layout. The tab bar sits between the title bar and the workspace area.

- **Tab types** are defined in `TOOL_TABS` (in `layout.ts`). `agent-smith`, `rest-room` and `tab-pull-request` exist; the union type `ToolTabId` grows as tools are added.
- Each `ToolTabDef` is the tab's complete definition: `id`, `label`, the `PanelType`s it may host (`panelTypes`), and the layout it boots with (`defaultInstances`). Adding a tab is a one-object change.
- `panelTypes` is **enforced**, not advisory: `spawnPanel` and `spawnGlobalPanel` reject a type the active tab does not allow, `validateState` drops disallowed types on load, and the Panel menu is generated from it.
- **Only one tab is active** at a time. Clicking a tab switches which workspace is visible.
- **A tab mounts the first time it is activated and is never unmounted after.** Inactive-but-mounted tabs are hidden with `.workspace--hidden { display: none }`, so their panels keep their PTYs and xterm buffers across tab switches. `App.tsx` tracks this in a `mountedTabs` set that is only ever added to. Mounting lazily also guarantees a panel's first size measurement happens on a laid-out container — `fitAddon.fit()` is a silent no-op on a `display: none` element and would otherwise leave a terminal at a stale 80×24.
- Tabs cannot be closed, hidden, or reordered.
- Each tab has its **own layout state** persisted independently to `localStorage` (`dad-dashboard-<tabId>`). The layout store holds every tab's state in `tabs: Record<ToolTabId, DashboardState>` at all times, independent of what is mounted. Consumers read it through selectors (`useTabInstances`, `useTabLocked`, `useActiveInstances`, `useActiveLocked`) — there are no top-level `instances` / `locked` fields.
- **The layout blob holds panel geometry and identity only.** It is gated by `validateState`, so a malformed or oversized payload there discards the whole tab's layout. Features that need to persist panel *content* must use their own storage key or `settings.json`.
- Session lifecycle actions (`destroyLinkedPanels`, `switchDefaultPanels`) iterate **every** tab, so archiving a session cannot orphan panels in a tab that is not currently active. Interaction-driven actions (drag, resize, close, maximize) stay scoped to the tab they originate from, because only the visible tab is interactive.
- The **Panel menu** sits in its own bar below the tab bar and is contextual — it is generated from the active tab's `panelTypes`, giving a visibility toggle per singleton plus the Notes submenu when `notes` is allowed.
- The **Settings dropdown** sits at the right end of the tab bar (global, not per-tab).
- The **TODO button** (`list-todo` icon) sits left of the first tab. It is not a tab: it toggles the app-wide TODO list (below) and never changes the active tab or takes the tab outline.

**UI:** `ToolTabBar.tsx` renders the tab row. Active tab text is `--c-bright`; inactive tabs are `--c-mid` and brighten to `--c-bright` on hover. The tab bar has a `2px solid var(--c-bright)` bottom border; the active tab's bottom border matches the background colour to "cut into" the line (classic tab pattern). The TODO button follows the inactive-tab look, and stays `--c-bright` with a small glow while the list is open.

### TODO list (29)
An app-wide task list that floats above whichever tab is active. Open tasks can be prioritised, then resolved (`Done`) or archived (`Abandoned`); every task has a status, a markdown description and a list of external references.

**An overlay, not a layout panel.** It is deliberately **not a `PanelType`** and is in no tab's `DashboardState`: one panel, one geometry, shared by every tab. `TodoLayer` is rendered once by `App`, inside `.app-body` after the workspaces. It is `position: absolute; inset: 0` (the same box as the active workspace, so placements mean the same grid cells), `z-index: 10000` (above a dragged panel's 9999) and `pointer-events: none`, with only the panel itself taking the pointer.
- **Panel machinery:**
  - It reuses `WorkspacePanel` (`closable={false}`, so there is no `✕`) and `usePanelDrag`, so it moves, resizes and snaps exactly like a grid panel.
  - Lock follows the **active** tab: it blocks moving and resizing, but never opening or closing.
  - Maximize is `toggleFullGrid`, not `computeMaximize`. A panel alone in its layer would otherwise "expand into empty space" to the full grid without recording `preMaximizePlacement`, and double-click could never restore it.
- **Geometry** lives in `layoutStore.todoPanel` and is persisted to its own key, `dad-todo-panel`, validated by `validateTodoPanel`. The default is `TODO_DEFAULT_PLACEMENT` (`x3 y2 w18 h20`). The per-tab blobs are validated per tab, so they cannot hold app-wide geometry. `open` is never persisted: the list always starts closed.
- **Keyboard:** it is not in the `PANELS` menu or the Ctrl+Tab cycle. Plain Tab still wraps inside it, because the active `Workspace`'s window-level handler scopes by `closest('[data-panel-id]')`, not by its own root. Opening moves focus into the panel.

**Closing.** Three ways, chosen so that no single press can trigger two of them:
- **The button** (`data-todo-toggle`) toggles.
- **Escape** closes the list, but only if no field inside it used the key. A field marks it with `defaultPrevented`, and the handler also ignores Escape from an editable target.
- **A press anywhere outside the panel** closes it, through a capture-phase `pointerdown` on `document` that is registered only while the list is open:
  - Capture and `pointerdown` are both required. A panel header starting a drag calls `preventDefault` on `pointerdown`, which cancels the compatibility `mousedown`, and the session list stops propagation.
  - The TODO button is skipped, so its click stays the only toggle. Closing on the press as well would make that click reopen the list.
  - The layer itself never takes the pointer, so "inside" means the panel.
  - A field still being edited is blurred first, so it confirms through its normal path.
  - A press on another tab therefore closes the list too.

**Stacking.** `.app-body` is `isolation: isolate`, so the layer's z-index competes only inside the workspace area. It stays below the CRT overlays (9998–10001), the tab bar and app-level dialogs. Dialogs opened from inside a panel would otherwise be confined to that panel's stacking context, under the list, so they are raised into the top layer (see *Menus and the top layer*).

**Storage.** A `todo_tasks` table in `sessions.db`, owned by `TodoManager` (`src/main/todos.ts`) on the notes DB handle and exposed over `todos:*` IPC.
- **Columns:** `id`, `status`, `description` (markdown), `refs` (a JSON array of raw strings, exactly as typed), `created_at`, `sort_order`, `resolution` (`done`/`abandoned`; `NULL` means open) and `resolved_at`.
- **New tasks:** take `MIN(open sort_order) - 1`, so they land on top without rewriting other rows. `reorder` renumbers the open tasks `1..n`, and touches open rows only.
- **Validation:** `resolve` only acts on an open task. Status is capped at `TODO_STATUS_MAX` (50, in `types.ts`, so the renderer's `maxLength` shares it) on the main side as well. A corrupt `refs` cell reads as `[]` rather than hiding the task.
- **`todoStore`:** writes are optimistic, and a failed IPC write re-reads the database rather than leaving the list disagreeing with it.
  - `openTasks` (by `sort_order`) and `archivedTasks` (by `resolvedAt` descending, so same-day tasks are newest first) are pure helpers.
  - `editRequest` asks a new task's description to open in edit mode.
  - Section collapse state is in `dad-todo-sections`: OPEN expanded and ARCHIVED collapsed by default.

**Layout (`TodoPane`, `TodoRow`).**
- **Sections:** `NEW TASK` and the OPEN section scroll together on both axes. ARCHIVED is pinned to the bottom like `ARCHIVED SESSIONS`: collapsed it is just its header, and expanded it grows upwards to at most half the panel, with its own scroll area. Both use `CollapsibleSection`.
- **Column widths** are CSS custom properties on `.todo-pane__table`, shared by the heading row and every `TodoRow`.
  - They are in `ch` at the description's 13 px, so the description's 50-character minimum means its own characters.
  - `.todo-pane__content { min-width: min-content }` makes a narrow panel scroll sideways instead of squeezing that minimum.
  - The description must stay `overflow-wrap: anywhere`, or a long URL would raise its min-content width past 50ch.
- **Hover buttons:**
  - Move-to-top/bottom (`LayersArrowUp`/`LayersArrowDown`) sit on the left, each in a fixed slot so a lone one still lines up.
  - Resolve/Archive/Remove (`SquareCheck`/`SquareX`/`Trash`) sit right after the last column, in a slot that is `position: sticky; right: 0`. When the row is wider than the panel, that slot pins to the visible edge over the columns beneath until scrolling makes room. Every cell repaints the row colour (`background: inherit`), so the slot is opaque.
  - Every hover button hands focus to the panel on `mousedown` (`focusOwningPanel`). The buttons unmount as they are clicked, and the hand-off also confirms a field still being edited.
- **Remove** swaps the three buttons for the `[✓]`/`[✕]` pair of `DropdownDeletableItem`. `useDismiss` on the slot cancels it on an outside press or Escape, and only one task can be confirming at a time.
- **Reordering** uses `useDragReorder`, exactly as the session list does, restricted to OPEN (`.todo-pane__open`). Links and anything `contenteditable="true"` never start a drag.

**Fields.** Blur is the single commit path. Enter (Status, References) and Escape hand focus back to the panel, which blurs the field, so a second Escape closes the list. Editing starts on `click`, not `mousedown`, so a press that turns into a drag never starts an edit, and `isGesture()` suppresses the click that follows a drop.
- **Status:** an `<input maxLength={TODO_STATUS_MAX}>`; it may be left empty.
- **Description:** one CodeMirror per row, built from `markdownEditorExtensions()`, so it is exactly the Notes editor. A `Compartment` switches it between read-only and editable.
  - **Read-only:**
    - The editor takes no pointer events. The wrapper takes the click and `posAtCoords` puts the caret where the user clicked, and CodeMirror never starts a selection during a drag.
    - It is clamped to 4 × `defaultLineHeight` unless hovered or editing, with a `…` while clipped.
    - It renders each `[text|http(s) address]` as its linked text (`utils/inlineLinks.ts`). That link opts back into pointer events and stops the click, so it opens instead of starting an edit.
  - **Editing:**
    - It autosaves 500 ms after typing stops.
    - Blur and unmount flush the save.
    - It shows the raw syntax.
- **External References:** chips (`state-chip--neutral`, plus the shared `state-chip--link` for a link), labelled by `parseRef`:
  - Rules:
    - An `http(s)` address is a link.
    - `[text|address]` shows `text`; the address follows the **last** `|`, because page titles contain pipes.
    - Any `…/browse/<KEY>` address shows the key.
    - A bare key matching `JIRA_KEY_PATTERN` links to `JIRA_BROWSE_URL`.
  - Chips are capped at `100% - 4ch`, so there is always a click target beside a long one. Without the cap, a column of link chips would leave nothing to click but links.
  - Editing is a small CodeMirror driven by `referencesEditor` (`utils/todoRefsEditor.ts`). Finished values are chip widgets, held as **explicit ranges in a `StateField`** and registered as `atomicRanges`, so the arrow keys, Backspace and Delete treat a chip as one unit with no custom key handling.
  - Stored values are never re-parsed. Only text typed between chips goes through `refSegments`, where a comma or line break outside `[ … ]` finishes a value. Re-deriving every chip from the text would let a stored value with an unclosed `[` swallow the values after it.

**Pasting links (`utils/linkPaste.ts`).** Edge copies a link as `<a href="…">page title</a>`, with only the bare address as plain text. Pasting such a link into Description or References inserts `[title|address]`.
- **Where the title comes from:** DAD runs under XWayland, and WSLg bridges the Windows clipboard's HTML to Wayland clients only: Electron sees the plain address alone. So when the paste event carries no HTML, `clipboard:readHtml` (`src/main/clipboardHtml.ts`) tries `clipboard.readHTML()` and then `wl-paste --type text/html`, with a 1 s timeout. A missing `wl-paste` means no HTML.
- **When it applies:** `pastedLink` uses the HTML only when it is exactly one anchor to the address being pasted, which also guards against stale clipboard HTML. The title is reduced to one line, with `[` `]` turned into `(` `)`. Anything else pastes normally.
- **Timing:** the text lands a moment after the paste. If the document changed in the meantime, it is inserted at the current selection.

**Built from shared pieces** extracted for this feature:
- `usePanelDrag` (from `Workspace`) and `computeMaximize` (from `layoutStore` and `Workspace`).
- `useDragReorder` and `moveBefore` (from `SessionList`).
- `CollapsibleSection` (from the PR list).
- `markdownEditorExtensions` and `.md-editor` (from `NotesPane`).
- `absoluteDate`, `focusOwningPanel`, `JIRA_KEY_PATTERN` (now in `src/main/jiraKeys.ts`).
- `.drag-ghost`, `.reorder-*` and `.panel-drag-shadow` in `pipboy.css`.

### Rest Room tab
The REST tooling tab. It is session-unbound — it has no Sessions panel and no notion of an active session. It hosts three singleton panels, laid out left-to-right in pipeline order, plus Notes:

| Panel | Type | Default placement | Status |
|---|---|---|---|
| API Picker | `api-picker` | `x0 y0 w6 h24` | Implemented (R2, R5) |
| REST Crafter | `rest-crafter` | `x6 y0 w10 h24` | Implemented (R3) |
| REST Response | `rest-response` | `x16 y0 w8 h24` | Implemented (R4) |

All three are singletons: always present in the tab's default layout, never destroyed. The ✕ button hides them and the Panel menu toggles them back — exactly the Sessions panel model, now generalised over `SINGLETON_TYPES` rather than hardcoded to the string `'sessions'`.

### API Picker panel
The first functional Rest Room panel (R2). It browses the internal API-docs catalogue, drills down service → contract version → operation, and publishes the chosen operation for the REST Crafter (R3) to build a request from.

**Backend.** API-docs is a plain REST API, not a scrapeable SPA. `src/main/apidocs.ts` owns all of it; the renderer never issues a request and never sees a token.

- **Runtime config** — `https://apidocs.nykredit.it/config.json` is public and supplies the API base, OAuth client id, security host and redirect URI. It is fetched once, cached in memory, and falls back to hardcoded values if unreachable, so a platform move needs no DAD release.
- **`Accept` headers are not interchangeable.** `/services` and `/authorizations` are HAL and answer **406** to `application/json`; contracts must be requested with `application/json`, which makes the server transcode YAML to JSON (so DAD needs **no YAML parser**). Service detail additionally carries the official client's `;t=<epoch-ms>` cache-buster.
- **Caching** is in-memory in the main process only — service list for the app's lifetime, contracts in a bounded 20-entry map. Nothing is written to disk. The panel's ⟳ button clears the caches, reloads the current level and re-resolves the selection.
- **HAL links** (`_links.documentation.href`) are preferred over constructed URLs, but only after `safeHref` confirms same host, **same scheme** and a path under the API base — a downgraded link would leak the bearer token in cleartext.

**Contract parsing (`parseOperations`).** Contracts are **Swagger 2.0 or OpenAPI 3.x** — roughly a third of the catalogue is OpenAPI 3 — and accept-versions are encoded as a terminal `#v=N` fragment on the `paths` key (`/consents/{consentId}#v=4`) in **both**, so one endpoint appears as several keys. Everything the two specs disagree about goes through a normalising helper (`specKind`, `contractPrefix`, `resolveLocalRef`, `normalizeParameters`, `operationProduces`, `operationConsumes`, `operationBodySchema`); the rest of the parser is spec-agnostic:
- strips only the anchored `/#v=(\d+)$/`, leaving any other `#` in a path intact;
- iterates a whitelist of HTTP methods, so `parameters` and `$ref` on a path item are not mistaken for operations;
- **merges path-level `parameters`** with the operation's (operation wins on `name`+`in`) — omitting them would drop required parameters from what R3 receives;
- **inherits root-level `produces`/`consumes`** when a Swagger 2.0 operation declares none. OpenAPI 3 has neither: the `produces` equivalent is the union of `responses.<2xx>.content` keys (which do carry `;v=N`), and `consumes` is `requestBody.content`;
- **expands `$ref` parameters before merging.** OpenAPI 3 contracts reference `components/parameters`, and a raw `$ref` entry has neither `name` nor `in`, so merging first would let a path-level and an operation-level reference to the same parameter both survive;
- groups by `METHOD` + real path, sorts variants newest-version-first, and marks a row deprecated **iff its newest variant is**, while each variant keeps its own flag so the version picker can strike through an older deprecated version of a live operation;
- assigns each row its first Swagger `tag` (or `UNTAGGED`) and orders rows **alphabetically by tag** (`localeCompare`, so it is case-insensitive and locale-aware), then by path and method. The contract's declared tag order is deliberately ignored. `UNTAGGED` is a synthetic bucket rather than a real tag, so it always sorts last.

**UI.** Three-level drill-down with a breadcrumb, sized for a 6-column panel. Services are grouped under two collapsible categories, **Favorites then All**, each headed `<Name> (<count>)`; both start expanded and the collapse state is memory-only, matching the operation tag groups. Both headers always render, empty or not, so the list never reflows as the last favorite is removed and the feature is not invisible before first use. There is **no** service count line above the list — the per-category counts replace it. The list is filtered **live** as the user types (no Enter, no search button — the full list is fetched once); Escape in the search box clears it. Matching is all-terms-AND, order-independent, case-insensitive, against the service name only, and is applied to each category independently. Only the `default` category is shown — a service published solely under `partner`/`domain` is invisible. Sorting uses `Intl.Collator(numeric: true, sensitivity: 'base')`, since the API's own order is not numeric-aware. Versions appear in three collapsible sections (**Releases open; Pre-releases and Branches collapsed**) — releases and pre-releases share version names, so a selection is only unique as *(service, category, type, name)*. Operations are grouped under collapsible tag headers, all open by default, with a collapse/expand-all toggle beside the operation count. Clicking an operation **or any of its version chips** selects immediately and publishes to the store.

**Favorite services (R5).** A service belongs to exactly one category. Favorites persist to `localStorage` key `dad-rest-favorites` — its own key, since the per-tab layout blob is geometry only — as a plain sorted name array, size-capped at 64 KB and validated on load, so a corrupt payload degrades to "no favorites" rather than a broken picker. Ordering inside Favorites is alphabetical, never most-recently-added, so a row cannot jump under the cursor.

- **The star slot is absolutely positioned** at the row's right edge with an opaque background tracking the row state (`--c-bg` / `--c-panel-hover` / `--c-active`). A flex sibling would be pushed out of sight by a long service name in a narrow panel; this keeps it inside the panel and painting over the name instead. The name reserves matching right padding, so it ellipsises before it ever reaches the star.
- **`star` at rest, `star-minus` on hover**, swapped by CSS in the one slot, so the width never changes and the always-on marker is never itself clickable. Non-favorite rows show `star-plus` on hover only.
- **The star button suppresses focus** via `onMouseDown` `preventDefault`, not just `tabIndex={-1}`. Chromium focuses a clicked button regardless of tab index, and this one unmounts the instant it is clicked as the row changes category — focus would land outside the panel, clear `focusedInstanceId` and silently disable Tab navigation. Same class of trap as the session list's ✕ button.
- **A row is only labelled `(unavailable)` once a catalogue has actually loaded**, gated on `servicesLoaded` rather than `services.length`. Before the first fetch returns, and after any failure, an empty service list says nothing about whether a favorite still exists — without the gate every favorite would be marked unavailable while off VPN. Such a row stays at `--c-mid` (no text may be dimmer), loses its hover brightening, and does nothing on click, but can still be un-favorited.
- **`servicesLoaded` means "the list in `services` came from a request that succeeded."** It also gates `loadServices`' early return, which previously tested `services.length > 0` — that refetched an empty-but-valid catalogue on every mount and let a stale list block a retry after a failure. `refresh` clears it up front and restores it beside the fetched list, so a failing versions or operations reload further down the same `try` does not discredit a catalogue that loaded fine.

**Path prefix.** Swagger 2.0 uses `basePath`; OpenAPI 3 replaces it with `servers`, which is a list of whole deployment URLs and only sometimes carries a prefix. `contractPrefix` therefore takes **the first `servers[].url` whose pathname is neither empty nor `/`** — reading `servers[0]` blindly would drop the prefix for any service that happens to list `http://localhost:9080` first. Some OpenAPI 3 services are OpenShift/PaaS deployments not reachable through any gateway in the environment table at all; DAD composes a plausible URL and the call simply fails, which is visible before sending.

**Selection.** `restStore` holds navigation and the current selection. Only the **seven-field identity** (`service`, `category`, `type`, `version`, `method`, `path`, `acceptVersion`) is persisted, under `localStorage` key `dad-rest-selection` — never the parsed operation, which would go silently stale when a contract is republished. On startup the contract is re-fetched and the operation re-resolved, with a **three-way** outcome: resolved; cleared if the contract loaded but no longer contains it; or held as `pendingSelection` if the fetch failed (latched, no credentials, off VPN) so a valid selection is never discarded by a transient failure.

**What the Crafter receives** (`RestSelection`): provenance, `method`, `path`, `fullPath` (prefix joined, not concatenated), accept/consumes headers plus the full `produces`/`consumes` lists that drive the dropdowns, merged `parameters` **with the Swagger 2.0 `in: 'body'` entry removed** (the body has its own tab), `requestBodySchema` still unresolved as its raw `$ref`, and `bodySkeleton` — the same schema fully expanded and pretty-printed. `definitions` is served separately by `apidocs:definitions`, which **refetches by contract identity on a cache miss** so the payload stays valid after eviction or a restart, and returns `components.schemas` for OpenAPI 3 contracts.

### REST Crafter panel
The second functional Rest Room panel (R3). It takes the operation published by the API Picker and composes an executable request: environment, URL, headers, parameters and body.

**Body skeleton (`src/main/restSchema.ts`).** Expands a body schema into something editable: all properties (not only `required`), leaves filled `example` → `default` → first `enum` → type placeholder, one sample element per array, `allOf` merged left to right, `oneOf`/`anyOf` taking the first branch. Self-referencing schemas are cut where a `$ref` is already on the expansion stack, backed by a hard depth cap of 12. An operation that **declares no body yields an empty string, not `{}`** — `{}` is itself a body and gets rejected by endpoints documenting none — while a body that is declared but unresolvable still yields `{}` so there is something to type into.

**Environments (`src/main/environments.ts`).** All 24 environments from `helper-scripts/nrp/get_token.sh`, ordered `p0, m0, es1, et1–et4, t0–t15, local`, defaulting to `p0`. `get_base_url.sh` only defines 10 base URLs; the rest are derived from the pattern (`t0` is the one environment whose *security host* breaks it). Every environment uses the **restless** client id `f3bf1c76-…`, which is not api-docs' — client ids are resource-scoped, and a token minted for the wrong one is refused with `403`, never `401`. `local` has no OAuth at all: it sends a fixed Base64 credential, as `Bearer` rather than `Basic`, matching the reference implementation. **There is no production guard** — write operations against `p0` are deliberately unguarded, because authorisation is enforced server-side by the token.

Because `getToken` caches on `securityHost|clientId` and every environment has a distinct security host, "a token per environment, acquired on first use" falls out of the existing cache with no extra machinery.

**Execution (`src/main/rest.ts`).** Deliberately does **not** use `withToken`: that helper throws on every non-2xx and converts `403` into a configuration error, which is right for api-docs and wrong here — a `401`, `403` or `500` from a target API is a legitimate result the user needs to read, so every status is returned verbatim. A `401` is retried exactly once, and only when DAD minted the token itself (`autoAuth`) and the environment uses OAuth. 60 s timeout, `redirect: 'manual'` (a 302 is a result worth seeing), normal TLS verification, no proxy handling. Response bodies are capped at 5 MB with a `truncated` flag. Transport failures are **returned** as `{ ok: false, error }` rather than thrown, so the Response panel has one delivery path. `buildUrl` reuses `joinPath` from `apidocs.ts` so the executed URL is byte-identical to the displayed one. A body is attached for every method **except GET and HEAD**, which `fetch` refuses outright.

**Request composition (`src/renderer/stores/restCraft.ts`).** Pure, unit-tested helpers shared by the URL bar and the send path, so what is shown is what is sent. `headerValues`/`paramValues` hold **only what the user typed**; the rendered value is `userValue ?? contractDefault ?? ''` and the `...` placeholder is an HTML `placeholder`, never a value, so it can never be transmitted. Header rows are ordered Authorization, Accept, Content-Type, contract headers (required first), then custom. `Accept` appears **once** even though contracts also declare it as an explicit header parameter, and is pre-filled from the operation's media type. The wireframe's "Consumes" row is really **`Content-Type`**: shown only for operations that take a body, falling back to `application/json` when the contract declares no `consumes`. Rows with an `enum` (or several `produces`) render as a **combobox — an editable input plus a value list, never a bare `<select>`**, because `Accept` must stay overwritable and any header must be clearable to nothing so it is not sent.

**URL.** Read-only but selectable. The environment base URL renders `--c-mid` and everything from `fullPath` onwards `--c-bright`, as a single inline flow so copying it yields no line break. Path parameters are substituted live and percent-encoded; unfilled ones stay literal `{name}`. Filled query parameters append a live query string. **Unfilled path parameters block the send**; missing query parameters never do, since testing an endpoint without one is legitimate.

**Method.** The send button is labelled with the method it will use and carries a caret dropdown offering `GET, HEAD, POST, PATCH, PUT, OPTIONS, DELETE`. The picked operation supplies the default; an override lets the user probe an endpoint with a verb the contract does not document — a `HEAD` to check existence, an `OPTIONS` to read the allowed set off a 405. The override is **in memory only and reset whenever an operation is picked**, so a `DELETE` chosen for one endpoint can never carry over to another; it is deliberately absent from the request draft for the same reason. `BODYLESS_METHODS` lives in `src/main/restMethods.ts` — a pure module with no `fs`/`path`/`electron` imports, so the renderer imports it directly (the `workspaceKeys.ts` precedent) rather than keeping a second copy of the list.

**Selection changes.** The environment and the bearer token always survive. Typed values survive where the new operation still has a row of the same key, so re-picking an operation at another accept-version keeps its path parameters and drops query parameters that version lacks; `Accept` is **always** re-taken from the new operation. Custom headers and parameters survive only while the **resource** (service + method + path) is unchanged. A hand-edited body survives only when the new `bodySkeleton` is textually identical to the one it was edited against — which is why the draft persists a `bodySkeletonBaseline`, without which a restart would silently overwrite the body it exists to preserve.

**Tokens in the renderer.** R2's rule was that tokens never leave the main process; R3 deliberately relaxes it so the Authorization header can be shown and edited (`rest:token`). The token is still **never written to disk** — it is excluded from the request draft. Editing the field sets `authManual`, which stops an environment change overwriting it; the ↺ button inside the field clears that flag and re-fetches.

**Account safety.** Only one token acquisition is in flight at a time (`tokenRequestInFlight` in `restStore`), and a resolution whose environment is no longer selected is discarded. `getToken`'s latch is keyed by **credentials, not target**, and is checked *before* acquiring, so one rejection already blocks every other environment; the guard exists only to stop simultaneous acquisitions to different security hosts in the same tick. Tokens are acquired on an explicit environment change, on reset, or when the panel is first opened — **never at app startup**, since the Rest Room tab only mounts when the user activates it.

**Draft persistence.** `localStorage` key `dad-rest-draft` holds the environment, header and parameter values, custom rows, body text and skeleton baseline — **never the Authorization value**. Written debounced (300 ms), capped at 256 KB, and validated field-by-field on load; a malformed blob is discarded rather than half-applied. It has its own key because the per-tab layout blob is geometry only.

### REST Response panel
The third functional Rest Room panel (R4). Every executed call gets its own closable tab; JSON bodies render as a collapsible tree, and links inside a response can be followed.

**History.** `restStore.responses` is a `ResponseTab[]` held **in memory only** — responses are deliberately dropped on restart, so there is no storage layer, no SQLite table and no `localStorage` key for them. It is **unbounded**: a tab is removed only when the user closes it. Tabs append right and activate; closing the active tab activates its right-hand neighbour, falling back to the left. Every send opens a new tab rather than replacing one, so two runs of the same request can be compared. Tab titles are the api-path with the full URL as the tooltip. The strip is the shared `TabStrip` (see Notes panel → Tab strip), without `+` or rename.

**Tree model (`src/renderer/stores/responseTree.ts`).** Pure and unit-tested. `buildRows` flattens the parsed body into a visible row list, which is what lets striping follow **visible order** (so it stays correct as nodes open and close) and keeps a future virtualisation a drop-in change. Key points:
- **Row ids are structural** — parent id plus child *index*, never the property name. A key containing `.` or `[` would otherwise collide with a genuinely nested route, toggling unrelated nodes and duplicating React keys; a followed link returns arbitrary JSON from any service, so keys are uncontrolled.
- **A response opens with its top level expanded and everything below it collapsed.** `expanded` is a set of ids, so absence means collapsed; `topLevelExpandableIds()` supplies the opening set. That default is discarded in favour of a fully collapsed tree if it would already exceed the 10,000-row budget, so a wide response cannot hang the renderer before the user has asked for anything. It applies only while a tab has no expansion state of its own — collapsing everything by hand sticks.
- **Empty containers are leaves** rendered inline as `[]` / `{}` with no control — a `+` that expands to nothing reads as a bug.
- **A link is any string value that is an absolute `http(s)` URL**, whatever the property is called. This catches the `href` convention (`rs-consent` alone has 36 and no `_links`), HAL `_links.<rel>.href`, and one-offs like `documentUrl` without maintaining a list.

**Body classification.** Driven by `Content-Type` (looked up case-insensitively) plus a parse attempt: JSON under 1 MB becomes a tree; a JSON body that fails `JSON.parse` (proxy HTML, truncation) or exceeds 1 MB falls back to raw text with a notice; XML/Atom/text render raw; `application/pdf` and other binary types show a type-and-size placeholder rather than bytes; an empty body says so. The 1 MB threshold is a **render** limit — R3's 5 MB cap is a transport limit and does nothing to protect the renderer. Media-type matching is on a `json`/`xml` substring, **not** the `+json` convention: the catalogue publishes `application/vnd.nykredit-v2=xml` with an `=`.

**Following a link.** Clicking fires a single `GET` at the absolute URL, opening its tab immediately in a loading state. **There is no way to discover the target's accept-version in one request** — `*/*` and plain `application/json` are both refused by strict services with "missing version information", the 406 names no supported version, `OPTIONS` reveals nothing, and the target service may not be in api-docs at all (`/effective-mortgage-loan` is served by no published service). So DAD does not guess: it tries `application/json;v=1` and always offers **COPY TO CRAFTER**, which loads the link's path, query parameters and headers into the Crafter so the user can set the version themselves. That hand-off fabricates a stand-in selection (the Crafter is otherwise built around a contract-picked operation) and switches to the environment serving that host, warning inline rather than silently retargeting when the host is unknown.

**Expand-all and collapse-all** are two separate buttons, not one toggle — with the tree opening part-expanded, a single button's next action is not predictable from a glance. Expand-all reaches every level and refuses above 10,000 visible rows rather than hanging the renderer (there is no virtualisation); collapse-all writes an explicit empty set, so a deliberately collapsed tab does not spring back to the opening expansion. Icons mirror `ApiPickerPane`'s. Expansion state is owned by `RestResponsePane` (a map keyed by tab id) rather than by the tree, because the controls live in the pane header; the map entry is dropped when a tab closes.

**Body search.** Ctrl+F within the focused, visible Response panel opens a search bar above the scrolling body; repeating it focuses and selects the query. It searches the active response's JSON keys and values, including collapsed descendants, or its raw text, using literal, case-insensitive partial matching. Response headers and binary/empty/loading/error placeholders are excluded. All visible occurrences are highlighted, and Enter / Shift+Enter or the arrow buttons navigate matches with wraparound and scroll the active match into view. Escape or the close button closes search and restores body focus. Switching response tabs closes and resets search; nothing is persisted.

- **Expansion is temporary.** `utils/responseSearch.ts` indexes the full structural row list independently of visibility, then reveals only the active match's ancestors on top of the saved expansion. It never writes those temporary ids back to the per-tab map, so closing search restores the user's expansion choices.
- **The row budget still applies.** If revealing a match would exceed 10,000 visible rows, the body switches to raw-text search with a notice until search closes. Match counts then refer to the displayed raw text, not the tree fields.
- **Search is shared with the PR Diff.** `SearchBar` owns the controls and input focus, `utils/textSearch.ts` owns literal matching and syntax-preserving token splitting, and `.search-bar__*` / `.search-match*` styles live in `pipboy.css`. `SearchHighlights` renders response text without changing link behavior or copied content; Diff keeps its syntax-aware rendering.

**Also shown:** a collapsible response-headers section, collapsed by default (`X-Log-Token` is the correlation id used for log lookups across this estate), and a copy button using the existing `window.dad.clipboardWrite`.

### PULL! tab
The pull request tab (GIT1), labelled `PULL!` and identified as `tab-pull-request`. Session-unbound like Rest Room, hosting two singleton panels plus Notes:

| Panel | Type | Default placement |
|---|---|---|
| Your Pull Requests | `pull-requests` | `x0 y0 w6 h24` |
| PR Viewer | `pr-viewer` | `x6 y0 w18 h24` |

**Transport.** Everything goes through the `gh` binary (`src/main/github.ts`), so DAD never holds a GitHub token and never issues an HTTP request to github.com itself — the renderer↔main rule from `apidocs.ts` holds unchanged. `gh` joins tmux and the Copilot CLI in the startup dependency check.

**REST vs GraphQL is part constraint, part choice.** Resolve/unresolve threads, viewed state, force-push boundary SHAs and pending reviews exist **only** in GraphQL. Conversely the unified patch text exists **only** in REST: `PullRequestChangedFile` has no patch field, while `GET /pulls/{n}/files` returns `patch`. So GraphQL handles everything structural and every mutation, REST supplies patch text alone.

**Pagination is explicit, never implicit.** `gh api --paginate` emits one JSON document *per page*, which `JSON.parse` rejects. Array endpoints use `--paginate --slurp`; object endpoints whose payload *nests* the paginated array (`/commits/{sha}`, `/compare/{a}...{b}`, both paginating `files` while repeating the commit metadata) are walked page by page and merged, terminating on a short page rather than on a caller-supplied total. GraphQL connections cap at 100 and are walked with cursors behind a 20-page cap; hitting it surfaces as a visible "history truncated" footer rather than a silently short list.

**Errors** are typed (`GitHubUnavailableError`, `GitHubAuthError`, `GitHubRateLimitError`, `GitHubServerError`, `GitHubError`) and mapped to wording at the IPC edge, exactly as `ipc/rest.ts` does for auth. **A 403 is not assumed to be rate limiting** — it is also SSO enforcement, an archived repo and a protected branch — so it maps to rate-limit only when the body says so *and* a reactive `gh api rate_limit` call (itself exempt) confirms `remaining === 0`. GraphQL reports partial failure with **exit code 0**, so a non-empty `errors[]` throws regardless of exit status. **HTTP 502/503/504** maps to `GitHubServerError` and is retried twice (after 1 s, then 3 s) for reads — every REST call and every GraphQL `query`. **Mutations are never retried**: a gateway timeout does not mean the mutation was not applied, so a retry could merge, comment or approve twice.

### Your Pull Requests panel
Three lists: `CREATED`, `REVIEWING` and `OTHER`. The first two are searched across the orgs in `settings.json` (`github.orgs`, default `["Nykredit"]`). The orgs setting is **restart-required**: `loadSettings` caches for the process lifetime, so there is deliberately no setter. `OTHER` (GIT4) is hand-picked and never searched.

- **Three searches.** `review-requested:@me` matches only *outstanding* requests: submitting a review fulfils the request and the pull request drops out. Reviewing is therefore the union of that search and `reviewed-by:@me`. GIT4 removed the old `involves:@me` search that fed `LISTENING`; nothing populates `OTHER` automatically.
- All orgs are OR-ed into one query (`org:A org:B`), so the request count does not grow with the org count.
- Between `CREATED` and `REVIEWING` a pull request appears **once**, with Created taking precedence. `OTHER` ignores that precedence: it shows everything the user added, even when the same PR is also listed above.
- **`more` is measured against what the search returned**, not against the list after precedence. Subtracting the post-precedence length counts every PR that moved to another list as "missing".
- Searched lists hold open PRs only, drafts badged, sorted updated-descending, capped at 50 **after** merge and precedence.
- Each row carries the **branch pair** (`<head> → <base>`) on its own line between the repository reference and the badges. It is rendered by the shared `BranchPair` component so it cannot drift from the viewer's, and it shrinks and ellipsises rather than squeezing its neighbours (branch names are long and the panel is six columns wide). `syncListRow` mirrors it from the viewer's summary, so retargeting a base updates the row without a list refresh.
- Reviewer chips pair a glyph with the login. Text glyphs are used where `Roboto Mono` has one; `COMMENTED` uses a lucide icon because the speech-balloon emoji is outside the font and rendered as a tofu box.
- Refreshed by the auto-refresh loop below, and on demand. One in-flight guard stops focus storms stacking requests.
- **Section headers are a flex row, not a button**: a toggle button plus an optional action slot (every section's `hide drafts` checkbox, and `OTHER`'s `+ TRACK PR`). A button cannot contain a button, and the action must work whether the section is open or collapsed. Collapse state is held by the pane, memory-only, so adding a PR can expand `OTHER`. The header is the shared `CollapsibleSection` component (`collapsible-section__*`), also used by the TODO list; each action takes `collapsible-section__action`.
- **`hide drafts`** is per section and persists to `dad-git-hide-drafts` as `{ created, reviewing, other }` booleans, read through `parseHideDrafts` (anything but `true` is off). It filters locally — never refetches — and hides exactly the rows badged `DRAFT` (`isOpenDraft`: open *and* draft), so a closed draft in `OTHER` stays visible, as do `OTHER` entries with no fetched row. Header counts and the toolbar summary count visible rows only, and a `N drafts hidden` line (`pull-request-list__hidden`) closes the section, replacing `nothing here` when every row is a draft. The checkbox uses the shared `.checkbox-toggle` from `pipboy.css`, as do the Track PR dialog's filters.
- **Right-click a loaded row → `Copy link to GitHub`, `Notify agent…`, or `Link to session…`** (`PrContextMenu`, shared with the viewer title and the session tags, which add items through `extraItems`). GIT8's session actions carry the clicked PR's snapshot, not the viewer's current selection. Each `Row` owns its menu state and renders the menu as a sibling of the row button, which cannot contain it. The minimal `OTHER` rows (not loaded yet, or unavailable) still have no menu.
- **Selecting a row goes through `useOpenPullRequest`**, the same guard the session tags use: `selectIntent` decides, and `PrSwitchConfirm` asks before leaving a review in progress.

### OTHER section and the Track Pull Request dialog (GIT4)
**Persistence.** `OTHER` stores identities only: `PrOtherEntry { id, owner, repo, number }` in `localStorage` key `dad-git-other-prs`. Row data is never stored, because it would go stale. The key is loaded through `parseOtherEntries`, which validates every field, de-duplicates by node id and degrades a corrupt payload to an empty list. Its only size guard is a 1 MB runaway ceiling; the list itself is uncapped.

**Refresh.** `github:listPullRequests(otherIds)` badges the entries in the same pass as the searches, via `nodes(ids:)` chunked at 50.
- A deleted or inaccessible PR comes back from `nodes(ids:)` as a `null` node **plus** a `NOT_FOUND` (or `FORBIDDEN`) error, and `gh` exits 1. That fetch therefore passes `ghGraphql`'s `tolerate` option, which returns `data` when every envelope error has a tolerated type. Rate limiting is never tolerated. Without the option, one vanished PR would fail the whole refresh, `CREATED` and `REVIEWING` included.
- **`otherEntries` is authoritative.** Every entry renders a line. Entries with a fetched row show the full badged row. The rest show a minimal `#123 owner/repo` row, which still opens the PR by its stored ref. It reads `(unavailable)` and stops being clickable only once a **successful** refresh has failed to return it. Before the first successful load (startup, or offline), absence proves nothing; this is the API Picker's `servicesLoaded` rule.
- **`reconcileOther`** composes the section from a response. It snapshots the ids that were sent: a fetched entry gets its row; a requested but missing entry is unavailable; an entry added mid-flight keeps its provisional row. Adding and removing are not `run()` mutations, so this is what stops an earlier refresh from undoing them. Bumping the list generation instead would discard a foreground response and leave `listsLoading` stuck.

**Rows.**
- A `CLOSED`/`MERGED` row shows that state as a neutral chip and suppresses `DRAFT`, `Conflicts!` and `Checking…`. GitHub reports `UNKNOWN` mergeability for a merged PR, which would otherwise read as "Checking…" forever.
- Each row has a red `✕` (`.btn--micro .btn--danger`, the panel close button's style) in the bottom-right corner. It is a sibling of the row button inside a `position: relative` wrapper, and the row reserves right padding for it. It uses `onMouseDown` `preventDefault` because it unmounts on click (the API Picker star trap).
- Removing never asks for confirmation, except when the PR is open in the viewer with a pending review; then the usual "Leave the review in progress?" dialog runs first. Removing the open PR calls `select(null)`, leaving the viewer's empty state.

**The dialog (`TrackPrDialog`).**
- **Owner.** Every workspace is assumed to be `TRACK_PR_OWNER/<repo>`, i.e. `Nykredit/<repo>`. That is a constant in `githubPrLists.ts`, deliberately not `github.orgs[0]`. A repository that does not resolve is an answer, not an error: `repository: null` with a `NOT_FOUND` error becomes `{ kind: 'not-found' }` and the dialog shows `Not a Nykredit GitHub repository`.
- **Fetching.** `github:listRepoPullRequests(repo, 'open' | 'closed')`:
  - **open** walks every open PR with the `collect` cursor loop (`CREATED_AT DESC`, 20-page cap, `truncated` footer). Drafts are filtered locally, so `show drafts` never refetches.
  - **closed** fetches one page: `CLOSED` + `MERGED`, the 50 most recently **updated** (GitHub cannot order by closed date), sorted locally by `closedAt`. It is only fetched when `show closed` is first enabled for a repository.
- **Ordering.** `orderCandidates` lists drafts, then open, then closed, each newest first. Both checkboxes start unchecked on every open.
- **Repository picker.** `WorkspacePicker` defaults to the topmost workspace. The last pick persists to `dad-git-track-pr-workspace` as a workspace key and falls back to the topmost if that key no longer exists (`pickWorkspace`).
- **Rows** are one line: `BranchPair` (capped at 40%), `#n title` (ellipsises), `DRAFT`/`CLOSED`/`MERGED`/`ADDED` chips, then `<author> DD-MM-YYYY HH:mm` (`absoluteTime`). The data comes from the dialog's lightweight query, which carries no badges.
- **Picking a PR** closes the dialog, then `addOther(candidate)` (an upsert: refreshes a renamed repository's identity, clears an unavailable mark, never duplicates), then expands `OTHER`, then routes through the pane's `handleSelect`. The pending-review confirmation therefore gates only the viewer switch; the PR is added regardless. The new row starts provisional (`candidateToListItem`: `mergeable: UNKNOWN`, no checks, no reviewers) and is completed by `syncListRow` when the viewer loads it. `syncListRow` covers `OTHER` and mirrors `state` too.
- **Layering.** The dialog lives inside the PR list panel's DOM, so its `.dialog-overlay` is raised into the **top layer** with `useTopLayer(ref, { anchorToParent: false })`. Every panel is its own stacking context, so a sibling panel would otherwise paint over it. `.dialog-overlay[popover]` in `pipboy.css` undoes the UA popover defaults. The repository `Dropdown` opens later and so stacks above it.
- **Focus.** The dialog carries `data-focus-trap`. The Workspace Tab handler returns early for focus inside such an element (beside its `.dropdown` skip, and for `Ctrl+Tab` too). GIT8 extracted its Tab wrap and opener restoration into `useDialogFocus`, also used by the session picker and `ConfirmDialog`; hidden openers do not reclaim focus. Focus moves to the repository trigger on open and back to `+ TRACK PR` on close. ESC, `CANCEL` and the backdrop all close it. The two pickers share `.picker-dialog__*` styles in `pipboy.css`.
- **Link mode (GIT7).** With its `link` prop the same dialog links a PR to a session instead: it marks `LINKED` rather than `ADDED`, keeps its repository choice local, starts with drafts shown and lists the session's branches first. See *Session pull requests (GIT7)*.

### PR Viewer panel
Header, subtab strip (`OVERVIEW` / `COMMITS` / `DIFF`) and the actions that apply across all three.

**Status row.** Refresh, title edit (when `viewerCanUpdate` — see GIT5), title (right-click → `Copy link to GitHub` via `PrContextMenu`), a consolidated `[OPEN|DRAFT ↑x ↓y]` chip, the `UPDATE BRANCH` split button, the branch pair (`<head> → <base>`, the same `BranchPair` the list rows use), `REVIEWERS ▾`, then state markers. **`mergeable` only answers "does it conflict?"** — GitHub reports `MERGEABLE` for a draft, for one missing required reviews and for one with failing required checks — so it drives the `Conflicts!` / `No conflicts` chip alone, while **merge readiness comes from `mergeStateStatus`** and gates the MERGE button. Its enum has no `DRAFT` member: a draft reports `BLOCKED`, alongside missing reviews and failing checks, so the button's tooltip unpacks which. Mergeable states are exactly `CLEAN`, `HAS_HOOKS`, `UNSTABLE`.

**REBASE AND MERGE additionally requires `canBeRebased`.** A branch can merge cleanly (`CLEAN`, `MERGEABLE`) yet conflict when its commits are replayed one by one onto the base, and `allowedMergeMethods.rebase` only says the repository permits the strategy. The summary therefore carries the per-PR `canBeRebased`; when it is false the rebase option is disabled with a `(conflicts)` hint, the tooltip explains why when rebase is the default action, and `MergeDialog` refuses to confirm it. Merge commit and squash are unaffected.

**UPDATE BRANCH is gated on `compare.behindBy`, not on `mergeStateStatus` (GIT2).** `BEHIND` only ever appears when branch protection *requires* an up-to-date branch, so a branch 12 commits behind an unprotected base reports `CLEAN`; gating on it would hide the button precisely where the user chooses to update voluntarily. `compare` is also what renders the `↓y` beside it, so button and count cannot disagree, and a null `compare` (still loading, or the compare request failed) hides the button rather than offering an update that may not be needed. It is hidden outright on a merged or closed PR — `behindBy` can still be non-zero there — and shown **disabled with the reason in `title`** when the branch conflicts or `viewerCanUpdate` is false. Its own success removes it: the post-mutation reload drops `behindBy` to 0.

**Updating is not merging.** It runs `updatePullRequestBranch`, whose `PullRequestBranchUpdateMethod` accepts only `MERGE` and `REBASE` — hence `PrBranchUpdateMethod` rather than reusing `PrMergeMethod`, which includes `SQUASH`. REST's `PUT /pulls/{n}/update-branch` supports merge alone and so cannot serve the rebase option at all. The rebase option is deliberately **not** gated on `allowedMergeMethods.rebase`: that setting governs how a PR may be *merged*, which is a different permission. `expectedHeadOid` is sent as the summary's `headRefOid`, making the update a compare-and-swap — a push landing since the last load is refused into `actionError` rather than silently updating a head the user never saw. Both strategies confirm through `ConfirmDialog` first, the rebase one warning that it rewrites history and force-pushes. The chosen strategy persists to `dad-git-update-branch-action`, defaulting to `MERGE` as GitHub's own button does.

**The Checks chip carries the full rollup on hover**, required checks first and marked. The rollup is a union of `CheckRun` (Actions: `name` + separate `status`/`conclusion`) and `StatusContext` (Snyk/SonarQube: `context` + single `state`), normalised by `toCheck`. A run that has not completed is `PENDING` (its `conclusion` is null until then), `SKIPPED` stays distinct from `SUCCESS`, and `NEUTRAL` counts as success. `isRequired` takes a pull request argument because requiredness is branch-protection-dependent.

**Reviews are a deliberate two-step.** A diff comment is *never* published alone: `addPullRequestReviewThread` always writes into a review, creating a PENDING one implicitly when none exists, and DAD arms the session against its id so later comments join the same review. `SUBMIT REVIEW` is always available and submits COMMENT / APPROVE / REQUEST CHANGES in one dialog, creating the review if there is none. COMMENT and REQUEST CHANGES disable without a body or a pending comment — GitHub rejects the first with an **empty** error message and the second with "You need to leave a comment indicating the requested changes". A **thread reply**, unlike a new thread, is published outright and comes back already `SUBMITTED`, so submission is gated on the review actually being `PENDING`; submitting an already-published one fails with "Could not comment pull request review".

**Overview comments are issue comments** and GitHub cannot defer them — there is no pending state and no mutation to hold one back, matching github.com where the Conversation box posts instantly during a review. So the Overview offers quote reply (the `Reply` icon) on conversation comments and on review bodies rather than pretending to batch.

**Timeline.** `PullRequestTimelineItemsItemType` has 82 members; 27 are rendered. The `itemTypes` filter argument takes **enum** names (`REVIEW_REQUESTED_EVENT`) while the response carries **object type** names (`ReviewRequestedEvent`) — matching a response against the enum spelling silently discards every node, which shipped once as an empty Overview. Both spellings live in one map in `githubTimeline.ts` so they cannot drift. A review that requests changes commonly has an **empty body** and says everything in its inline comments, so reviews carry their comments into the Overview with a click-through to the file.

**Each thread renders once in the Overview.** `placeOverviewThreads()` (`utils/overviewThreads.ts`) anchors a thread at the review comment that opened it (falling back to its earliest review comment in the timeline). A review comment that is a reply in another review's thread is hidden, since a reply posted inside a different review (e.g. a "changes requested" review) would otherwise print a second time outside its thread. A `COMMENTED` review with no body and only such replies is hidden entirely, as on github.com.
**Dismissed reviews are a row kind, not a sentence.** Most whitelisted events collapse to one line of prose through `eventText`, but a dismissal needs a clickable commit, so it follows `force-push` in carrying structured fields (`reviewer`, `commit`, `message`) and letting the renderer compose the wording. GitHub distinguishes two cases and so does DAD:

- **Stale** — a push invalidated the review under a branch-protection rule: *"dismissed Y68D_NYK's stale review via `497cd23`"*, the hash opening that commit's diff.
- **Manual** — a person dismissed it deliberately: *"dismissed Y68D_NYK's review: resolved conflicts"*, with nothing to open.

**`pullRequestCommit` is what separates them, not the presence of a message.** `DismissPullRequestReviewInput.message` is `String!`, so a manual dismissal always carries one and an automatic one never does — verified across a sample of real dismissals, where the two are perfectly anti-correlated — but gating on the message would put the wording at the mercy of a nullable field GitHub could start defaulting. The commit is only ever set when a push caused the dismissal.

**The dismissal commit is not always in `detail.commits`.** It usually is, but a branch rebased *after* the dismissal leaves the event pointing at a pre-rebase commit that the repository still serves while the pull request no longer lists it. `diffRefOptions` therefore adds an entry for any dismissal commit missing from the list — as force-push ranges already get — because otherwise clicking the hash would show that commit's diff while the dropdown still read "Full diff".

**A hash that follows its text needs `.pr-overview__text--label`.** The base `.pr-overview__text` is `flex: 1`, so it fills the row and pushes anything after it to the far edge — right for a commit row, where the hash comes *first* and the message should fill, but wrong for dismissal and force-push rows, where the hash follows the text and belongs against it. The modifier is `flex: 0 1 auto`: shrinks, so long text still ellipsises, but never grows. The timestamp then holds the right edge with `margin-left: auto`, **scoped to `.pr-overview__row`** — in `.pr-overview__comment-meta` that auto margin belongs to the action icons (`.pr-overview__actions`), and an earlier one on the timestamp would absorb the free space before the icons ever received it.

**Diff.** File tree with base names only (a name cut off by the panel width shows in full on hover — the name, not the path), single-directory chains compressed, comment counts per file, and viewed state — synced to GitHub in full-PR mode, tracked locally per commit otherwise (`viewerViewedState` is defined against the full PR diff only). An unviewed file's name is **bold**, and so is every folder holding at least one (`dirPathsContaining` in `utils/fileTree.ts`); file rows are indented past the folder chevron column so their names line up with folder names. Selecting a file — by click, auto-advance or `openFileInDiff` — expands its collapsed ancestor folders and scrolls its row into view. Comments are opened by a `[+]` that appears on line hover; **mousedown starts a drag**, so a click and a drag are one gesture and clicking the diff text never spawns a composer. Drags are clamped to one hunk. Inline threads and composers render beneath their line, in the right-hand column in split view. `toSplitRows` puts the **same `DiffLine` object** on both sides of a context row, so anything collected per side must be de-duplicated or every thread on an unchanged line appears twice.

**File search.** Ctrl+F within the focused diff panel opens and focuses a search bar at the top right of the sticky file header. It searches the displayed file's diff lines for literal, case-insensitive partial matches, highlighting every occurrence and scrolling the active match into view. Enter / Shift+Enter and the arrow buttons navigate matches with wraparound; Escape or the close button closes search and restores file focus. Repeating Ctrl+F selects the query. Unified and split views share match counts, counting unchanged context only once even though split view highlights both copies. `utils/diffSearch.ts` indexes diff lines using the shared matcher in `utils/textSearch.ts`, which also splits syntax tokens without losing their text or colouring. The controls are the shared `SearchBar` used by REST Response.

**Syntax highlighting.** Diff text is coloured after IntelliJ's dark scheme (`--c-syn-*` in `pipboy.css`, shared by both themes like `--c-code-fg`); an added or removed line is marked by its background wash alone, with the `+`/`-` marker keeping the hue. `utils/diffSyntax.ts` picks the grammar by file name from `@codemirror/language-data` (loaded lazily, cached per language — `useDiffSyntax` renders plain text until it arrives) and highlights with Lezer outside any editor. Tokens are keyed by `DiffLine`, and `DiffFileView` memoizes the token spans and search highlights, so a drag's re-renders reuse them.
- **Each hunk is parsed per side.** The pre-image (context + deletions) and post-image (context + additions) are each coherent source, where the interleaved unified view is not; context lines take the post-image tokens. Hunks are parsed apart so a construct left open at the end of one cannot swallow the next.
- **A hunk is a fragment.** Java only accepts a method declaration inside a class body, so a Java hunk is also parsed inside `class _{` and `class _{void _(){`, keeping whichever has the fewest syntax errors — errors at the very end are ignored, since a fragment routinely ends with blocks unclosed. Ties go to the bare fragment.
- **A hunk may open mid-comment.** When the first line starts with `*` and a `*/` closes before any `/*` (or every line starts with `*`), the hunk is parsed behind a virtual `/*`. Only for C-style languages: a leading `*` is a markdown bullet or a SQL `* FROM`.
- **Java needs more than its grammar's tags.** Annotations are untagged and method/constructor names share `Definition` with every variable. Annotations are tagged through `styleTags` on `MarkerAnnotation`/`Annotation`; names under them and under `MethodDeclaration`/`ConstructorDeclaration` are re-kinded by a `Parent/Child` tree walk (`nodeKinds`), **not** a contextual `styleTags` rule — merged into a grammar, such a rule is ordered behind the grammar's own rule for the node and never applies.
- **Syntactic only.** Constants are ALL_CAPS identifiers (a class named `UUID` shows as one); fields, static calls and usages need semantic analysis an IDE has and a diff does not.

**A missing patch is not always "too large".** GitHub omits `patch` for a pure rename or copy exactly as it does for binary and oversized files. `missingPatchReason` (`githubDiff.ts`) separates them on `status` plus zero additions/deletions, so a module-move PR shows `FILE RENAMED WITHOUT CHANGES` rather than a wall of "binary / too large". Renamed files show the old full path above the new one; copied files retain `COPIED FROM` beneath the current path.

**File header.** Every file in the viewer opens with a header showing its full path (folder `--c-mid`, file name `--c-bright`), preceded for renames by the old full path in strikethrough italics and `--c-mid` on its own line, and on the right two boxed 16px icons: `MessageSquareText` (comment on the file, where commenting is possible) and the viewed toggle, which is always shown — `Eye` "Mark as viewed", swapping to `EyeClosed` "Mark as unviewed". It is one `<button>` whose icon and title swap, so focus survives a toggle. Marking a file viewed **opens the next unviewed file** in tree order (`nextFileAfter`), wrapping round to the top and staying put when none remains; marking unviewed never moves. It goes through `setSelectedPath`, so drafts and line selections survive exactly as on a normal file switch. It is `position: sticky` at the top of `.pr-diff__viewer` (the scroll container), opaque and at `z-index: 2` so diff lines and the `+` affordance scroll beneath it; file-level threads and the file composer below it scroll normally. Its classes are `pr-diff__title-*`, deliberately **not** `pr-diff__file-name`/`pr-diff__file-path`: the file tree already owns those (`file-name` is a flex row), and reusing them broke the path across lines and restyled the tree.

**File-level comments.** In full-PR and single-commit mode every file has a header with the comment-on-file icon, so a file with no lines to anchor to (a pure rename, a binary) can still be discussed. File comments always anchor to the head, even from a commit. `PrCommentAnchor` is a union of a line anchor, `{ path, subjectType: 'FILE' }` and a commit anchor (below), all sharing `github:addReviewComment` and its pending-review flow. The FILE variant omits every line variable rather than sending null, so GitHub's `LINE` default still applies to ordinary comments. FILE threads have `line: null` by design, so `isInlineThread` admits them on `subjectType` — they render under the header and count in the file tree. Their draft key is `diff:<path>:FILE::`, keeping the three trailing segments `diffDraftPath` expects, and the composer reopens on mount when a draft exists.

**File-header action placement.** Actions stay at the top right, not vertically centered, so rename origins and wrapped paths cannot move the viewed toggle down.

**Commenting on a single commit.** Allowed only for commits listed in the PR. A force-push range's end commit may no longer belong to the PR, so ranges stay read-only. Everything below was verified against the live API:
- **No current mutation does it.** `addPullRequestReviewThread` has no commit input and always anchors to the head, even inside a review pinned to another commit. REST `POST /pulls/{n}/comments` takes `commit_id` but fails with "one pending review per pull request" whenever a review is open. `addPullRequestReview(commitOID, threads)` only works when creating the review, and would pin the eventual approval to a stale commit. So DAD uses the **deprecated `addPullRequestReviewComment(pullRequestReviewId, commitOID, path, position)`**. When no review is open, it first starts an empty one at the head (`addPullRequestReview` with no `commitOID`).
- **`position` counts within the PR diff as of that commit** (merge base → commit), not the commit's own diff. Hunk headers after the first and mid-hunk `\ No newline at end of file` markers both count. `positionForNewLine` (`githubDiff.ts`) computes it from a three-dot `baseRefOid...commit` compare, fetched through the existing range-diff channel and cached for the last commit (`commitCommentPosition`).
- **Right-hand single lines only.** A right-hand line keeps its number in both diffs because both are the file at that commit. A left-hand line is numbered from the commit's parent in the view but from the merge base in GitHub's diff, so deleted lines get no `[+]`. The mutation cannot express a range, so drags do not extend.
- **Placement is verified.** The comment's returned `originalLine` must equal the chosen line. Otherwise the comment, and any review started for it, is withdrawn with an error. The mutation returns no thread, so the new thread is found among the newest 20 (`PR_RECENT_THREADS_QUERY`).
- **Commit view shows threads written on that commit.** `threadsForCommit` keeps right-hand threads whose first comment's `originalCommit` is that commit and whose `originalLine` falls inside the commit's hunks. It places them by `originalLine`, so a thread outdated at the head still shows on its commit. It also keeps live file-level threads. The banner counts only the threads not shown.
- **A failed comment keeps its text.** `CommentComposer`'s `onSubmit` may resolve `false`, and the diff's comment handlers do so whenever `run()` reports a failure.

**A selection is not clamped to one side.** `startSide` and `side` are separate inputs to `addPullRequestReviewThread`, and GitHub expresses a selection covering both halves of a modified block as `LEFT` → `RIGHT`: the old number of the first deleted line to the new number of the last added one (verified against real review comments, e.g. rust-lang/rust#163494). Only the reverse — starting on an addition and ending on a deletion — is refused, because a range cannot travel backwards through the diff. A single-sided selection still resolves to one side, context lines taking that side's numbers.

**A split-view selection carries its column.** `DiffLineSelection.side` is `LEFT`/`RIGHT` in split view and null in unified. The range itself is a pair of *unified* line indexes, which say nothing about side, so without it dragging down the right-hand column would pick up the deletions sitting between the endpoints in that order — lines the user never swept over. The column gates the anchor, the drag extension and the row highlight alike. Restricting to a column keeps a contiguous run, because each column is exactly the context lines plus that side's changes, in order.

**`anchorForRange`, not `anchorForSelection`, is what the view calls.** Under a column clamp a two-index range can cover a single commentable line, and a range anchor would then have `startLine === line`, which GitHub rejects; the wrapper collapses to a plain line anchor instead. For the same reason the composer matches *either* of a split row's unified indexes rather than the higher one: a deleted line paired with an added one holds the lower, and keying off the higher alone left a left-column selection with nowhere to draw its composer.

**Drafts survive.** Composer text is kept in local state while typing — writing each keystroke to the store would re-run every selector — and handed over on unmount, which is what a subtab switch does. Diff drafts need their line *selection* persisted too, or the restored text has no composer to render into. Cancel, Escape and a successful submit discard — each blanks `bodyRef` itself, because the parent closes the composer before it re-renders with the empty body, and the unmount hand-over would otherwise save the stale text as a draft.

### Editing comments, the title and the description (GIT5)
A `PenLine` (`EditButton`) beside the delete icon edits, in place: conversation comments, diff comments (published and `PENDING`), a submitted review's body (only when it has one — an approval with no text has nothing to edit), the Overview's fallback rows (a review comment with no matched thread, an outdated thread not loaded), the description ("opened this pull request") and the title (header, directly after the refresh button).

**Who may edit what.** A *comment* requires **both** `viewerDidAuthor` and `viewerCanUpdate` — `canEditComment()` in `githubStore.ts`. Permission alone is not enough: a repository admin may update anyone's comment, and the edit button must only appear on the viewer's own. The **title and description** need only the pull request's `viewerCanUpdate`, author or not.

**One mutation, every copy.** Each kind has its own mutation — `updateIssueComment`, `updatePullRequestReviewComment`, `updatePullRequestReview` (review body) — selected by `PrEditKind` (`issue` | `review` | `review-body`; `issue`/`review` mean what they mean for delete, via the shared `PrCommentKind`). The result is applied by `patchComment(id)`, which mirrors `removeComment`: one diff comment is drawn in its thread on the Diff, in the same thread under its review in the Overview, under the review as a bare fallback, and as an outdated-thread row (matched on `commentId`, the row's first comment). Title and description use **separate** `updatePullRequest` mutations, each sending only its own field, so saving one can never clear the other through a variable GitHub reads as null; the result goes through `patchSummary`, then `syncListRow(detail.summary)` so the PR list shows a new title at once.

**Edit sessions live in the store, not in `drafts`.** `edits: Record<id, text>` holds the **live** text of every open edit, written on each keystroke and subscribed to per id by `EditableMarkdown`, which renders either the markdown or a *controlled* `CommentComposer` (`value`/`onChange`). `drafts` cannot do this job, for two reasons found in review:
- A subtab switch renders the destination **before** the source's unmount cleanup hands its text to `drafts`, so a diff comment being edited in the Overview would open closed in the Diff (and vice versa).
- `drafts` deletes empty values and the composer trims on hand-over, so an edit emptied to `''` — a description being cleared — would silently close.

Presence in `edits` *is* "editing", `''` included. `startEdit` is a no-op on an open session (a second click must not reset typed text). A successful save ends the session; a failed one keeps it, text intact, with the error in the usual banner. Sessions end with the comment (`removeComment`) and are wiped with `drafts` when another pull request is opened.

**Composer rules for edits.** `original` disables SAVE while the text is unchanged; `allowEmpty` lets only the description be saved empty (there is no delete for it, so emptying is how it is removed — an empty description renders as dimmed `No description provided.` when it can be edited, so there is something to click). Comments refuse an empty body: deleting is what delete is for.

**The title editor does not save on blur**, unlike the app's other inline renames (`NotesPane`, `SessionList`): a title is published to GitHub, and blur fires before a click on CANCEL, so saving on blur would publish the very edit being cancelled. Enter saves, Escape cancels; the open state is keyed by pull request id, so switching PR discards it without a reset effect.

**`· edited`** follows the time on any text GitHub reports a `lastEditedAt` for, whoever edited it and wherever. A pull request's `lastEditedAt` tracks **description** edits only — verified against live PRs with dozens of title renames and a null `lastEditedAt` — so a rename never marks the description edited; renames appear in the timeline as their own event.

**Known gap:** a *manual* refresh already in flight when an edit is saved can land afterwards with the pre-edit text, until the next refresh. Pre-existing and shared by reply, delete and resolve — only background reads check `mutationEpoch`. Tracked in `feature-overview.md` (Known Issue 3).

### Resolving conversation comments and reviews
GitHub has no "resolve" for a comment outside a thread: github.com's *Hide → Resolved* **minimizes** it. DAD does the same — `minimizeComment` with classifier `RESOLVED`, and `unminimizeComment` to undo (`github:setCommentResolved`, store action `setCommentResolved`). Both conversation comments (`IssueComment`) and review bodies (`PullRequestReview`) are `Minimizable`; review threads keep `resolveReviewThread`.

- **State.** `PrMinimizedState`: `isMinimized`, `minimizedReason`, `viewerCanMinimize`, `viewerCanUnminimize`, read through one `MINIMIZED_FIELDS` fragment by the timeline, the add-comment mutation and both minimize mutations. All four come back from a mutation and replace the row's copy, the thread-resolve rule. `toMinimizedState` lower-cases the reason (GitHub's output casing differs from the classifier input) and nulls it while not minimized.
- **Permission comes from the current state.** RESOLVE needs `viewerCanMinimize`; UNRESOLVE needs `viewerCanUnminimize`. Only one is consulted at a time, because GitHub reports `viewerCanUnminimize: true` on a review that is not hidden.
- **Rendering.** A hidden comment collapses to `▸ This comment was marked as <reason>.` with `Show comment` on the right, dimmed like a resolved thread, and toggles locally (`MinimizableBody`). Any reason renders (spam, off-topic…); the undo is titled *Unresolve* for `resolved` and *Unhide* otherwise. Resolving collapses, unresolving expands. An open edit stays visible while collapsed (`useResolvable`).
- **A resolved review collapses whole**: body, inline comments, their threads whatever their own state, and the "N more comments" line. Overview only — the Diff's threads are untouched. As with editing, a review is resolvable only when it has a body.
- **Quote reply is hidden on a hidden comment**, and returns when it is unresolved.
- **A just-posted comment** gets its row from `addedCommentRow()`, built from the server's response, `viewerCanDelete` and hidden state included. Both posting paths use it: the Overview composer and close-with-comment.

**Comment action icons.** Every comment action is a bare 16px lucide icon, in one order at the right of the meta row: `Reply`, resolve, `PenLine` (`EditButton`), `Trash2`. Resolve is `ResolveButton` — `MessageSquareCheck` to resolve, `MessageSquareOff` to undo — and is shared with review threads, whose bar carries it. On a conversation comment or a review body `Reply` quotes; in a thread it sits on the **last** comment only and opens the reply composer at the bottom. The header's title-edit pen passes `size={11}` to match the refresh button beside it. The icons share one bare-button rule in `PrViewerPane.css`.

### PR auto-refresh (GIT3)
While the `PULL!` tab is the active tab **and** the window has focus, `useTabPolling` refreshes the lists and the open pull request every `STALE_MS` (5 minutes), plus once on activation. Both conditions matter: tool tabs never unmount their panels, so a panel-owned timer would keep polling on every other tab, and polling behind another window spends rate limit on data nobody is reading. Clearing the timer on blur also means a machine that slept for hours performs exactly one catch-up tick rather than a backlog.

**It is driven from `App.tsx`, not from either PR panel** — panels can be closed, hidden or replaced within the tab, and the store should stay current regardless of which are open.

**All policy lives in the store; the hook only reports whether the tab is active.** There is no jsdom environment configured, so anything placed in a React hook is untestable — staleness, the `busy` guard, background-vs-foreground and the head-commit comparison are therefore all `githubStore` actions with unit tests.

- **`pollTick()` (interval) is deliberately not staleness-gated.** The gate would be the same `STALE_MS` as the interval, and `listsLoadedAt` is stamped when the response *lands* — a second or two after the tick that asked for it — so every tick would find the data a fraction too fresh and skip, silently halving the real rate to 10 minutes.
- **`maybePollTick()` (activation/focus) gates lists and detail separately**, each on its own `loadedAt`, so pressing REFRESH and switching tabs does not refetch what was just fetched.
- **`STALE_MS` is one constant doing both jobs** — poll interval and staleness gate. A shorter interval would spend most ticks doing nothing; a longer one would make the gate unreachable.
- **A background pass writes none of the `*Loading` or `*Error` flags**, and swallows failures: the panel keeps the last good data and the next tick retries. Surfacing a transient blip every 5 minutes would pop an error banner over whatever the user is reading. The manual REFRESH buttons keep their visible, reporting behaviour.
- **The first load of anything is still foreground** (`listsLoadedAt === null`, `detail === null`), so `LOADING…` still appears. Silence is only correct once there is data on screen worth keeping.
- **A background detail reload refetches the diff only when it can have changed** — full-PR mode *and* a moved `headRefOid`. A commit- or range-scoped diff is immutable, so without this the poll would re-download every file's patch to produce identical bytes.

Three ordering hazards the guards exist for, each covered by a test:

- **`busy` alone cannot protect optimistic patches.** A background read that started *before* a mutation set `busy` carries a pre-mutation snapshot; committing it would undo the patch and make a just-posted review comment vanish until the next tick. `run()` therefore bumps a module-level **`mutationEpoch`**, and background reads discard any response whose epoch moved while they were in flight.
- **A background pass must never supersede an in-flight foreground request.** It would bump the generation counter, the foreground response would be discarded by its own guard, and `detailLoading` would never clear — disabling the header's refresh button permanently. `pollTick`/`maybePollTick` skip the detail while `detailLoading`, and the background diff refetch skips while `diffLoading`.
- **A discarded draft can resurrect itself.** When a refresh drops the open file, `selectedPath` moves, which unmounts the composer — and its unmount cleanup writes its local text straight back into `drafts`, contradicting the notice that just said it could not be kept. `setDraft` therefore rejects any `diff:` draft whose path is absent from the current diff, raising the notice instead. This also catches text that was *only* ever in local state, which would otherwise be lost silently.

When the selected file leaves the diff, `nextSelectedPath` falls back to the top of the file tree (folders first — the same fallback as a first visit or a diff-ref switch, never GitHub's flat `files[0]`), the file's drafts and line selection are dropped, and **`diffNotice`** explains why. It renders as a third dismissible `panel-error` banner beside `error` and `actionError` — a separate field rather than reusing `actionError`, which `run()` owns and would overwrite. The notice fires on manual refresh too, not just background: silently dropping a draft is equally bad either way. It cannot misfire on a diff-ref *switch*, because `setDiffRef` nulls `selectedPath` before loading.

**IPC channels:** `github:listPullRequests`, `github:listRepoPullRequests`, `github:getPullRequest`, `github:getDiff`, `github:submitReview`, `github:discardReview`, `github:addReviewComment`, `github:replyThread`, `github:addComment`, `github:deleteComment`, `github:editComment`, `github:updatePullRequest`, `github:setThreadResolved`, `github:setCommentResolved`, `github:setFileViewed`, `github:merge`, `github:setAutoMerge`, `github:setDraft`, `github:close`, `github:setReviewers`, `github:getOwners` — registered in `ipc/github.ts`, bound in `preload.ts`, typed in `IpcApi`.

**Reviewer edits are replace-set.** `requestReviewsByLogin` takes `userLogins` and **`teamSlugs`** (not `teamLogins`), and a team must be the **`org/team-slug`** form — the bare slug is rejected — so reviewers carry a `requestKey` alongside their display name. Only reviewers with an *outstanding request* belong in the submitted set: including past reviewers would re-request everyone and invalidate their approvals. Bots are excluded; the mutation rejects the whole call when given one.

**The reviewer candidates are the repository's owners** (`githubOwners.ts`), because neither obvious source is usable: `suggestedReviewers` infers two names from blame, and `collaborators` is 900 people on the org repos here *and* requires push permission, so it fails on exactly the repositories a reviewer knows least. The owners come from the **`responsible_team` custom repository property** — the same source the auto-generated `CODEOWNERS` is built from — resolved to `organization.team.members`, which is a dozen people. `membership: ALL`, so a department-level team resolves through its child teams instead of coming back empty. The free-text field doubles as the filter over that list rather than a second search box.

**An empty owner list is an answer, not a failure.** `NOT_ORG_OWNED_REPO` (a personal repository holds no custom properties at all), `NOT_FOUND` and `FORBIDDEN` mean "this repository names no owners I can list"; anything else still surfaces. Telling them apart needs GraphQL's `errors[].type`, which is why **`GitHubError` carries `type`** and why `ghGraphql` reads the envelope *before* the exit status — `gh api graphql` exits non-zero on a top-level error while still printing the typed envelope to stdout, so rejecting on the exit status alone left only the first line of stderr, prose GitHub is free to reword. The result is cached per repository for the process lifetime; membership changes far more slowly than a session lives, and the menu re-opens constantly.

**Not built (deferred):** merge queue (removed — no repo here uses it), applying a suggested change (**GitHub exposes no API**; the "Commit suggestion" button is web-UI-only), and `gh pr checkout` into a DAD session.

### Splash screen
On startup, a full-viewport splash screen displays a DAD joke:
- **First launch** always shows `"Hi Hungry, I'm DAD"` (determined by `firstLaunchComplete` in `settings.json`).
- **Subsequent launches** show a random message from 9 options.
- **Timing:** 1s text fade-in → 3s hold → 1s fade-out (~5s total).
- **Skippable:** any key or mouse press snaps the splash away instantly (no fade-out animation).
- **Theme-aware:** an inline `<script>` in `index.html` reads the saved theme from `localStorage` and sets `data-theme` before first paint, preventing FOUC.
- The splash renders after the native dependency check dialog (if shown).
- `firstLaunchComplete` is set to `true` in `settings.json` only after the splash completes or is skipped. Because of this, anything that needs to know "is this the first launch?" must read the flag in the **main process during `initialize()`** — by the time the renderer is interactive the flag is already consumed. Workspace discovery does exactly this.

**Files:** `SplashScreen.tsx` + `SplashScreen.css`, IPC channels `settings:isFirstLaunch` / `settings:markFirstLaunchComplete`.

### Multi-session management
- Run OpenCode and Copilot CLI sessions simultaneously. The shared `SessionAgentPicker`, headed **AGENT HARNESS**, selects the harness for every creation path, including workspace selection, Ctrl+N/Tab/Enter and the PR session picker (GIT8). Its choice lives in `sessionStore.newSessionAgent`, defaults to OpenCode each app launch and is remembered in memory only. Shared create/unarchive/revive actions also live in `sessionStore`; handoffs can use non-activating lifecycle calls to avoid stealing selection after cancellation.
- Harness identity is immutable per session and shown on active and archived rows. Existing sessions remain Copilot: the migration adds `agent TEXT NOT NULL DEFAULT 'copilot'`, while new inserts explicitly default to OpenCode. OpenCode's actual conversation ID is stored separately in `agent_session_id`; it is never inferred from the most recent conversation in a directory.
- New OpenCode sessions appear immediately while their runtime boots in the background. Panel attachment waits for the shared bootstrap; failures are logged and mark the row dead for retry.
- Until its tmux client is attached, a terminal panel covers the xterm with a spinner naming what it is waiting for. The main process reports OpenCode bootstrap progress on `session:startupPhase` (`server` → `migrate-history` (first start after the OpenCode 2 upgrade only) → `create-conversation` / `load-conversation` → `tui`, then `null` when ready or failed), held per session in `sessionStore.startupPhases`; with no phase known the overlay reads `ATTACHING TERMINAL`. It fades in only after 250 ms, so an attach that completes almost at once (Copilot, an already-running runtime) never flashes it.
- Switch between sessions from the Sessions panel (click, or focus the panel and use **Tab**).
- **Reorder sessions** by dragging them up/down in the list. A floating ghost follows the cursor; a bright line indicates the drop position. Order persists to the DB (`sort_order` column). The gesture is the shared `useDragReorder` hook (`hooks/useDragReorder.ts`, also used by the TODO list) with the pure `moveBefore` (`utils/reorder.ts`); its `isGesture()` keeps the click and focus that end a drag from also selecting the row under the pointer. The ghost, drop line and faded row are `.drag-ghost` / `.reorder-*` in `pipboy.css`.
- Rename any session by right-clicking it → **Session** → **Rename**.
- Archive a session to move it to a collapsible archived section. The agent stays loaded (**WARM**) for 30 minutes, then unloads (**COLD**) to free its memory — about 350 MB for Copilot, and about 500 MB for an OpenCode 2 session (server ≈ 300 MB plus TUI ≈ 200 MB, measured on a long conversation); restoring a cold session resumes the full conversation, just a few seconds slower.
- Restore an archived session to bring it back to the active list and reattach to the running tmux session.
- Permanently destroy a session from the archived list with confirmation (kills the tmux session).
- Revive a dead session without losing its scrollback.
- Pull requests a session produced are shown as tags beside it, suggested from the branches it worked on (see *Session pull requests (GIT7)*). GIT8 adds reverse links in PR Viewer and unsent-reference handoff from PULL! to an agent session (see *PR-to-agent handoff and session backlinks*).

### Customizable dashboard
The main workspace is a **24×24 virtual grid** of draggable, resizable panels. Multiple instances of the same panel type can exist simultaneously (e.g. two terminal panels showing different sessions). The grid system is custom-built with React + pointer events (no third-party windowing library), adapted from the pattern in `src/renderer/dashboard/`.

**Panel types:**
| Type | Content | Multi-instance | Mode |
|---|---|---|---|
| `sessions` | Session sidebar (`SessionList`) | No (singleton) | `singleton` |
| `terminal` | CLI Terminal (`TerminalPane`) | Yes | `default` or `linked` |
| `shell` | Shell terminal (tmux-backed) | Yes | `default` or `linked` |
| `jira` | Jira issue pane (`JiraPane`) | Yes | `default` or `linked` |
| `notes` | Markdown editor (`NotesPane`) | Yes | `default`, `linked`, or global |

**Panel modes:**
- **Singleton**: Only one instance exists (Sessions panel). Visibility can be toggled from the Panel menu.
- **Default**: The first panel of each type. Follows the active session — when a new session is activated, the Default panel switches to show that session's content (unless a linked panel of the same type already exists for that session).
- **Linked**: Pinned to a specific session. Created by double-clicking a session or via the context menu. Always shows the same session.
- **Global**: Not bound to any session. Created via the Panel menu → Notes submenu. Only panel types in `GLOBAL_CAPABLE_TYPES` (currently: `notes`) support this mode. Global panels have `isGlobal: true` on their `PanelInstance` and display a globe icon in the header instead of a session name.

**Panel instance data model** (`PanelInstance`):
- `id` — type-prefixed nanoid (e.g. `terminal-a8f3k2`), or the bare type name for a singleton (`"sessions"`, `"api-picker"`). Identifies a **view** and is unique across all tabs.
- `contentId` — identifies the **domain object the view displays** (e.g. a `notes_panels` row id). Optional; only set for panels opened from a saved-object list. Separating it from `id` is what lets the same global note be open in two tabs at once.
- `type` — `'sessions' | 'terminal' | 'jira' | 'shell' | 'notes' | 'api-picker' | 'rest-crafter' | 'rest-response'`
- `placement` — `{ x, y, w, h, visible, z }`
- `mode` — `'singleton' | 'default' | 'linked'`
- `linkedSessionId` — set only when mode is `linked`
- `currentSessionId` — what the panel is currently displaying
- `isGlobal` — `true` for global panels (no session binding); only applicable to `GLOBAL_CAPABLE_TYPES`
- `name` — user-facing name for global notes panels; defaults to `"Untitled"`, persisted in both localStorage and SQLite

> **`id` vs `contentId`.** Never assume a layout instance id is a database id. `notes_panels.id` is a `contentId`, not an `id` — every notes IPC call (`notesClosePanel`, `notesRenamePanel`, `notesDestroyPanel`, `notesRestorePanel`, and the `{ kind: 'global', id }` scope) takes the `contentId`. Layouts written before this field existed are migrated in `validateState`, which backfills `contentId = id` for global notes panels only, and **never overwrites a `contentId` that is already present** — doing so would silently desync two views of the same note.

**Layout state validation** (`validateState(value, tabId)`) is tab-aware and **repairing** rather than all-or-nothing. It drops instances whose type the target tab does not allow, re-inserts (via `findSpawnPlacement`) any singleton the tab's default layout requires but the persisted state lacks, preserves/backfills `contentId`, and **coerces any `isGlobal` panel's mode back to `linked`**. It returns `null` only for a payload that is not the instances schema at all. It must never discard a whole tab's layout because one panel is missing.

**Default panel promotion:** When the Default panel of a type is closed, the first remaining **non-global** instance of that type (in reading order) is promoted to Default. It loses its session link but keeps its current content. If only global panels of that type remain, nothing is promoted and the next spawned panel becomes the Default — the same `!inst.isGlobal` test `spawnPanel` uses when it decides a new panel's mode.

**A global panel is never `mode: 'default'`.** The two are contradictory: Default follows the active session, while a global panel is session-unbound and its content deliberately ignores `currentSessionId` (`NotesPanelInstance` keys its scope off `isGlobal`). Promotion used to omit the global check, which badged a global notes panel with the ◆/house Default marker while it correctly went on ignoring session switches — a purely cosmetic lie, but one that persisted to `localStorage`. Both ends are now guarded: promotion cannot create the state, and `validateState` repairs layouts that already hold it.

**Spawning panels:**
- **Double-click** a session in the list → spawns Terminal + Shell + Jira + Notes panels (in that order) for that session. Focus stays on the Sessions panel.
- **Right-click → context menu** on a session → spawn an individual panel type (Terminal/Shell/Jira/Notes). Focus moves to the spawned panel.
- **Panel menu → Notes ▸** submenu → **New** spawns a global (session-unbound) notes panel. Closed global panels can be restored from the same submenu.
- If a linked panel already exists for that session+type, focus moves to the existing panel instead.
- Spawn placement: (1) fills the first empty space ≥ 2×3; (2) splits an existing same-type panel (each half must be ≥ 2×3, checked per-axis — a 2×6 panel can split vertically into two 2×3 panels); (3) overlays at centre 3×3.

**Closing panels:**
- **✕ on a panel** destroys the instance (Sessions panel is hidden instead). Does NOT destroy session resources.
- **Close-expand:** When a panel is closed, if a same-type visible panel can grow into the freed space without overlapping, it expands automatically. Prefers growth in the shortest dimension; tie → horizontal; still tie → reading order.
- **Archiving a session** destroys all linked panels for that session.
- **Restoring a session** activates it in Default panels (no new panels spawned).

**Maximize / Restore:**
- **Double-click** a panel's header or sub-header (`terminal-pane__header`) to maximize/expand. Does not fire when layout is locked.
- If adjacent empty space exists, the panel expands to fill it (never overlapping). Expansion prioritizes the shortest dimension; tie → horizontal.
- If no adjacent empty space exists, the panel goes to full 24×24 (overlay at top z-level). The previous placement is stored in `preMaximizePlacement`.
- Double-clicking a 24×24 maximized panel restores it to its original placement (if no overlap) or finds a fresh spawn placement.
- The maximize/restore transition uses the same 150ms ease-out snap animation as drag/resize.
- Interactive elements in the sub-header (buttons, inputs, rename labels) do NOT trigger maximize on double-click.

- **The drag/resize/snap/maximize engine is `usePanelDrag` (`dashboard/usePanelDrag.ts`)**, parameterised by the grid container and the store callbacks, so `Workspace` and the TODO layer share it. The maximize decision (restore → grow into empty space → overlay the full grid) is the pure `computeMaximize` in `layout.ts`, used both for the animation target and by `layoutStore.maximizePanel`. Its shadow is `.panel-drag-shadow` in `pipboy.css`.
- **Drag** a panel by its header to move it. The panel follows the pointer smoothly at pixel level; a dashed shadow outline snaps to the nearest grid position beneath it, previewing the drop target. On release, the panel slides into the grid position with a brief ease-out animation. A 4 px dead zone prevents accidental drags when clicking the header to focus. Pointer events are captured via `setPointerCapture` on the header/handle element (no `window`-level listeners).
- **Resize** from any of 8 edge/corner handles (minimum 2×3 cells). Same smooth-drag + shadow + snap-animation behaviour as move. The panel body stays at its original grid size during the resize drag and reflows only on release.
- **Z-order:** clicking or dragging a panel brings it to the front; panels may overlap.
- **Panel menu** (header, left of Settings): toggle Sessions panel visibility, **Notes** submenu (new/restore global panels), and **Lock layout** toggle.
- **Persistence:** the full layout (panel instances + lock state) is saved to `localStorage` per tab (`dad-dashboard-<tabId>`) and restored on launch. Old 12×12 layouts are automatically discarded and replaced with the 24×24 default.
- Default panels display a small **◆** badge in the header to distinguish them from linked panels.

#### Dashboard keyboard navigation
Two-layer, **focus-gated** model:
- **Ctrl+Tab / Ctrl+Shift+Tab** — cycle focus between visible panel instances in grid reading order (top-left → bottom-right, higher-z wins ties).
- **Tab / Shift+Tab** — cycle focusable elements **within** the focused panel only (wraps at the ends, enforced by the Workspace capture handler scoping to `[data-panel-id]`). In the terminal panel, Tab goes to the PTY (shell autocomplete). When focus is **outside** any panel (e.g. tab bar), plain Tab is suppressed — there is no global Tab navigation.
- **Sessions panel:** Tab moves between session items, selecting each on focus (Default panels switch to that session).
- **Ctrl+N** opens the New Session dropdown.

### Session persistence (tmux)
Each coding-agent session runs inside a **tmux session** that is independent of the Electron process. This means:
- **App close** — active agents keep running in tmux. On next launch, Agent Smith reattaches with a fresh xterm fitted to the panel; tmux repaints the terminal. DAD does not manually replay scrollback.
- **Electron crash** — same as app close; tmux sessions are unaffected.
- **OS restart** — tmux sessions are lost, but Agent Smith creates fresh ones on next launch, resuming Copilot with the DAD UUID or OpenCode with its persisted conversation ID.

**tmux is a hard requirement.** If tmux is not installed, session creation fails with a descriptive error. There is no fallback to direct node-pty.

**tmux session naming:**
- Terminal: `smith-<first 12 chars of UUID>` — deterministic, short, avoids tmux name limits.
- Shell: `smith-shell-<first 12 chars of UUID>` — separate tmux session per app session for the shell panel.

**OpenCode runtime (`src/main/opencode.ts`, `src/main/tmux.ts`).** DAD supports **OpenCode 2 only** (feature 28). One DAD-owned tmux session contains `dad-opencode-server` (`opencode serve`) and the selected `dad-opencode-agent` window (`opencode --server <url> --session <exact-id> .`). Both use the login-interactive shell and direnv. If `opencode` is absent from the resulting PATH, the launcher appends `~/.opencode/bin` (the OpenCode 2 installer's location) and then `~/.local/bin`, without overriding a configured executable.

**One server per DAD session, deliberately.** OpenCode 2 is designed around one shared background server per user, but a server's agent shell commands inherit the environment the server was started in. Starting each server in its project's login shell with direnv is what gives every conversation its own project's Java and Maven (`use sdk java 8 maven 3` in one repository, Java 21 in another), running concurrently. A shared server runs every project's commands with its own environment. Several per-session servers sharing OpenCode's one database were verified under concurrent load: simultaneous first-time history migration, 54 concurrent commands across 9 conversations, no conversation taken over by another server, and no work re-run after a server crash. The proven fallback, should a shared server ever be wanted, is OpenCode's `shell` setting pointing at a wrapper that runs `eval "$(direnv export zsh 2>/dev/null)"` before `exec zsh "$@"` — about 0.75 s per command in an sdkman project.

The CLI-owned server binds only to `127.0.0.1` on a dynamically allocated port and requires a random per-instance password, set as both `OPENCODE_PASSWORD` (OpenCode 2's name) and `OPENCODE_SERVER_PASSWORD`, so an OpenCode 1 binary started by mistake still runs authenticated until the version check stops it. Endpoint metadata lives in the tmux session environment so a restarted DAD can recover it; credentials never go to the renderer or DAD settings. The API answers inside a `{ data }` envelope; `location` is a deep-object query (`location[directory]=…`).

**Startup.** `waitForOpenCodeServer` reads the version the running server reports (`/api/info`). An OpenCode 1 server serves its web page there, so the version falls back to its `/global/health`; any major version other than 2 fails at once with the install command rather than timing out. `waitForOpenCodeMigration` then waits for OpenCode's one-off conversion of OpenCode 1 history (`/api/experimental/migration/v1`, reported as the `migrate-history` phase) — a conversation the conversion has not reached yet returns 404 and would otherwise mark a healthy session dead. A missing or unrecognised migration status counts as done, so the experimental endpoint can never block startup. Conversation IDs keep their `ses_` values through the conversion. The actual conversation ID is persisted before the TUI starts, and missing history fails explicitly rather than creating a replacement. Provider authentication remains OpenCode's responsibility.

**The TUI's session tabs are off.** OpenCode 2 keeps a session tab strip shared live by every client of a server, which would let a panel drift to another conversation. The `dad-opencode-agent` window is started with `OPENCODE_CLI_CONFIG_CONTENT={"tabs":{"mode":"off"}}`, which turns it off for DAD's clients only, without touching the user's `cli.json`.

**Status reads.** `/api/session/active` lists only running conversations. A conversation waiting for permission is *still* listed there, and since OpenCode 2.3 a parent goes idle while its background subagent works and only the child is listed, so pending permissions and forms (`/api/permission/request`, `/api/form`) are checked first and both lists go through the `parentID` walk. Pending requests exist only in the memory of the server that owns the conversation — each DAD session always asks its own.

**Background jobs count as running.** An agent that moves a build or other shell command into the background ends its turn, so its conversation leaves `/api/session/active` until the job finishes and resumes it. `/api/experimental/job` (`sessionID`, `descendants=true`, `status=running`) is therefore read alongside it, and a running job of the conversation or one of its subagents reports `running`. The list is backed by OpenCode's shared database, so it also holds other servers' jobs; the status and `parentID` walk are rechecked client-side in case the experimental filters change. A 404 (a server without the endpoint) means no jobs rather than an unreadable status. This also stops the reaper demoting an archived session whose build is still running, which would kill the build.

**OpenCode 1 runtimes left behind by the upgrade.** Every runtime DAD starts carries `DAD_OPENCODE_RUNTIME=2` in its tmux environment. Detection uses this marker, never the API: an OpenCode 1 server answers `/api/session/active` with a valid-looking empty list, so reading it would report a busy agent as idle and let the reaper demote it. `getOpenCodeConnection` refuses an unmarked runtime outright. `createTmuxSession` rejects one ("still running OpenCode 1. Revive it …") **before** the bootstrap's kill-on-failure path, so startup restore and panel attachment mark the session DEAD without interrupting it. Only explicit user actions — Revive and Unarchive, which pass `replaceLegacy` — kill it and start the same conversation on OpenCode 2. An archived unmarked runtime is killed by `reconcileWarmth` instead of being reported warm, matching the unconditional quit eviction.

**Running `opencode` outside DAD.** In a plain terminal, `opencode`, `opencode api` and `opencode debug …` start OpenCode 2's shared background server (`opencode serve --service`), which DAD never uses. `opencode service stop` stops **every** OpenCode server on the machine, DAD's per-session servers included: their sessions go DEAD and need Revive, with their conversations intact.

Both named windows must be alive. If either dies, DAD cleans the surviving runtime before marking the session dead. Demotion/destruction explicitly terminates the owned process groups, including children surviving an exited pane leader, with bounded escalation before removing tmux. Copilot lock sweeping and terminal-colour negotiation remain Copilot-only.

**tmux session configuration:**
- `mouse on` (required for Ink-based CLI mouse tracking)
- `status off` (Agent Smith provides its own chrome)
- `history-limit 50000` (generous scrollback)
- `allow-passthrough on` (for OSC 52 clipboard)
- `set-clipboard on`

**Terminal colour negotiation (`src/main/termColors.ts`).** Copilot CLI ≥ 1.0.85 asks the terminal what it looks like before choosing a theme: it writes an `OSC 10` (foreground) and `OSC 11` (background) query at startup and waits ~300 ms. With both answers it renders its full 24-bit theme; with neither it falls back to a palette built from the 16 named ANSI colours — and because that fallback leaves `textPrimary` undefined, body text inherits the terminal's default foreground, painting the whole pane in the Pip-Boy accent colour and reverting the input line to the older `›` chrome.

DAD creates every tmux session **detached** and defers PTY attachment to the renderer, so at the moment copilot asks there is normally no client for tmux to forward the query to. A detached pane answers **0 of 18** queries. Only a session whose panel happened to attach inside that 300 ms window resolved correctly, which is why the first session and freshly spawned ones looked right while switched-to ones did not.

`createTmuxSession` therefore attaches a throwaway tmux client that answers on DAD's behalf, then detaches. Points that must hold:
- **Only `OSC 10`/`OSC 11` can be answered.** tmux never forwards the 16 per-index `OSC 4` palette queries copilot also sends. That is sufficient — copilot treats the palette as optional and succeeds on background + foreground alone (`queryTerminalColors: detected bg=… fg=… ansi=0/16`).
- **The responder answers every query for its whole 30 s window**, rather than detaching once it has supplied one background/foreground pair. The interactive login shell wrapping copilot probes the terminal itself, a second or two before copilot starts, so the first pair is usually the shell's; detaching then leaves copilot's own query unanswered. The two are indistinguishable from here, since copilot's only distinguishing mark is the `OSC 4` queries tmux drops.
- Matching requires the trailing `?` of a *query*. Copilot also emits `OSC 11` to **set** a colour, and answering that would be replying to DAD's own echo.
- Lingering is safe because tmux's `window-size` is `latest`: a real panel attaching later becomes the latest client and sizes the window.
- It is **fire-and-forget and never awaited** — session creation must not wait on copilot booting — and every failure is swallowed, because a session that starts in the fallback theme is still a working session.

**The palette is published from `preload.ts`, before `renderer:ready`.** That event triggers `restoreSessions()`, which creates tmux sessions whose copilot asks immediately; publishing from React would race it and resolve every restored session against the default theme instead of the user's. Both are `ipcRenderer.send`, so ordering is guaranteed. `SettingsMenu` re-publishes on theme change, which applies to **subsequently created** sessions only — copilot queries once at startup, so existing sessions keep the theme they resolved and only reappear correctly after a relaunch.

**Stale copilot in-use locks (`src/main/copilotLocks.ts`).** Copilot CLI claims a session by writing `inuse.<pid>.lock` into `<COPILOT_HOME|~/.copilot>/session-state/<session-id>/`, and releases it on a clean shutdown. On startup it sweeps those files, keeps the ones whose pid is still running, and if any survive it blocks on a **"Session in use — this session was last active … and appears to be in use by another CLI or application"** prompt.

DAD never shuts copilot down cleanly — tmux outlives the app by design, and a host reboot kills it outright — so locks are routinely left behind. After a reboot the pid space restarts from the low numbers, so a leftover pid is likely to be held by an unrelated live process (often another copilot DAD launched moments earlier in the same restore batch), and copilot mistakes it for a live client. This is why the prompt appears **only on the first launch after an OS restart**, and why the "last active" age it reports is arbitrary — that age is the session's own modified time, not the lock's.

`createTmuxSession` therefore calls `sweepStaleCopilotLocks(sessionId)` before launching copilot. A lock is removed only when it is **provably** stale:
- its pid is gone, or
- the process now holding that pid started **after** the lock was written — a lock is always written by an already-running process, so that ordering only occurs on pid reuse.

Staleness is derived from `/proc/<pid>`, so the sweep is a no-op off Linux. It is scoped to the one session being launched; locks belonging to other sessions (including copilot CLI instances the user runs outside DAD) are never touched.

**Session lifecycle:**
1. `createSession()` persists the selected harness and starts its detached tmux runtime. OpenCode creation returns immediately; its bootstrap continues in the shared in-flight promise. PTY attachment is deferred to the renderer and awaits the complete bootstrap.
2. When a terminal panel instance activates, it calls `ptyAttach(sessionId, panelInstanceId)` which spawns an attach PTY (`tmux attach-session`) via node-pty. Each panel instance gets its own PTY client (enabling dual-attach when Default + linked panels show the same session). An attach whose effect was cleaned up while it was pending must **not** call `ptyDetach` when it resolves: the cleanup already detached, the main process drops superseded attachments itself, and by then the panel may hold a newer attachment that a late detach would kill.
3. PTY output flows through the tmux attach client to xterm.js, routed by `panelInstanceId` and tagged with the attachment's session id. A terminal panel drops output tagged with any session other than the one it displays: the previous session's client keeps emitting until the renderer's detach reaches the main process, and that in-flight output would otherwise paint into the new session's fresh xterm and stay there until the new session attaches — seconds, for a booting OpenCode runtime.
4. On archive, all PTY attachments for the session are killed; tmux sessions (terminal + shell) survive. The session is **warm**.
5. While warm, a background reaper (driven by the state poller tick) demotes archived sessions to **cold** — killing only `smith-<id>` — once they exceed `ARCHIVE_WARM_MINUTES` (30) or fall outside `ARCHIVE_WARM_MAX` (3). Both constants live in `src/main/archivePolicy.ts`. A session whose state is `running` or `awaiting` is never demoted by the reaper.
6. On app quit, `before-quit` runs cleanup: `evictArchivedSessions()` kills the agent runtime of every **archived** session unconditionally (a busy archived session is interrupted rather than leaked past app exit), then `persistAll()` kills all attach PTYs. Active sessions' tmux and all shell tmux sessions (`smith-shell-<id>`) keep running.
7. On next launch, `restoreSessions()` ensures tmux sessions exist for active (non-archived, non-dead) sessions only; PTY attachment is deferred to panel mount.
8. Shell sessions also run in tmux (`smith-shell-*`), with the same lifecycle as terminal sessions — they are never evicted or demoted.

**Warm/cold rules:**
- `archived_at` is a DB column (ISO timestamp, `NULL` for rows archived by older versions — treated as expired). `Session.warm` is **runtime-only** and is never persisted.
- Warmth is **reconciled against live tmux** (`listSmithSessions()`) at startup and on every reap — never inferred from bookkeeping, since a copilot process can exit on its own or survive a crash. The reconciled set is pushed to the renderer via `sessions:warmthChanged`; the renderer treats a no-op update as a no-op so it can be re-sent every tick.
- All session lifecycle operations (unarchive, revive, destroy, reap, quit-eviction) are serialised per session id through `SessionManager.withSessionLock()`, and re-check eligibility **inside** the lock. Without this the reaper can kill a tmux session that a concurrent restore has just recreated. Any new lifecycle operation must use it.
- `ensureTmuxSession()` de-duplicates **concurrent** creations for the same session through its own `tmuxCreating` map, not `withSessionLock()` — it is called from inside that lock (unarchive, revive) and would deadlock. Startup races it against itself: `restoreSessions()` walks the live rows while renderer-driven `ptyAttach()` calls arrive, both pass the has-session check, and the loser gets tmux's `duplicate session` error — which the error path would record as `dead = 1` on a perfectly healthy session.
- `handleUnarchiveSession()` in the renderer must **await the unarchive IPC before** flipping `archived` in the store — a cold session has no tmux yet, so un-archiving first lets the panel attach to a session that does not exist.
- The demotion decision is a pure function, `selectDemotionCandidates()` in `src/main/archivePolicy.ts`, unit tested in `archivePolicy.test.ts`. Keep it free of DB/tmux/Electron dependencies.

Copilot receives the session UUID as `--session-id`; OpenCode receives its separately persisted conversation ID. A DAD session remains bound to its original conversation: switching conversations or using `/new` inside OpenCode is outside this integration's scope. Sessions are stored in a local SQLite database.

### Session archiving
- The **✕ button** on active sessions archives immediately without confirmation. Confirmation is reserved for destruction of archived sessions.
- Archived sessions appear in a collapsible **ARCHIVED SESSIONS** section at the bottom of the sidebar.
- Archived sessions show **WARM** (agent loaded, restores instantly) or **COLD** (agent unloaded, restore takes seconds) instead of a `SessionState`. They are never shown as DEAD — `dead` is meaningless for an archived session.
- Archived sessions are excluded from active polling. The reaper refreshes warm Copilot sessions still marked `running`/`awaiting`, and every warm OpenCode session via its API. OpenCode status is rechecked inside the lifecycle lock immediately before demotion; unavailable or malformed status protects the runtime rather than being treated as idle.
- Each archived session has a **Restore** (↺) button and a **Destroy** (✕) button.
- Destroy permanently kills the tmux session and deletes the DB row (with confirmation).
- An archived session keeps its agent runtime alive while it is **warm**. It is demoted to **cold** (agent tmux killed, shell tmux kept) after 30 minutes, when it falls outside the 3-session warm cap, or when the app quits. Cold restoration launches the same harness with its exact conversation ID and lets the CLI repaint its history.
- Archived sessions are excluded from **Tab** / **Shift+Tab** cycling.
- **Archiving never moves the selection unless it has to.** Archiving an inactive session leaves the active session untouched. Archiving the *active* session hands over to the session directly **below** it, falling back to the one above when it was last in the list — resolved by the pure `pickNextActiveSessionId()` helper in `sessionStore.ts` (unit tested in `sessionStore.test.ts`), against the list order captured *before* the `archived` flag flips.
- Session rows select on `onFocus`, which is the **bubbling** `focusin` event, so the handler is gated on `e.target === e.currentTarget`. Without that gate, clicking the ✕ button (Chromium focuses it even at `tabIndex={-1}`) selects the session immediately before archiving it. Any new focusable control added inside a session row relies on this gate.
- The collapse state of the archived section is persisted to `localStorage`.

### Session state detection
State detection uses a single non-overlapping `setInterval` (every 3 seconds). `readSessionState()` dispatches Copilot to tmux `capture-pane` pattern detection and OpenCode to its authenticated API. Sessions are polled independently, so an unavailable OpenCode API does not prevent other sessions or archive reaping from progressing.

OpenCode maps an entry in `/api/session/active` or a running background job in `/api/experimental/job` to `running`, and pending `/api/permission/request` or `/api/form` requests to `awaiting`, with input requests taking precedence. Descendant requests/work are attributed through `parentID`; unrelated conversations in the same project are ignored. A valid active list omitting the bound ID and its descendants, with none of them owning a running background job, means idle; failed or invalid responses preserve the previous state. OpenCode suspend/resume is intentionally unsupported; the resume button and Alt+R interception remain Copilot-only.

`SessionState` has four values (`idle` | `running` | `awaiting` | `suspended`). **Dead is not a `SessionState`** — it is a boolean flag (`Session.dead`) set in the DB and displayed by `StateIndicator` in the renderer.

| State / flag | Meaning |
|---|---|
| **Idle** | Copilot's `/ commands` footer, or OpenCode's valid idle status |
| **Running** | Copilot's `esc interrupt` footer, or the OpenCode conversation (or one of its subagents) listed as active or owning a running background job |
| **Awaiting** | CLI is waiting for user input — a modal dialog or elicitation form is open |
| **Suspended** | Copilot was suspended with Ctrl+Z (`Copilot has been suspended` detected). Resumed via SIGCONT (▶ RESUME button or Alt+R in terminal panel) |
| **Dead** *(flag)* | tmux session of an **active** session has exited; session row has `dead = 1`. Never applies to archived sessions |
| **Warm** *(display)* | Archived, agent runtime still alive |
| **Cold** *(display)* | Archived, agent runtime unloaded — restore resumes its exact conversation |

States are shown as coloured indicator pills in the session sidebar.

**Detection patterns** (defined in `src/main/statePoller.ts`, `detectStateFromPane()`):

Copilot state detection uses recognized markers in the **hint bar it draws in the bottom rows of the pane**. Matching is restricted to the last `CHROME_LINES` (5) rows — copilot quotes these same strings verbatim in its output and thinking text, so scanning further up produces false positives. `suspended` is the exception: it draws no hint bar, so it is matched against a wider 12-line tail. An unrecognized footer preserves the previous state; it is not proof of idle.

| Pattern in chrome region | Transition |
|---|---|
| `Copilot has been suspended` *(12-line tail)* | → `suspended` |
| `enter accept` / `ctrl+d decline` *(elicitation form)* | → `awaiting` |
| `enter to select` / `enter to submit` / `enter to confirm` / `enter to continue` | → `awaiting` |
| `enter select` *(inference approval)* / `enter Allow` *(tool permission)* | → `awaiting` |
| `esc interrupt` *(e.g. `◎ Working · 11.5 KiB esc interrupt`)* | → `running` |
| `/ commands` *(e.g. `← open sidebar · / commands · ? help · tab next tab`)* | → `idle` |

Order matters: `awaiting` is checked first because a modal hides the working/prompt footer, but the reverse is not guaranteed — a visible dialog must always win.

The detector relies on `/ commands` for idle: `? help` is dropped in autopilot mode and `tab next tab` in single-tab sessions. Copilot 1.0.127 can also replace `/ commands` with file/issue hints when the draft is non-empty, leaving the state unknown. GIT8 therefore never enables automatic Copilot insertion based on this detector. There is deliberately **no `❯` fallback** for pre-1.0.82 CLI builds: the current UI draws `❯` in front of the selected option of a modal, so matching it reported awaiting sessions as idle.

**Key design decisions:**
- Only **active** sessions are polled. `getPollableSessions()` filters `dead = 0 AND archived = 0`, so archived sessions cost no `capture-pane` subprocess and are never marked dead.
- `handleDied()` and `handleStateChange()` additionally guard with `AND archived = 0` and return early when no row changed. This covers a poll cycle already in flight when a session is archived — its stale result must not be applied.
- ~3 second latency on state changes (acceptable since indicators are informational).
- No chunk-tail bridging needed — `capture-pane` returns complete lines.
- The polling loop is managed by `StatePoller`, not `PtySession`. `poll()` holds a re-entrancy guard so a slow cycle cannot overlap the next tick.
- The tick also drives the archived-session reaper via `onReap`, which **must run even when there are no pollable sessions** — otherwise a user whose sessions are all archived would never have them demoted. The poller passes its tmux snapshot to the reaper to avoid a second subprocess.
- **An optional `onTick` hook runs on every tick, alongside the polling and in its own `try/catch`.** It is how GIT7 records branches. It must never wait behind `onReap`, whose `reconcileWarmth` can block on a session lock, and a failing reap must never skip it.
- **`onStateChange(id, state, previous)` carries the state the session had at the start of the tick**, so a consumer can react to transitions (GIT7 looks up PRs on `running`/`awaiting` → `idle`) without reading the DB first.
- **A tick reads tmux once, never once per session.** Spawning a child process blocks the Electron main thread for several milliseconds (fork plus waiting for exec), and that thread also handles window input. Three tmux calls per OpenCode session (`has-session`, `list-panes`, `show-environment`) froze it for 150–700 ms every 3 s with a handful of sessions, which made resizing the window unreliable (see *Window resizing (WSLg)*). `snapshotTmux()` lists every `smith-*` session with its panes in one `list-panes -a` call, and `isAgentTmuxAlive`, `getOpenCodeConnection`, `isLegacyOpenCodeRuntime` and `readSessionState` answer from it when it is passed in. Copilot's `capture-pane` is the only per-session subprocess left.
- **A runtime's environment is read once per tmux session `identity`** (`<server pid>:<session id>`). The variables DAD creates a runtime with never change while that tmux session lives, and a session recreated under the same name gets a new identity, so the cache cannot serve another runtime's port or password. Lifecycle paths (create, revive, kill) call these functions without a snapshot and always ask tmux.
- `reconcileWarmth` decides from the snapshot, which predates the session lock. A kill is irreversible, so a runtime the snapshot shows as not warm is checked again against a fresh snapshot first.

### Session pull requests (GIT7)
The Sessions panel shows the pull requests a session produced as tags to the right of its name, agent and project. DAD suggests them from the branches the session has worked on, and the user confirms them; a PR can also be linked by hand.

**Why branches.** Normally one session works on one branch. A PR is suggested when its source branch was checked out in the session's working directory, which catches PRs created by the agent, in the Shell panel or on github.com, and depends on no agent-internal format.
- **Rejected: scanning terminal output.** DAD only receives a session's output while a panel shows it, and both agent TUIs are full-screen, so a link scrolls out of reach. Shell output is used only as a "check now" trigger.
- **Deferred: reading agent conversation logs** (Copilot's `session-state/<id>/events.jsonl` records `gh pr create` and its output). Precise, but the formats are undocumented and the files are large.
- **Known gaps, all accepted:**
  - Two sessions sharing a directory both get the suggestion. That is wanted when one session reviews the other's PR.
  - An agent's throwaway worktree outside the working directory is not seen.
  - A branch checked out *and left again* within a few seconds, or while DAD was closed, is missed.

**Recording branches** (`gitHead.ts`, `SessionPrTracker.recordBranches`):
- **Reading:** on every poll tick, and once at `renderer:ready` before `restoreSessions()`, each **unarchived** session's working directory has its `.git/HEAD` read with `fs.promises`. Dead sessions are included. A `.git` file (worktree or submodule) is followed through its `gitdir:` pointer. It never runs `git`, because spawns on the tick block the main thread.
- **Filtering:** a detached HEAD, `main` and `develop` are ignored (`IGNORED_BRANCHES`).
- **Writing:** a branch is written only when it differs from the last one read for that session.
- **Retention:** each session keeps its 10 most recently seen branches (`session_branches`, `MAX_RECORDED_BRANCHES`).

**Lookups** (`SessionPrTracker.requestLookup`):
- **Triggers:**
  - A session's turn ends: `running` or `awaiting` → `idle`, as seen by the poller. Only that session is looked up.
  - A PR link not seen in that session in the last 5 minutes appears in its Shell panel's output. A 200-character tail buffer catches links split across chunks, and the lookup is debounced 2 s. The 5-minute memory exists because tmux repaints the whole screen on every attach, resize and switch, re-printing old links.
  - The Agent Smith tab polls through `useTabPolling('agent-smith', STALE_MS, …)`: every 5 minutes while the tab is active and the window focused, and on activation only when the last full lookup is older than `STALE_MS`. This is GIT3's rule.
- **One single-flight job:** requests made while a lookup runs are merged and served by exactly one follow-up run. A run first waits for a branch recording in flight.
- **One GraphQL document** (`buildSessionPrQueries`), chunked at 50 ids and 50 `(repo, branch)` pairs:
  - `nodes(ids:)` refreshes **every** stored PR, across all sessions and including archived ones, on every run.
  - Aliased `repository(owner: $owner, name: $rN) { bN_M: pullRequests(headRefName: $bN_M, states: [OPEN, MERGED], first: 5) }` discovers PRs for the sessions in scope. Ids, repo names and branch names travel only as variables.
  - A run with nothing to ask makes no `gh` call.
- **Repository:** a session's repository is `Nykredit/<workspace repo>`, resolved through its `project` workspace key (GIT4's rule). A session without a workspace gets no suggestions but can still be linked by hand. A repository GitHub cannot resolve comes back as a tolerated `NOT_FOUND`, not as an error.
- **Reconciling** (`reconcileSessionPrs`, pure):
  - A PR becomes a suggestion when it is `OPEN` (drafts included), or `MERGED` after **its** session was created, and the session has no row for it of any status.
  - A suggestion closed without merging is withdrawn. Linked PRs are never removed automatically.
  - Only snapshots that actually changed are returned. better-sqlite3's `changes` counts matched rows, not modified ones, so it cannot answer "did anything change".
- **Writing and pushing:** `apply` runs in one transaction, against the session ids read **in the same synchronous turn**, so a session destroyed mid-lookup gets no rows. The renderer is pushed `sessionPrs:changed` only when something changed.
- **Back-off:** `GitHubUnavailableError`, `GitHubAuthError` or `GitHubServerError` pause background lookups for 5 minutes; `GitHubRateLimitError` pauses them until its `resetAt`. User actions are never paused.

**Storage** (`SessionPrManager`, on the notes DB handle like `TodoManager`):
- `session_prs` holds identity, status (`suggested` | `linked` | `dismissed`), the branch that produced a suggestion, and a **snapshot** (title, state, draft, url).
- The snapshot is deliberately persisted, unlike `OTHER`'s identity-only rule. Tags have no loading state, and must render correctly at startup, offline and on archived sessions. Every lookup overwrites it.
- `dismissed` never leaves the main process.
- **Unlink is a dismissal, not a delete.** A deleted row would be suggested again by the next lookup while the branch is still recorded. Linking by hand clears a dismissal.
- Both tables are cleared on destroy, after the session row is gone (`ipc/sessions.ts` → `SessionPrTracker.destroySession`).

**Tags** (`SessionPrTags`):
- **Layout:** a session row is a flex row: `.session-item__body` (name line, then agent and project), then the tags, vertically centred, then the hover actions, pushed right with `margin-left: auto`. The tags shrink first (`flex-shrink: 100`): chips wrap until the widest one no longer fits, and only then does the name ellipsise. Archived rows use the same layout.
- **Chip:** an outlined `state-chip--neutral` `state-chip--link` button, 24 px tall.
  - **Icon:** a lucide icon gives the state: `GitPullRequest` (open), `GitPullRequestDraft`, `GitMerge`, `GitPullRequestClosed`.
  - **Text:** `--c-bright` for open and draft, `--c-mid` for merged and closed. A suggestion has a dashed border, `--c-mid` text and a trailing `?`.
  - **Label:** a row with **one** tag shows only the icon; with several, each adds `#<n>`. The count is of the tags shown, suggestions included.
  - **Tooltip:** always `owner/repo #n title`, plus, for a suggestion, the branch that produced it.
- **Suggestions** carry `✓` (link) and `✕` (dismiss), in a slot that always takes its space and only toggles `visibility`. Toggling `display` would rewrap the line under the pointer and flicker. Both buttons `preventDefault` on `mousedown` because they unmount on click.
- **Archived sessions** show linked tags only. Their suggestions return when the session is restored.
- **Chip interactions inside the session row:**
  - The chip is a `<button>` with `tabIndex={-1}`: a press never starts a session drag, and Tab still cycles sessions.
  - `click`, `dblclick` and `contextmenu` stop propagation, so the row never selects the session, spawns panels or opens its own menu.
  - The tag's right-click menu is the shared `PrContextMenu` (`Copy link to GitHub`, plus `Paste into agent prompt` and `Unlink` on confirmed links through its `extraItems`). `SessionList` renders it **outside** the `<li>`, because React events bubble through the component tree even from the top layer. Suggestions must be confirmed before gaining the paste action.

**Opening a PR from a tag:**
- **Switching tab:** `showPanel('pr-viewer', 'tab-pull-request')` makes the viewer visible and brings it to front, then `setActiveTab('tab-pull-request')`. `togglePanelVisible` would hide an already-visible viewer.
- **The pending-review guard:** `selectIntent` decides between `none`, `reload`, `confirm` and `select`. `useOpenPullRequest` acts on it, and `PrSwitchConfirm` holds the `Leave the review in progress?` dialog. The PR list's own row selection uses the same three.
- **Click guard:** `suppressClicksFor(500)` (`utils/clickGuard.ts`) swallows pointer and click events for half a second after the switch. Otherwise the second click of a habitual double-click would land on the PULL! tab, whose PR list sits under the Sessions panel's default position, and open whichever PR row is there.

**Linking by hand:** the session menu's `Link pull request…` reuses `TrackPrDialog` with its `link` prop.
- The title is `LINK PULL REQUEST`.
- The session's workspace is preselected. A session without one falls back to the remembered choice, and changing the repository here is never written back to `dad-git-track-pr-workspace`.
- `show drafts` starts checked.
- Already-linked PRs carry `LINKED`, and re-picking one does nothing.
- PRs from the session's recorded branches are listed first (`preferBranches`).
- The panel root is focused before the dialog opens, so closing it restores focus inside the panel. The context-menu item it would otherwise return to has unmounted, which would leave focus on `<body>` and disable Tab navigation.

**IPC channels:** `sessionPrs:list`, `sessionPrs:lookup`, `sessionPrs:link`, `sessionPrs:confirm`, `sessionPrs:dismiss` (also used to unlink), `sessionPrs:branches`, and the push `sessionPrs:changed`. They are registered in `ipc/sessionPrs.ts`, which validates every argument (`parseLinkCandidate`), bound in `preload.ts` and typed in `IpcApi`.

### PR-to-agent handoff and session backlinks (GIT8)
Extends GIT7's existing many-to-many relationship in both directions. No new table, persisted handoff queue, panel type or tool tab.

**Entry points:**
- A loaded PR row or the viewer title offers `Link to session…` and `Notify agent…`. Link-only stays in PULL! and never inserts text; notify links, switches to AGENT SMITH, selects the destination and reveals/focuses its agent terminal. Neither changes the selected PR, adds it to OTHER, nor discards review/comment drafts.
- PR Viewer shows a compact SESSIONS row for confirmed links, using `sessionPrStore.byPr` (session ids only) and a granular current-session selector per `PrSessionLink`. Suggestions are excluded; rename/state/archive/destroy changes do not need a GitHub refresh. Clicking a backlink navigates only, without pasting.
- A confirmed session PR chip's `Paste into agent prompt` fixes the destination and directly requests an explicit paste, without another session picker.

**Picker (`PrSessionDialog`).** App owns its lifetime, independently of the source menu. Sessions appear once: linked first, then other sessions in matching workspaces, then all others, retaining user order inside groups. Search is case-insensitive, all-terms-required across name, harness, workspace key, repository and directory. Archived/dead sessions are visible and can be linked without starting them.
- New sessions use normal `Session N` names and the shared harness choice. Exactly one workspace matching `TRACK_PR_OWNER` plus repository name is preselected (case-insensitive); no match, a different owner, or duplicate matches require an explicit choice. Never silently fall back to the topmost workspace or a default directory.
- Link-only creation uses `activate: false`, so it does not change the hidden active session. Creation success followed by link failure retains the created id for `Retry link` rather than creating another session or destroying it.
- `sessionPrs:link` now accepts minimal `SessionPrLinkInput`; existing Track PR candidates remain compatible. PR list rows carry `createdAt` through the existing badge query and viewer sync so linking requires no extra GitHub fetch or fabricated timestamp. `SessionPrTracker.link` rechecks session existence immediately before its existing upsert. `formatRef` is shared from the pure `githubPrLists.ts` module.

**Insertion policy.** Text is exactly `owner/repo#123` plus a trailing space, delivered as one bracketed paste. It never includes Enter, an instruction, a prompt-clearing/editing shortcut, or a clipboard change. There is no checkout, model prompt/send/queue API call, automatic interruption or permission approval.

| Destination state / action | OpenCode | Copilot CLI |
|---|---|---|
| Notify at a freshly verified idle normal prompt | Automatically prepare the unsent draft | Stage for explicit paste only |
| Notify while running, or unknown readiness | Stage; do not paste automatically when it later becomes idle | Always stage |
| Explicit paste while running | Manual override into the verified normal prompt, still unsent | Same manual override; unknown execution state alone also does not block explicit paste |
| Awaiting a question/form/permission response | Block both insertion intents | Block recognized awaiting state and unsafe input destinations |
| Suspended/dead/archived/startup/copy mode/another field | No force-paste; resume/restore/revive stays explicit | Same; never automatically resume |

Archived/dead navigation offers `RESTORE & OPEN` / `REVIVE & OPEN` through `ConfirmDialog`. Copilot references remain staged after startup/restore/revive and require a new explicit gesture. A normal explicit paste into an already-live session may finish its immediate attachment and repaint before inserting.

**Transient orchestration (`agentHandoffStore`).** Holds the picker, errors, per-session ordered/de-duplicated staged references, non-live confirmations and exact-target focus/paste requests in memory only. Staged entries survive tab/session changes, not app restart or destruction. `AgentHandoffNotice` offers paste/dismiss; an automatically preparing entry is hidden until it falls back to staging, so its own banner cannot resize the prompt it is checking.
- Reveal composes existing layout actions: synchronously switch default panels, activate AGENT SMITH, prefer a session-linked terminal over the default one, spawn only a terminal if none exists, show it and bring it forward. Do not select the first terminal by type, broadcast input, or spawn Shell/Jira/Notes.
- A request is tied to panel id, session id, `attachGen` and request id. `TerminalPanelInstance` acknowledges the matching attachment before focusing/preparing. A fresh attachment or direct manual gesture has a bounded 2 s input-settling window; newly started/restored/revived OpenCode notify can wait up to 30 s. Every attempt rechecks actual readiness. Known busy state stops automatic notify; known awaiting-input state stops either intent. There is no background busy-to-idle paste queue.
- Real keyboard/pointer/paste/composition events, navigation away, session changes, attachment changes and destruction cancel stale attempts. Reuse `suppressClicksFor(500)` on cross-tab pointer navigation so a double-click cannot hit a control under the old surface. Dialog focus restoration must not reclaim focus after successful navigation.

**Guarded main-process delivery (`SessionManager`, `agentPromptPolicy`, `tmux.inspectAgentPrompt`).** The renderer calls `pty:preparePrPaste`, then commits its matching one-use token through `pty:pastePrReference`. Handler, preload and `IpcApi` stay in sync; the main process validates the actual immutable harness and request intent itself. Automatic Copilot preparation/commit is always refused.
- OpenCode reads fresh execution/permission/form/job state, then captures the current agent pane plus cursor/mode metadata. Automatic intent requires idle; explicit intent may also accept running. Unknown OpenCode execution state stays blocked. Explicit Copilot may accept unknown execution state, but still needs a positively identified normal prompt. A question/form/permission state takes precedence over a stale running indicator.
- Input recognition checks live expected agent, alternate screen, active pane/window, cursor location and the normal input structure, not quoted prompt text or an arbitrary `>` marker. Menus, searches, copy mode, shells and other fields are not override targets. There is no assumed OpenCode draft-edit HTTP route: the documented message-submission endpoint would violate the unsent requirement.
- Before token readiness, redraws/resizes dirty the snapshot for bounded fresh checks; they do not impersonate an attachment switch. `termColors.isTerminalQueryResponse` recognizes strict terminal-negotiation replies rather than treating device/colour/cursor/status/focus responses as typing. Actual input still cancels. Once ready, output/resize changes invalidate the token. Tokens expire after 2 s and are consumed before the synchronous exact-attachment PTY write.
- Only a definitely blocked, non-writing attempt can be revalidated within its bounded active window. An uncertain write is never retried automatically: leave the reference staged with a check-the-draft warning. PTY acknowledgement means the write was accepted, not an atomic end-to-end TUI draft receipt; fresh checks reduce, but cannot eliminate, the observation-to-input race.
- Inspection runs on demand, never as new subprocess work on each state-poll tick. Main-process preparations and renderer requests are cleaned up/invalidated on lifecycle changes; staged state is removed on destruction. `PtySession` remains a thin transport wrapper, with `write` reporting whether an attached PTY accepted the write.

### Jira issue overview
The Jira pane is a dashboard panel (`jira`) that displays issue details for a session. Multiple Jira panel instances can exist per session (unique among panel types — terminals and shells are limited to one linked panel per session), each linked to a specific session or following the active session (Default mode). Each Jira panel maintains its own issue state independently.

**Fetching issues:**
- Enter a Jira issue key (e.g. `PROJ-123`) in the key input and press Enter or click **FETCH**.
- FETCH triggers a **recursive fetch** via `jira:fetchAndPopulateVault`:
  1. Fetches the primary issue with 12 fields (summary, description, status, priority, issuetype, assignee, reporter, labels, fixVersions, components, issuelinks, parent + discovered custom epic-link field). `statusCategory` arrives nested inside `status` and needs no extra field request.
  2. Follows linked issues (BFS, depth 1, max 8 links per issue, max 30 total).
  3. Fetches the primary's parent epic (if not the maintenance epic `NRPPRO-326`).
  4. Fetches the epic's children belonging to the same project as the primary. A primary that is **itself** an Epic also has its children discovered.
  5. Filters by project-key whitelist (configurable via `<dataDir>/jira-whitelist.json`).
  6. Writes all fetched issues to the **Jira vault** as Markdown notes with YAML frontmatter and `[[wikilinks]]`.
- Every issue in the traversal goes through the **refresh coordinator** (see *Vault freshness* below), so a secondary whose note is still fresh is skipped before its request is made. The FETCH button passes `force`, bypassing freshness and backoff entirely.
- Jira REST access is provided by the standalone `@rulu/jira-tools` package, installed from the versioned release tarball in `vendor/`. `src/main/jira.ts` retains DAD's graph traversal and delegates single-issue and epic-child requests to the shared client. The package has no Electron dependency or vault-writing code.
- Credentials (`ATLASSIAN_PAT` + `ATLASSIAN_BASE_URL`) are resolved by the shared package in order:
  1. Environment variables (highest priority — shown as read-only in the UI)
  2. `~/.config/jira-tools/config.json` and `credentials.env` (or `$XDG_CONFIG_HOME/jira-tools/`, managed via Settings → Jira dialog)
  3. Error with actionable message if neither source provides both values

**Wiki-to-Markdown conversion:** Jira issue descriptions arrive in wiki markup and are converted to Markdown at fetch time by `@rulu/jira-tools`. The converter handles: headings, bold, italic, bullet/numbered lists (with nesting), code blocks (with language), inline code, links, tables, and colour markup (stripped). Jira issue keys (`PROJ-123`) in the description are automatically wrapped as `[KEY](jira://KEY)` links. Code blocks and inline code are protected from further conversion.

**Display:** SUMMARY → STATUS · PRIORITY · TYPE (metadata row) → LABELS → FIX VERSIONS → DESCRIPTION (rendered Markdown via `react-markdown` + `remark-gfm`) → LINKED ISSUES. Descriptions are rendered as formatted HTML with headings, lists, tables, and code blocks styled per theme.

**Link clickthrough:**
- Clicking a Jira issue key (in Linked Issues section or within the Markdown description) fetches the issue via `jira:getOrFetch` and displays it in the same panel. A click-through is treated as a **primary** — always refetched, with the cached note used only if the fetch fails.
- Ctrl+clicking spawns a new linked Jira panel showing that issue. Focus stays on the current panel.
- Jira keys in Markdown are rendered via a custom `jira://` URL scheme intercepted by a custom link component.

**PLAN button:** Sends `Plan <KEY>\r` to the active session's PTY as a single-shot write. The user's Copilot skills (`plan-jira-issue`, `implement-jira-issue`) are responsible for making the agent read the vault notes.

**Jira vault:** DAD alone owns persistence. The local Obsidian-compatible vault uses the `jira.vaultPath` setting and layout `<vaultRoot>/<PROJECT>/<KEY>.md`, without an intermediate `Jira/` folder. Notes have YAML frontmatter and Markdown bodies with `[[wikilinks]]` in Linked Issues. Writes use `.tmp` + rename, and notes accumulate across sessions. `readVaultNote` returns the issue and freshness metadata; `jira:readIssue` exposes the issue half. Agents read existing notes directly and use the globally installed `jira-tools issue fetch` for missing issues, into context only. The standalone package never writes notes, refreshes the vault, or caches issue payloads. Its create operation likewise only returns a Jira receipt. DAD's existing terminal-key autodetection remains an independent vault-population policy.

**Vault freshness:** Notes were previously written once and never refreshed — auto-detect deduped on a per-session `Set` with no expiry, and `jira:getOrFetch` was read-through forever, so a user could sit on month-old data with nothing on screen to say so. Three pieces now cooperate:

- **`writeIssueNote` stamps every note** with `fetched:` (ISO-8601, always `Z`) and `statusCategory:`. Notes written before this feature have neither and are treated as **maximally stale**, so they self-heal on next encounter — there is no migration step.
- **`src/main/vaultFreshness.ts`** is the pure policy (no I/O, injected `now`, same shape as `archivePolicy.ts`). Tiers are keyed on Jira's `statusCategory`, **not the status name**: the instance defines 291 distinct status names across only three categories in use, so a hand-maintained name list was never viable. `done` → 30 days, `indeterminate` → 8 hours, `new` → always. **Anything unrecognised — including Jira's fourth key `undefined` ("No Category"), a missing category, and any category Atlassian adds later — must resolve to `always`.** Guessing the longest tier would hide a stale note for a month with no signal. A stamp more than a minute in the future is also treated as stale, and a timestamp without an explicit timezone is rejected, because `Date.parse` would read it as local time.
- **`src/main/jiraRefresh.ts`** is the coordinator every entry point shares. It holds a **single-flight lock spanning read → fetch → write** (the pattern is mirrored from `nykAuth.ts`, not shared — that one is token-specific): without it two panels can both see a stale note, both fetch, and the slower response lands last, overwriting newer content and stamping it fresh. Atomic rename protects against partial files, not against write ordering. It also holds a 5-minute in-memory failure backoff.

**Rules that must hold:** the **primary is never tiered** — an explicitly named or clicked issue is always refetched, which is also what keeps the tiering's dependence on a possibly-stale stored status harmless. A failed fetch **never** writes: the existing note survives and is served as-is, and only network/API errors are caught (a write failure is a real fault and must surface). A `force` call must never adopt a queued non-forced result, or the manual FETCH escape hatch silently becomes a cache hit.

**Epic child discovery** is tied to whether the epic was **refreshed**, tracked separately from `visited`: an epic reached first through the BFS is visited but still needs its children rediscovered, and a `visited` check alone skipped that case entirely. `fetchEpicChildKeys` returns keys (so a fresh child is skipped *before* its request) and **throws** on a failed query — returning `[]` would be indistinguishable from a childless epic and would let a transient JQL failure stamp the epic fresh and suppress rediscovery for up to a month.

**Project-key whitelist:** `<dataDir>/jira-whitelist.json` with named profiles. Default profile created on first run with the team's 9 project prefixes. Active profile is global (per-workspace profiles deferred).

**Auto-detect Jira keys:** When enabled (⚡ toggle in the Jira pane header), terminal **output** (`onPtyData`, not keystrokes) is scanned for Jira key patterns. Detected keys trigger a recursive fetch via `jira:fetchAndPopulateVault` (same traversal as the FETCH button) and are written to the vault silently — the Jira pane is NOT updated. Toggle persisted to `localStorage`.

**Burst suppression is not a freshness policy.** Because the scan is fed by terminal output, one tmux repaint — attach, resize, maximize — re-emits every key on screen at once. `jiraStore` therefore holds a **global** (not per-session) key → timestamp map with a **60-second** window purely to absorb those storms. Freshness is decided in the main process against the vault; this window must stay short enough that it can never become the effective refresh policy. `keyBuffer` remains per-session and `cleanupSession` clears **only** the buffer — clearing the suppression map there would let a repaint in another session refetch immediately.

**Persistence:** The fetched issue is stored as JSON in the `jira_key` / `jira_data` columns of the `sessions` SQLite table (added via migration-safe `ALTER TABLE`). Only the **default** Jira panel's issue is persisted to the DB; linked/spawned panels are transient. Issues are restored on startup. The type includes `__schemaVersion: 4` (adds `statusCategory`; 3 was the Markdown-description format). `statusCategory` is **optional** on `JiraIssue` precisely because older `jira_data` blobs lack it.

**Per-panel issue state:** The `jiraStore` keys issues by `panelInstanceId` (not `sessionId`). Each Jira panel manages its own issue independently. When the default panel's session changes, it reseeds from `session.jiraData`.

**IPC channels:** `jira:fetchIssue` (single issue), `jira:fetchAndPopulateVault` (recursive + vault; takes an optional `force`), `jira:writeToVault` (vault-only), `jira:readIssue` (vault-read), `jira:getOrFetch` (refresh + cached fallback), `jira:saveIssue`, `jira:clearIssue` — registered in `ipc/jira.ts`, bound in `preload.ts`, typed in `IpcApi` (`types.ts`). The single shared `createRefresher(...)` instance lives in `registerJiraHandlers` — single-flight and failure backoff are only meaningful if every entry point shares one.

### Notes panel
The Notes panel is a tabbed inline markdown editor using CodeMirror 6. It can be either **session-bound** (created per-session like other panel types) or **global** (not associated with any session, persists independently).

**Scoping:**
- **Session-bound notes** — created via double-click or session context menu. Scope key: `session:<sessionId>`. Notes are destroyed when the session is destroyed.
- **Global notes** — created via Panel menu → Notes ▸ New. Scope key: `global:<contentId>`, where `contentId` is the `notes_panels` row id. Persists independently of sessions. The Panel menu → Notes submenu lists all global panels (open and closed) under "SAVED NOTES". Clicking a saved note resolves to one of three outcomes:

  | Open in current tab | Open in another tab | Action |
  |---|---|---|
  | yes | — | bring the existing view to front |
  | no | yes | spawn a **second view** in the current tab, sharing the `contentId` — no DB call, the note is already open |
  | no | no | `notesRestorePanel(contentId)`, then spawn a view |

  Because both views resolve to the same scope key, the existing `notesStore.contentVersion` mirroring keeps them live-synced with no extra work. Renaming one view fans out to every view sharing that `contentId`, across all tabs.

**Tabbed interface:**
- Each notes scope contains multiple **tabs** (markdown files). A new scope auto-creates its first tab.
- Tabs can be added (+), closed (hover `[✕]`), renamed (click active tab), and restored or permanently deleted from **MANAGE TABS** (see below).
- New tabs default to the name "Untitled".
- **Alt+Left / Alt+Right** cycles between tabs within the editor (highest-priority CM keymap).
- Tab state (open/closed/order) is persisted to the `notes_tabs` SQLite table.

**Tab strip (`TabStrip`, shared with REST Response):**
- Drawn like the tool tab bar, scaled down: the active tab is outlined and open at the bottom, sitting on a bright line under the whole bar; other tabs are unboxed. Names keep the case they were typed in.
- Tabs size to their name. A tab is never wider than the visible strip; only then is its name cut with `…` (full name in the tooltip).
- The red `[✕]` (`btn btn--micro btn--danger`) appears only while the tab is hovered and sits after the name, so the hovered tab widens and everything after it shifts. It is deliberately out of the Tab order (`tabIndex={-1}`).
- Renaming lays an input over the hidden name span, which mirrors the typed text, so the tab follows the text on every keystroke.
- Layout: `◀` at the far left; `▶`, `▼` (only while some tab is fully or partly out of view) and `trailing` (`+` for notes) follow the last tab and pin to the strip's right end once the tabs don't fit; `actions` (MANAGE TABS) sit at the bar's right end.
- **The strip is never scrolled.** It tracks the *first visible tab*; tabs before it are `display: none`, so the line always starts on a whole tab. `◀`/`▶` hide or show exactly one tab on the left; `▶` stops once the last tab fits. A stray `scroll` (e.g. focusing the rename input) is reset to 0.
- **The active tab is capped to the room left on the line** (`activeTabCap`) when it runs past the right edge, wherever it starts, so it ends in `…` instead of being clipped. While capped the strip gets `flex-grow: 1`, otherwise shrinking the cap would shrink the strip and the cap again.
- Whenever the active tab changes (click, Alt+←/→, `+`, restore, `▼` pick), just enough tabs are hidden on the left to show it in full (`firstIndexToReveal`); an active tab left of the first visible one becomes the first.
- The `▼` list shows only tabs not fully visible (hidden on the left, or clipped on the right), active one marked `✓`; picking one activates and reveals it. A capped active tab counts as visible.
- Geometry is pure and unit-tested in `utils/tabStrip.ts`. Measurement reruns on tab, active, first-tab and rename changes and from a `ResizeObserver` on the strip *and every tab*, since a hover `[✕]` or a rename resizes a single tab without resizing a constrained strip.

**MANAGE TABS:**
- Lists the scope's closed tabs. Clicking a name restores it and closes the menu.
- `[✕]` then `[✓]` permanently deletes a closed tab (`notes:deleteTab`): its `notes_tabs` row and its `.md` file are removed, so a note reference to it no longer resolves. The menu stays open; once empty it shows "No closed tabs". The row is the shared `DropdownDeletableItem`, also used by Panel menu → Notes → SAVED NOTES.

**Global panel naming:**
- Global notes panels have a `name` field (defaults to "Untitled") stored in the `notes_panels.name` SQLite column and mirrored on `PanelInstance.name` in localStorage.
- The subheader displays `Notes - {name}`. When the panel is focused, clicking the name makes it inline-editable (auto-selects existing text). Enter or blur saves the new name.
- Renaming persists to both the layout store (localStorage) and the DB (`notes:renamePanel` IPC channel).

**Editor:**
- CodeMirror 6 with `@codemirror/lang-markdown` and `@codemirror/language-data` (fenced code block highlighting). How markdown looks and edits is `markdownEditorExtensions()` (`utils/markdownEditor.ts`), with its token styles under `.md-editor` in `pipboy.css`; the TODO list's descriptions use the same pair, so the two can never drift. `NotesPane` adds only its own sizing, autosave, Alt+←/→ and Ctrl+Tab passthrough.
- Text soft-wraps to the panel width. `utils/notesWrapping.ts` aligns continuation lines with the line's leading spaces or tabs using visible-line decorations; saved content is unchanged.
- Inline markdown syntax highlighting reads theme colours from CSS custom properties (`--c-bright`, `--c-inline-code`, `--c-blockquote`, `--c-md-marker`) at editor creation time.
- Autosave: content is written to disk after 500ms of inactivity (debounced).
- Export (save-as dialog) and copy-file-path actions available via tab context menu.

**Content mirroring:** When multiple panels share the same scope (e.g. two global panels with the same ID, or Default + linked notes panels for the same session), edits in one panel are mirrored to others via the `notesStore` content version counter. The non-editing panel detects version bumps and updates its CM doc.

**Storage:**
- Metadata: `notes_panels` and `notes_tabs` tables in `sessions.db`.
- Content: Markdown files at `<dataDir>/notes/global/<panelId>/<tabId>.md` (global) or `<dataDir>/notes/sessions/<sessionId>/<tabId>.md` (session-bound).
- On session destroy, all session-bound notes (DB rows + files + directory) are removed.

**Panel lifecycle:**
- Closing a global notes panel (✕) removes that view from the layout, and marks the note closed in the DB (`notes_panels.closed_at`) **only when it is the last view of that note** — another tab may still be showing it. This check lives in `App.tsx`'s `handleCloseInstance`, not in the generic `Workspace` grid component. The data is preserved and can be restored.
- Deleting a saved note from the Panel menu calls `notesDestroyPanel(contentId)` and then `destroyByContentId(contentId)`, closing every view in every tab.
- Permanently destroying a closed global panel deletes all tabs, files, and the directory.
- Session-bound notes panels follow normal panel destroy behaviour (data lives as long as the session).

**IPC channels:** `notes:createPanel`, `notes:closePanel`, `notes:destroyPanel`, `notes:restorePanel`, `notes:getClosedPanels`, `notes:getAllGlobalPanels`, `notes:renamePanel`, `notes:createTab`, `notes:closeTab`, `notes:restoreTab`, `notes:deleteTab`, `notes:getClosedTabs`, `notes:renameTab`, `notes:saveContent`, `notes:loadContent`, `notes:getTabs`, `notes:exportTab`, `notes:copyRef` — registered in `ipc/notes.ts`, bound in `preload.ts`, typed in `IpcApi` (`types.ts`).

### Settings dropdown
The **⚙ SETTINGS** dropdown sits at the right end of the tool tab bar (global — not contextual to the active tab). It is organised into two sections:

**Display section:**
- **Zoom** — inline `[−] 100% [+]` controls. Clicking `+`/`−` does not close the dropdown. Clicking the percentage resets to 100% and closes. Global hotkeys (`Ctrl++/−/0`) work regardless of dropdown state.
- **Theme** — click to open a sub-dropdown listing `Phosphor Green` (default) and `Amber Orange`. Sub-dropdown opens to the left if it would overflow the right edge of the screen. Selecting a theme closes the dropdown.
- **CRT Effects** — master toggle for all three CRT effects below. Shows `✓` (all on), `✕` (all off), or `−` (mixed). Clicking applies the most-different toggle (changes the most items); tie → off.
- **Scanlines** — toggle the fine scrolling scanline overlay (`::after` on `.app-shell`).
- **Rolling Scan** — toggle the periodic top-to-bottom sweep effect (`::before` on `.app-shell`).
- **Bloom** — toggle the centre phosphor glow (`.crt-glow` element).

CRT toggle states are persisted to `localStorage` (`dad-scanlines`, `dad-sweep`, `dad-bloom`). Toggle logic lives in `src/renderer/components/crtEffects.ts`; CSS suppression rules are in `pipboy.css` (`.app-shell.no-scanlines::after`, `.app-shell.no-sweep::before`, `.app-shell.no-bloom .crt-glow`).

**Misc section:**
- **Workspaces** — opens the Manage Workspaces dialog.
- **Jira** — opens the Jira Settings dialog (vault path + Atlassian credentials).
- **Notes** — opens the Notes Settings dialog (notes root path).

### Jira settings
Accessible from **Settings → Jira**. A modal dialog with two sections:

**Settings section:** Displays the current Jira vault path (stored in `settings.json` under `jira.vaultPath`). Editable — saved on Enter or SAVE click. Saving triggers a migration: files are copied from the old vault to the new path, settings are updated, then the old vault is deleted. If the target directory already contains data, a confirmation warning is shown before proceeding. On copy failure, only the copied files are rolled back — pre-existing files at the target are never touched.

**Credentials section:** Reuses the shared `CredentialRow` component to manage `ATLASSIAN_PAT` and `ATLASSIAN_BASE_URL`, filtered to the `Atlassian` group only. Same save/clear/validate behaviour as the former standalone Credentials dialog (which has been removed).

**Vault path resolution:** `src/main/vault.ts` reads the vault path from `settings.json` (single source of truth). The `AGENT_SMITH_JIRA_VAULT` env var is no longer checked. Issue files are stored at `<vaultRoot>/<PROJECT>/<KEY>.md` (no intermediate `Jira/` subfolder).

### Notes settings
Accessible from **Settings → Notes**. A modal dialog with one section:

**Settings section:** Displays the current notes root path (stored in `settings.json` under `notes.rootPath`). Editable — saved on Enter or SAVE click. Saving triggers a migration with the same copy-verify-delete pattern as the Jira vault migration, including the non-empty directory confirmation warning.

**Relative paths:** The `notes_tabs.file_path` DB column stores paths relative to the notes root (e.g. `sessions/abc/tab-xyz.md`). At runtime, absolute paths are composited via `NotesManager.resolveTabPath()`. This means changing the notes root only requires moving files + updating `settings.json` — no DB row updates. A one-time migration in `NotesManager.initialize()` converts any legacy absolute paths to relative.

**Root path resolution:** `settings.json` (`notes.rootPath`) is the single source of truth, exactly as it is for the Jira vault. `NotesManager` reads it via `getNotesRootPath(dataDir)` **in its constructor** — never default to `<dataDir>/notes`. `NotesManager.notesRoot` is a runtime mirror of that setting, so **every code path that writes `notes.rootPath` must also call `notesManager.setNotesRoot()`** (currently `migrationNotes.ts` and the `settings:setNotesRoot` IPC handler). Letting the two drift silently writes notes to the wrong directory while Settings still displays the configured path — the failure is invisible until the user notices missing notes.

### Credentials (shared component)
The `CredentialRow` component (`src/renderer/components/CredentialRow.tsx`) is extracted as a shared component used by the Jira Settings dialog. It renders a single credential field with edit/save/clear/show-hide controls and status indicators.

**Manifest-driven fields:** Credential fields are defined in `src/main/credentials.ts` as a `CREDENTIAL_FIELDS` array. Each entry specifies `key`, `label`, `group`, `sensitive`, `required`, and optional `placeholder`.

**Current fields:**
| Key | Group | Sensitive | Required |
|---|---|---|---|
| `ATLASSIAN_PAT` | Atlassian | Yes | Yes |
| `ATLASSIAN_BASE_URL` | Atlassian | No | Yes |
| `NYK_USERNAME` | Nykredit | No | Yes |
| `NYK_PASSWORD` | Nykredit | Yes | Yes |

**The `Nykredit` group is excluded from `credentials:status`.** That channel returns resolved *values*, which is fine for a scoped, revocable Jira PAT but not for the user's actual domain password. `RENDERER_HIDDEN_GROUPS` in `src/main/ipc/credentials.ts` filters the group out, so the password never crosses the IPC boundary; the login dialog works from `auth:status`, which exposes only the username and the password's source. A display-side filter is not sufficient — the value would already have been transferred.

**Environment variable precedence:** If a credential is set as a system environment variable, the field is shown as read-only (greyed out) with a "Set via environment variable" note.

**Validation on save:** Credentials are validated before saving (e.g. Atlassian credentials are tested by pinging `/rest/api/latest/myself`). Invalid fields are not saved — inline errors are shown.

**Saving is group-batched, because validation is.** `ATLASSIAN_PAT` and `ATLASSIAN_BASE_URL` can only be checked *as a pair*, and `validateCredentials` fills any key absent from the update set from the already-stored value. So a per-row save that submits one key is unsaveable on first-time setup: neither value is stored yet, so whichever button is clicked resolves the other half to empty and fails with "Both Access Token and Base URL are required". `handleSaveCred` therefore submits **every pending edit in the clicked field's group** in one `credentials:save` call and applies each per-key result back to its own row. Any future paired credential gets this for free; do not reduce the call back to the single clicked key.

**Persistence:** Atlassian settings use the shared `jira-tools` user-level store (`config.json` plus `credentials.env`, mode `0600`). DAD imports only the Atlassian pair from its legacy file on first startup if no shared settings exist; existing shared settings and unrelated Nykredit credentials are never overwritten. The legacy file is retained for rollback. Jira UI saves are asynchronous and pair-batched through `saveManagedCredentials`; clears use `clearManagedCredential`. Credentials are resolved per operation, so rotations made outside DAD are visible without a process-lifetime PAT cache. Nykredit username/password remain in `<dataDir>/credentials.env` and continue to use DAD's existing local helpers.

**Value encoding.** A Jira PAT is alphanumeric; a domain password is not. Values are quoted **only when they would not survive a bare round-trip** (leading/trailing whitespace, a newline, a `"` or a `\`), so files written by earlier versions still parse unchanged. `decodeEnvValue` unescapes in a **single left-to-right pass** — chained `replace` calls are wrong, because unescaping `\n` before `\\` turns the encoded form of a literal backslash-then-`n` (as in `c:\new`) into a real newline. That corruption is not cosmetic: the mangled password fails every automatic attempt and latches, while manual login appears to succeed and re-saves it, producing a permanent failure loop.

**File mode.** `writeFileSync`'s `mode` option only applies when *creating* a file, so every write is followed by an explicit `fs.chmodSync(path, 0o600)` — otherwise an existing permissive file keeps its permissions forever.

**IPC channels:** `credentials:status`, `credentials:save`, `credentials:clear`.

### Nykredit authentication (LOGIN)
`src/main/nykAuth.ts` is the shared OAuth2 module for every Nykredit resource; api-docs (R2) and the REST Crafter's 24 environments (R3) both consume it rather than growing a second implementation. It is deliberately generic: `TokenTarget` is `{ securityHost, clientId, redirectUri }`.

**Flow.** `POST https://<securityHost>/security/oauth2/authn` with `response_type=token`, `auth_type=auth.nyk_username` (hardcoded — api-docs' `config.json` advertises `auth.pre_auth`, the interactive SSO path DAD does not use), the resource's client id, and the user's username/password. No embedded browser, no interactive SSO.

**Both success and failure are HTTP 302 — never branch on the status code.** The outcome is only in the redirect fragment: `#access_token=<48 chars>` versus `#error=access_denied`. `redirect: 'manual'` is used so the `location` header is readable, with a body-scrape fallback.

**`403` ≠ `401`.** `401` means no valid token and is retried exactly once after re-acquisition. `403` means the token is valid but was minted for the wrong `client_id` — retrying can never fix it, so it surfaces as `AuthConfigurationError` and is never retried.

**Account-lockout protection.** A domain password expires on rotation, and repeated failed authentications can lock the user's Windows account. Two mechanisms prevent an automatic burst:
- **Single-flight.** One in-flight acquisition per `securityHost|clientId`; concurrent callers await the same promise. Without it the startup attempt and the picker's first fetch could each authenticate in the same tick, neither seeing the other's rejection. Automatic paths (`auth:startup`, `auth:retry`) therefore go through `getToken`; only a **manual** login calls `acquireToken` directly.
- **Rejection latch.** Credentials refused by the server are recorded, and `getToken` then refuses them **without a network call** until a successful manual login clears the set.

The latch lives in `<dataDir>/auth-state.json` at mode `0600` — *not* `settings.json`, which is world-readable. It stores `HMAC-SHA256(installKey, username + '\n' + password)` with a random per-installation key, so the file is not an offline-bruteforceable password verifier. It is a **set**, not a single value: latching credentials A and then failing with B must not make A automatically retryable again. Credentials that merely differ from every stored identifier are *unmatched*, not latched — which is what lets a user who corrects a wrong `NYK_PASSWORD` **environment variable** recover, since env-sourced fields are read-only in the UI.

**Login UI.** `LoginButton.tsx` sits left of the Settings dropdown in the tool tab bar and owns the auth subscription. It **subscribes to `auth:state-changed` before calling `auth:status`** — `renderer:ready` fires before React mounts listeners, so the startup attempt's push would otherwise be dropped. The indicator has **three** states, because a rejected password and an unreachable server need different fixes: `LOGGED IN` (`--c-mid`), `LOGIN FAILED` (`--c-red`, latches), `UNAVAILABLE` (`--c-amber`, does not latch), plus a transient `LOGIN SUCCESSFUL` for 5 s.

`LoginDialog.tsx` is separate from Settings → Jira by design — Jira credentials use the shared Jira Tools store, while the user's organisation account stays in DAD's local `credentials.env`. It implements its own capture-phase focus trap (INITIALS → PASSWORD → LOGIN, wrapping), because `Workspace`'s window-level Tab handler calls `preventDefault()` whenever focus is outside a `[data-panel-id]`, which includes every dialog. `ManageWorkspacesDialog` uses the same workaround. Password reveal uses Lucide `Eye`/`EyeOff`.

**Verification is two-step** (`auth:login`): acquire the token, then call `GET /authorizations` (365 B, ~100 ms). Acquisition alone would report success for a token api-docs will reject with `403`. Credentials are saved **only after** both steps pass, and a password sourced from the environment is never written to disk.

**Startup** (`auth:startup`) is fired async after `renderer:ready` and never awaited, so an unreachable host cannot stall the first paint. Activating the Rest Room retries **only** when the state is `unavailable` with `reason: 'network'` — never on `login-failed`, and never on a `configuration` 403.

**IPC channels:** `auth:status`, `auth:login`, `auth:retry`, `auth:startup`, `auth:logout`, `auth:state-changed` (push); `apidocs:services`, `apidocs:versions`, `apidocs:operations`, `apidocs:selection`, `apidocs:definitions`, `apidocs:refresh` — registered in `ipc/auth.ts`. The REST Crafter adds `rest:environments`, `rest:token`, `rest:send` in `ipc/rest.ts`; all are bound in `preload.ts` and typed in `IpcApi` (`types.ts`).

### Workspace management
Accessible from **Settings → Workspaces** in the header dropdown. Opens a dialog listing all workspaces organised into groups. From this dialog users can:
- **Add** a new workspace by entering a Key, Repo, Group, and optional WDR (Working Directory Root override). The working directory is computed as `(WDR || defaultRoot) + '/' + Repo`. If the computed path doesn't exist, a confirmation dialog offers to create the directory.
- **Remove** a workspace with a confirmation prompt. The delete button is disabled while any non-dead session is running for that workspace key.
- **Rename** a workspace's key by editing it in place in the KEY column (see below).
- **Add** a new group with the **+ ADD GROUP** button. Empty groups can be removed with the ✕ button on their placeholder row.
- **Reorder workspaces** within and across groups by drag-and-dropping workspace rows.
- **Reorder groups** by drag-and-dropping the group name cell.

**Settings section:** Below the add buttons, a "SETTINGS" section contains the **Default Working Directory Root** input. Editable — saved on Enter or ✓ click. Unsaved edits are preserved within the dialog but discarded on close. The add-workspace form always uses the persisted root, not the unsaved draft. A **DISCOVER WORKSPACES** button sits directly below the input (see Workspace discovery).

**Workspace keys** must match the format enforced by `src/main/workspaceKeys.ts`: 1–8 characters, `A-Z`, `0-9`, `-` and `_`, with at least one alphanumeric. Inputs normalise as the user types (`normalizeKey`), and `WorkspaceManager.addWorkspace()` enforces `isValidKey()` so the rule holds even when called over IPC. Use the exported `KEY_FORMAT_HINT` in any new error message rather than restating the format.

**Renaming a key is a two-store cascade.** The KEY cell is an inline input; `sessions.project` is a *denormalised copy* of the workspace key, driving both the `[ KEY ]` session badge and `hasActiveSession()`, which blocks removal of an in-use workspace. `workspaces:rename` therefore calls `WorkspaceManager.renameWorkspace()` **first** — `workspaces.json` is the source of truth — and only then `SessionManager.reassignProject()`; if the `UPDATE` throws it renames the JSON back, so the two stores can never be left disagreeing. A crash in the window between the two writes is knowingly accepted (worst case: a stale badge and a lost removal guard, both repaired by renaming again); ordering is a wash for crashes, since DB-first loses the same guard. The renderer patches `sessionStore` itself, as the main process emits no event for this. `renameWorkspace()` mutates the entry **in place** so group membership and drag-order survive by construction, and rejects collisions across *all* groups because keys are globally unique.

**Editing UX worth preserving:** blur is the *only* commit path — `Enter` and `Escape` merely blur (Escape sets a revert flag first) — which makes a double commit structurally impossible. Escape also calls `stopPropagation()`, and the dialog's document-level Escape listener additionally bails on `keyDraftRef.current`, or reverting a typo would close the whole dialog; that guard is a **ref** so the listener is not re-registered on every keystroke. The row is `draggable={!isEditing && !isRenaming}`: a `draggable` ancestor swallows click-drag text selection inside the input, and the *pending* half matters too, since the draft clears before the rename resolves and a drag in that window would call `moveWorkspace(oldKey)`, which silently no-ops. This relies on React 18 flushing the discrete focus event synchronously, so draggability drops before `dragstart` can fire.

**Configuration:** Workspace groups are stored in `<dataDir>/workspaces.json` (migrated from `projects.json` on first launch). The default working directory root is stored in `<dataDir>/settings.json` under `workspaces.defaultWorkingDirectoryRoot` (auto-detected from `os.homedir() + '/projects'` on first run). `WorkspaceManager.writeGroups()` writes atomically (tmp file + rename), so a crash mid-write can never truncate the list.

**Naming convention:** All code references use "workspace" terminology (not "project"). Types: `WorkspaceEntry`, `WorkspaceGroup`. IPC channels: `workspaces:*`. Store: `useWorkspaceStore`. Manager: `WorkspaceManager`.

### Workspace discovery
Scans the default working directory root one level deep and offers every directory that is not already a workspace. Implemented by `src/main/workspaceDiscovery.ts` (scan) and `WorkspaceDiscoveryDialog.tsx` (UI).

**Three entry points, one dialog:**
1. **First launch** — the scan runs in `initialize()` while `isFirstLaunch(dataDir)` is still true, because `SplashScreen` flips `firstLaunchComplete` as soon as the splash ends. The renderer therefore cannot evaluate first-launch itself; it fetches the cached result after `splashDone`. The dialog only opens if at least one new workspace was found.
2. **Root changed** — saving a *different* Default Working Directory Root prompts "perform workspace discovery on the new root?".
3. **DISCOVER WORKSPACES button** — always opens the dialog, even with zero results.

**Rules that must be preserved:**
- The first-launch scan promise is cached **unawaited** in `index.ts`. Never `await` it there — an unbounded directory walk would delay window and splash creation.
- `workspaces:pendingDiscovery` **peeks without clearing**. The renderer calls `workspaces:clearPendingDiscovery` only after the user saves or confirms a discard, so a renderer reload cannot destroy first-launch discovery permanently.
- **`saveDiscovered()` is all-or-nothing.** Every `await` happens *before* `readGroups()`, so read → validate → write is synchronous and a concurrent mutation can never be clobbered by a stale snapshot. Preserve this ordering when editing it.
- Discovery only ever **appends**; existing workspaces are never discarded or rewritten.
- Group names match **case-insensitively**, so saving into `Other` when `OTHER` exists reuses the existing group.
- Discovered directories: non-hidden only, symlinks followed when they resolve to a directory, sorted alphabetically, and filtered against existing `workingDir` values (resolved absolute paths).
- Keys are auto-abbreviated (`rs-consent-registry` → `RCR`) and de-duplicated with a numeric suffix (`RCR`, `RCR2`) against both the batch and the saved workspaces.

**IPC channels:** `workspaces:pendingDiscovery` (peek the cached first-launch scan), `workspaces:clearPendingDiscovery`, `workspaces:discover` (scan on demand), `workspaces:saveDiscovered` — registered in `ipc/workspaces.ts`, bound in `preload.ts`, typed in `IpcApi` (`types.ts`).

**Dialog behaviour (differs deliberately from other dialogs):**
- **Backdrop clicks are inert** and **ESC behaves exactly like the ✕ button** — both raise a discard confirmation. Every other dialog in the app closes on ESC and backdrop click.
- While it is open it passes `suspended` to `ManageWorkspacesDialog`, which then ignores both its ESC and its capture-phase Tab handler. Without this the parent would close underneath, and its `stopImmediatePropagation()` would swallow Tab before the child could trap focus. **Any new stacked dialog needs the same treatment.**
- The dialog measures its natural height once on mount and locks it inline, so removing rows doesn't resize the frame under the cursor. The CSS `max-height: 80vh` still clamps it.
- It reuses `ManageWorkspacesDialog.css` (same pattern as `JiraSettingsDialog`/`NotesSettingsDialog` reusing `CredentialsDialog.css`); only genuinely new rules live in `WorkspaceDiscoveryDialog.css`. The editable KEY input is shared with Manage Workspaces as `.manage-workspaces__key-input`. Its `--invalid` rules are qualified as `.manage-workspaces__input.manage-workspaces__key-input--invalid`: unqualified they tie on specificity with `.manage-workspaces__input`, which also sets `color` and `border`, so the red state would silently depend on source order.

**Disabled buttons:** `.btn:disabled` in `pipboy.css` provides the greyed-out state app-wide — don't redefine it per component. A `title` on a disabled button does **not** produce a tooltip (disabled elements swallow mouse events); put the explanatory `title` on a wrapping `<span>` instead.

**Tooltips:** keep using plain `title` attributes — `TooltipLayer` (mounted once at the end of `App`) takes them over app-wide. Its bubble is raised into the top layer each time it shows (`.tooltip-layer[popover]` resets the UA popover insets), because top-layer menus and dialogs would otherwise paint over the tooltips of their own controls. Chromium draws native tooltips as separate OS windows that linger after the pointer leaves, under WSLg long enough for two to be on screen at once, and a page cannot shorten that. So while an element is hovered its `title` is held by the layer and removed from the DOM (no native tooltip can open), a styled tooltip appears after 500 ms near the cursor, and the `title` is put back the moment the pointer leaves. Moving straight to another titled element shows it at once; a click, wheel or key press hides it until the pointer leaves. It listens to **pointer** events because those still reach a disabled control, which keeps the wrapping-`<span>` pattern above working. A `MutationObserver` re-captures a `title` React rewrites mid-hover (the diff header's viewed toggle), so the new text is what comes back. Mark an ellipsised element `data-tooltip-overflow` to show its titled ancestor's tooltip **only while that text is cut off** — the PR diff file tree does this.

---

## Technology stack

| Layer | Technology |
|---|---|
| App shell | Electron 33 (WSLg) |
| Renderer | React 18 + TypeScript |
| Bundler | Vite via `electron-vite` |
| Packager | `electron-builder` (Linux `.deb`) |
| Auto-updater | `electron-updater` (checks GitHub Releases) |
| Terminal emulator | xterm.js (`@xterm/xterm`) with FitAddon and WebLinksAddon |
| Markdown editor | CodeMirror 6 (`@codemirror/view`, `@codemirror/lang-markdown`) |
| Icons | Lucide (`lucide-react`) |
| Session host | tmux (hard requirement) |
| PTY | `node-pty` (for tmux attach client only) |
| Persistence | `better-sqlite3` |

---

## Architecture

```
Main process
├── SessionManager       SQLite session store + session lifecycle + panel-instance PTY attachments
├── ShellTmuxManager     tmux-backed shell session management (attach/detach/destroy per panel instance)
├── WorkspaceManager     userData-backed workspace config manager
├── workspaceDiscovery.ts  one-level directory scan for undiscovered workspaces
├── workspaceKeys.ts     pure key abbreviation/normalisation/uniquing (no node imports, unit-tested)
├── NotesManager         SQLite + filesystem notes storage (panels, tabs, markdown files)
├── TodoManager          SQLite `todo_tasks` storage for the TODO list (todos.ts)
├── clipboardHtml.ts     clipboard HTML, falling back to `wl-paste` (WSLg only bridges HTML to Wayland clients)
├── jiraKeys.ts          pure JIRA_KEY_PATTERN shared with the renderer
├── StatePoller          tmux capture-pane polling + state detection
├── tmux.ts              tmux CLI wrapper (create/kill/capture for both terminal + shell sessions)
├── termColors.ts        answers copilot's OSC 10/11 startup colour query so sessions pick the right theme
├── PtySession           node-pty wrapper for tmux attach-session client
├── nykAuth.ts           shared Nykredit OAuth2: token acquisition, single-flight cache, rejection latch
├── vaultFreshness.ts    pure status-category refresh tiers for vault notes (no I/O, unit-tested)
├── jiraRefresh.ts       shared Jira refresh coordinator: single-flight, failure backoff, cached fallback
├── apidocs.ts           API-docs client: runtime config, service/version/contract fetch, Swagger 2.0 + OpenAPI 3.x parsing
├── restSchema.ts        expands a body schema into an editable JSON skeleton ($ref, allOf/oneOf, cycle + depth guard)
├── environments.ts      the 24 REST target environments, restless client id, local Base64 credential
├── rest.ts              request execution: token per environment, 401 retry-once, 5 MB body cap, followed links
├── restMethods.ts       pure HTTP-method rules (BODYLESS_METHODS, sendsBody) shared with the renderer
├── updater.ts           auto-update via electron-updater (checks GitHub Releases, IPC for renderer notification)
└── IPC handlers         bridges main ↔ renderer via contextBridge

tmux server (independent process)
├── smith-* sessions       each runs copilot CLI; survives app close
└── smith-shell-* sessions each runs $SHELL; survives app close

Renderer process
├── App.tsx              root wiring, renderBody dispatcher, activation flow
├── stores/              Zustand state stores
│   ├── sessionStore.ts  sessions, activeSessionId, attachGen, lifecycle actions
│   ├── jiraStore.ts     jiraIssues map, auto-fetch toggle/buffer, 60s burst suppression
│   ├── notesStore.ts    notes scope state, tabs, content mirroring across shared scopes
│   ├── projectStore.ts  projectGroups, CRUD actions
│   ├── layoutStore.ts   tabs: Record<ToolTabId, DashboardState>; spawn/destroy/promote/switchDefault; contentId lookups
│   ├── restStore.ts     API Picker navigation + favorites + REST Crafter state, method override, selection carry-over, draft
│   ├── restCraft.ts     pure request composition: header/parameter rows, path substitution, query string
│   ├── githubStore.ts   PR lists/detail/diff, generation-guarded reads, background refresh + poll ticks, drafts, edit sessions
│   ├── todoStore.ts     TODO tasks (optimistic, resync on failure), open/archived ordering, section collapse, new-task edit request
│   └── responseTree.ts  pure JSON tree flattening + content-type classification for the Response panel
├── hooks/
│   ├── useXterm.ts      shared xterm creation/fit/theme/addons/keys (fitAndMeasure returns null when unlaid-out)
│   ├── useTabPolling.ts interval + on-activation ticks, gated on activeTab AND window focus (GIT3 auto-refresh)
│   ├── useDragReorder.ts pointer drag-to-reorder for vertical lists (sessions, TODO tasks)
│   └── useDiffSyntax.ts lazily loads a file's grammar and memoizes its diff highlighting (utils/diffSyntax.ts)
├── dashboard/           grid layout system (framework-agnostic)
│   ├── layout.ts        24×24 grid math, PanelInstance types, ToolTabDef (panelTypes + defaultInstances), spawn placement algorithm
│   ├── layout.test.ts   unit tests for tab definitions, defaultState, validateState, computeMaximize, TODO geometry
│   ├── usePanelDrag.ts  grid drag/resize/snap/maximize engine shared by Workspace and TodoLayer
│   └── usePanelFocus.ts intra-panel Tab wrapping (supplemented by Workspace capture handler) + focusOwningPanel
├── ToolTabBar           tool tab row: TODO button + tab switching + LoginButton + SettingsMenu (global)
├── TodoLayer            app-wide TODO overlay: panel chrome, drag/resize, Escape and outside-press close
├── TodoPane             NEW TASK, OPEN table, bottom-pinned ARCHIVED, drag-reorder ghost
├── TodoRow              one task: move buttons, cells, sticky action slot, remove confirmation
├── TodoStatus / TodoDescription / TodoReferences   the task's editable cells
├── CollapsibleSection   `LABEL (n)` collapsible header + optional action (PR list, TODO list)
├── LoginButton          Nykredit auth control: tri-state indicator + login dialog trigger
├── LoginDialog          initials/password entry with its own Tab focus trap
├── SplashScreen         startup splash overlay with DAD jokes + first-launch detection
├── Workspace            24×24 grid container (one per mounted tab): drag/resize, Ctrl+Tab (instance cycling), Tab wrapping, focus tracking
├── WorkspacePanel       panel chrome: drag header, resize handles, close, default badge (◆), error boundary
├── PanelMenu            panel bar dropdown: singleton toggles for the active tab + Notes submenu + lock
├── SessionList          sessions panel body: new/archive/restore/destroy
│   ├── Active sessions  main list with archive button (✕), double-click, context menu
│   └── Archived section collapsible list with restore (↺), destroy (✕), destroy-all
├── SessionContextMenu   right-click context menu: New Panel (Terminal/Shell/Jira/Notes) + Rename
├── TerminalPanelInstance per-instance terminal: PTY attach/detach lifecycle, data routing
├── ShellPanelInstance   per-instance shell: shell tmux attach/detach lifecycle, data routing
├── JiraPanelInstance    per-instance Jira: issue display for currentSessionId
├── NotesPanelInstance   per-instance Notes: scope resolution (global vs session-bound)
├── ApiPickerPanelInstance   session-unbound wrapper for the API Picker; header shows the current selection
├── RestCrafterPanelInstance session-unbound wrapper for the REST Crafter, header shows environment + operation
├── RestResponsePanelInstance session-unbound wrapper for the REST Response panel, header shows the status
├── TerminalPane         xterm.js instance (uses useXterm hook)
├── ShellPane            xterm.js instance (uses useXterm hook), tmux-backed
├── JiraPane             Jira issue overview per session
├── NotesPane            CodeMirror 6 markdown editor with tabbed interface + MANAGE TABS
├── TabStrip             shared closable tab strip (Notes, REST Response): tool-tab look, first-visible-tab snapping, ▼ list of hidden tabs, rename
├── ApiPickerPane        service/version/operation drill-down with live search (R2)
├── RestCrafterPane      URL bar, environment selector, HEADERS/PARAMETERS/BODY tabs, CodeMirror JSON body
├── RestResponsePane     response tabs, status line, collapsible headers, tree or raw body, full-body Ctrl+F search
├── ResponseTree         the flattened JSON tree rows: +/- toggles, striping, clickable links, search highlights
├── SearchBar            shared Diff/REST search input, match count, navigation and close controls
├── SearchHighlights     response key/value/raw-text highlights using the shared text-search token splitter
├── PanelErrorBoundary   per-panel error boundary with retry
├── StateIndicator       idle / running / awaiting / dead pill
├── ConfirmDialog        modal confirmation for destructive actions
├── TrackPrDialog        PULL! tab: browse a workspace's PRs and add one to OTHER (top-layer overlay, own Tab trap)
├── WorkspacePicker      workspace dropdown trigger (DiffRefPicker pattern) over WorkspaceMenuItems
├── WorkspaceMenuItems   grouped `KEY  repo` workspace menu body; shared by NEW SESSION ▾ and WorkspacePicker (`.dropdown--workspaces`)
├── WorkspaceDiscoveryDialog  first-launch / on-demand workspace discovery (inert backdrop, ESC = ✕)
├── TitleBar             frameless window controls + update indicator
├── TooltipLayer         app-wide replacement for native `title` tooltips (see Tooltips)
├── EditableMarkdown     comment/description body that becomes its own editor while an edit session is open (GIT5)
├── EditButton           the `PenLine` edit icon button; 16px, `size` overrides (GIT5)
├── ResolveButton        the resolve/unresolve icon button (`MessageSquareCheck` / `MessageSquareOff`) for comments, review bodies and threads
├── PrTitleEditor        inline PR title editor in the viewer header; no save on blur (GIT5)
├── PrContextMenu        right-click menu on a PR (list row, viewer title): Copy link to GitHub; opens at the pointer, clamped to the viewport
├── UpdateIndicator      inline titlebar notification for available app updates
├── CredentialRow        shared credential field component (used by JiraSettingsDialog)
├── JiraSettingsDialog   Jira vault path + Atlassian credentials
├── NotesSettingsDialog  Notes root path override + migration
├── crtEffects.ts        CRT toggle state (localStorage + CSS class management)
└── ZoomControl          useZoomKeyboard hook + ZoomControls visual component

Preload
└── preload.ts           exposes window.dad IPC API via contextBridge
```

**Data flow:**
```
Renderer panel instance → ptyAttach(sessionId, panelInstanceId) → main process
Main process → node-pty.spawn('tmux attach-session -t smith-xxx') → PTY data → pty:data(panelInstanceId) → renderer
                    ↓
           tmux server → copilot process (child of tmux, NOT Electron)
```

**Session lifecycle:**
1. `createSession()` creates a detached tmux session running copilot. PTY attachment is deferred to the renderer.
2. When a panel instance activates, it calls `ptyAttach(sessionId, panelInstanceId)` which creates a fresh PTY client attached to the session's tmux. Each panel instance has its own PTY client, enabling dual-attach.
3. PTY output is routed to the specific panel instance via `pty:data(panelInstanceId)` IPC events.
4. On archive (✕ button), all PTY attachments for the session are killed, linked panels are destroyed, but tmux sessions (terminal + shell) keep running.
5. On restore (↺ from archived list), the session is activated and Default panels switch to it. PTY attachment happens when the panel instance mounts.
6. On app quit, `before-quit` runs cleanup: archived sessions' copilot tmux is evicted, then `persistAll()` kills all attach PTYs and state polling is stopped. Active sessions' tmux and all shell tmux sessions survive.
7. On next launch, `restoreSessions()` ensures tmux sessions exist for active sessions; PTY attachment is driven by panel instance mount. A resumed session is presented exactly like a new one — the distinction carries no meaning for the user, so it is deliberately not surfaced or tracked.

> **Shutdown cleanup must live on `before-quit`, not `window-all-closed`.** The latter is not emitted when `app.quit()` is called directly (e.g. by the auto-updater's `quitAndInstall()`), which would skip cleanup entirely. The handler calls `event.preventDefault()`, awaits cleanup, then calls `app.quit()` from a `finally` block — guarded by a `cleanupDone` flag for idempotency. Returning a Promise from an Electron event handler does **not** make Electron await it.

> Scrollback is owned by tmux; on reattach the current screen is repainted by tmux into a clean xterm. There is no manual scrollback replay (it collided with the live buffer and tmux's repaint).

---

## UI

The interface is themed after the Fallout Pip-Boy terminal aesthetic:
- **Phosphor Green** (default, `:root` CSS) or **Amber Orange** (`[data-theme="amber-orange"]`) colour scheme, selectable from Settings → Theme
- CRT effects (individually toggleable from Settings): rolling scanlines, periodic rolling scan sweep, centre phosphor bloom
- All text in `Roboto Mono`
- Theme (`dad-theme`), zoom level (`dad-zoom`), CRT toggle states, and dashboard layout (per-tab) are persisted to `localStorage`

**Colour usage rules:**
- `--c-dim` and `--c-dark` are for borders and decorative elements only. **Never use either for text colour** — no text label, however secondary, may be dimmer than `--c-mid`. `--c-mid` is the minimum readable text colour.
- `--c-mid` — secondary/subdued text (labels, placeholders, inactive tabs, metadata). Interactive text at `--c-mid` brightens to `--c-bright` on hover.
- `--c-bright` — primary text, active elements, headings.
- Terminal autocomplete suggestions use ANSI `brightBlack` (mapped to `--c-mid`-equivalent values in `xterm-theme.ts`).
- `xterm-theme.ts` is imported by **`preload.ts` as well as the renderer**, so it must stay free of React and DOM-only dependencies. `getXtermTheme()` reads `data-theme` off the document; `getXtermThemeById()` is the DOM-free variant preload uses to resolve the saved theme (including the legacy `pipboy-3000*` ids) before the renderer has mounted.

### Mouse wheel scrolling (WSLg)

**`src/main/index.ts` sets the Chromium switch `disable-high-precision-scrolling`, and it must stay.** Under WSLg the window runs on XWayland, whose pointer exposes XI2 scroll valuators. Chromium then ignores the legacy wheel-button events and scrolls from valuator deltas, but resets the valuator baseline on every pointer Enter and every XI2 slave-device switch (XWayland alternates its absolute and relative pointer devices as the mouse moves). The next notch only re-establishes the baseline and is dropped, so the first scroll after any mouse movement did nothing in every scrollable panel. The switch makes Chromium use the wheel-button events instead: a fixed step per notch that is never dropped. The trade-off is no sub-notch smooth scrolling from touchpads.

### Window resizing (WSLg)

The window is frameless, so it is resized from Chromium's own border: the outer 5 px inside the window (16 px along the edge at a corner). Pressing there makes Chromium send `_NET_WM_MOVERESIZE`, and WSLg's Weston starts the resize only if the button is still held when it reads that message. Under WSLg nothing outside the window reaches the app, even where the cursor already shows a resize arrow: that cursor is left over from the edge the pointer just crossed.

**Keep the main process's thread free.** Chromium handles that press on the Electron main thread, the same thread that runs DAD's main-process JavaScript. Any stall there delays the resize request: a press released during the stall does nothing, and a drag during it makes the window jump to catch up. The cursor shape updates late as well, so the edge seems to move. Synchronous child-process spawns are the usual culprit (see *Session state detection*). `_NET_WM_PING` measures the thread's latency from outside: Chromium answers it on that thread, so a small X11 client that pings the window every 20 ms and times the replies shows every stall.

**Known WSLg quirk, not DAD's:** when a resize ends with the pointer at the same place relative to the window (a top-left corner drag, or a perfectly straight drag of the left or top edge), Weston never tells XWayland the button was released. The next press in the window is then dropped, so that click does nothing. The click after it works normally.

### Menus and the top layer

**Every dropdown, popup or context menu must be raised into the browser's top layer via `useTopLayer` (`components/dropdown/useTopLayer.ts`). A `z-index` will not work.**

`WorkspacePanel` sets `z-index: placement.z` on each `.workspace-panel`, so **every panel is its own stacking context**. A menu rendered inside a panel is clamped to that panel's context and can never out-stack a *sibling* panel — no `z-index` is large enough, because the value is only compared against its siblings inside the panel. The top layer sits above all stacking contexts and all `overflow: hidden` clipping, so it is the only fix that always holds.

The hook is applied automatically by the shared `<Dropdown>` component, so anything built on it is already correct. Menus with bespoke markup must call it directly — `RestCrafterPane`'s local `Menu` component is the example to copy.

**The same applies to a modal dialog rendered from inside a panel.** Before the TODO list such dialogs only appeared on top because clicking a panel brings it to front; the always-on-top TODO layer would cover them. So every panel-hosted dialog — `TrackPrDialog`, `ConfirmDialog`, `ClosePrDialog`, `MergeDialog`, `SubmitReviewDialog` — raises its `.dialog-overlay` with `useTopLayer(ref, { anchorToParent: false })`, and `.dialog-overlay[popover]` in `pipboy.css` resets the UA popover defaults so it still covers the window. Because a popover keeps its DOM position, the dialog stays inside the panel for focus purposes. It therefore marks itself `data-focus-trap`, which the Workspace Tab handler skips, and runs its own Tab cycle. Dialogs rendered from `App` level, outside every panel, need neither.

Two properties keep it safe to retrofit onto existing menus:
- `popover="manual"` (never `"auto"`) adds no light-dismiss and no Esc handling, so each menu keeps the open/close logic it already had.
- A popover keeps its **position in the DOM** and is only *painted* elsewhere, so `wrapper.contains(event.target)` click-outside checks, event bubbling and inherited `--c-*` theme variables all keep working.

Consequences for the CSS of any menu that opts in:
- Positioning resolves against the viewport, so `top: calc(100% + 4px)` of a container no longer works. Use CSS anchor positioning — `top: calc(anchor(bottom) + 4px)`, `left: anchor(left)`, `min-width: anchor-size(width)`. The hook wires the `anchor-name` to the menu's DOM parent, so that parent must be the intended anchor. Menus positioned at the pointer pass explicit viewport coordinates inline and opt out with `anchorToParent: false`.
- The UA stylesheet styles `[popover]` with `inset: 0`, `margin: auto`, `overflow: auto`, `border`, `padding` and `color: CanvasText`. Reset each one explicitly, or the menu will stretch, lose its theme colour, or clip its own submenus.

**Menus that drop from a trigger are right-aligned to it, falling back to left-aligned.** `.dropdown--anchored` (added by `<Dropdown>` whenever `anchorToParent` is true) sets `right: anchor(right)`, as do `RestCrafterPane`'s menus and the `ReviewersMenu` popover (which calls `useTopLayer` itself). `useTopLayer` then measures the menu on open and, if its left edge is past the window's, re-aligns it with inline `left: anchor(left); right: auto`. This is deliberately not `position-try-fallbacks: flip-inline`: a fallback is only taken when it fits on *both* axes, so a menu also running off the bottom would stay cut off on the left. Every anchored menu must therefore be right-aligned in its CSS. Menus positioned at the pointer (context menus) must pass `anchorToParent={false}`; otherwise the anchored right inset combines with their inline `left` and stretches them.

Requires Chromium 114+ (Popover API) and 125+ (anchor positioning); Electron 33 ships Chromium 130.

---

## Keyboard shortcuts

| Shortcut | Action |
|---|---|
| **Ctrl+Tab** / **Ctrl+Shift+Tab** | Cycle focus between visible panel instances |
| **Tab** / **Shift+Tab** | Cycle within the focused panel (sessions: select session; terminal: shell tab) |
| **Double-click** (session in list) | Spawn Terminal + Shell + Jira + Notes panels for that session |
| **Right-click** (session in list) | Context menu: New Panel (Terminal/Shell/Jira/Notes), Rename |
| **Right-click** (PR in list, PR viewer title) | Context menu: Copy link to GitHub |
| **Ctrl+n** | New session |
| **Ctrl+f** | Search the focused PR Diff file or REST Response body; Enter / Shift+Enter navigate, Escape closes |
| **Ctrl+c** | Copy selection to clipboard (if text is selected); otherwise send SIGINT |
| **Ctrl+v** | Paste from clipboard |
| **Shift+Arrow** | Extend text selection (xterm-level) |
| **Ctrl+Shift+Left/Right** | Extend text selection by word |
| **Ctrl++** / **Ctrl+=** | Zoom in |
| **Ctrl+-** | Zoom out |
| **Ctrl+0** | Reset zoom |

### Clipboard architecture

Two selection modes coexist because the Copilot CLI uses Ink, which enables terminal mouse tracking:

- **Normal click+drag** — handled by the CLI's own Ink-based selection. The CLI copies to clipboard via `xclip` (must be installed: `sudo apt-get install xclip`). Our code does not intercept this.
- **Shift+click+drag** — bypasses mouse tracking and creates a real xterm text selection. Ctrl+C/X copies via Electron's `clipboard` module through synchronous IPC (`clipboard:write` / `clipboard:read` in `ipc/credentials.ts`, bound in `preload.ts`). `clipboard:readHtml` is the async exception: it may shell out to `wl-paste` (see the TODO list's link pasting).
- **Shift+Arrow** — keyboard selection, creates an xterm selection via `term.select()`. Same copy mechanism as Shift+click.

OSC 52 clipboard-write sequences from CLI applications are intercepted in the PTY data handler and forwarded to Electron's clipboard API.

---

## Configuration

### `workspaces.json`
Maps workspace keys to repository names and working directories, organised into named groups. On first launch, DAD copies `assets/default-workspaces.json` into `<dataDir>/workspaces.json`; existing `projects.json` files are automatically migrated. Runtime reads and writes use the dataDir copy.

```json
[
  {
    "group": "PFT BETA PROJECTS",
    "workspaces": [
      { "key": "NRPCON", "repo": "rs-consent", "workingDir": "/home/rulu/projects/rs-consent" }
    ]
  }
]
```

### `settings.json`
Application settings stored as grouped JSON. Created on first launch with auto-detected defaults. `loadSettings(dataDir)` merges missing keys from older versions.

```json
{
  "workspaces": {
    "defaultWorkingDirectoryRoot": "/home/rulu/projects"
  },
  "jira": {
    "vaultPath": "/home/rulu/.config/dad/dad/jira-context"
  },
  "notes": {
    "rootPath": "/home/rulu/.config/dad/dad/notes"
  },
  "firstLaunchComplete": true
}
```

### Data directory
Session data is stored at:
```
$XDG_CONFIG_HOME/dad/sessions.db
```
On WSLg this resolves to `~/.config/dad/dad/sessions.db`. The directory is created automatically on first launch. Besides sessions it holds the notes metadata (`notes_panels`, `notes_tabs`) and the TODO list (`todo_tasks`).

Two credential-related files live alongside it, both at mode `0600`:
```
<dataDir>/credentials.env    Nykredit credentials + retained legacy Atlassian values for rollback
<dataDir>/auth-state.json    random install key + HMACs of rejected credentials (never the credentials themselves)
```

Notes markdown files are stored under the configured notes root (`settings.json` → `notes.rootPath`, default `$XDG_CONFIG_HOME/dad/notes`):
```
<notesRoot>/global/<panelId>/<tabId>.md
<notesRoot>/sessions/<sessionId>/<tabId>.md
```

### State detection patterns
Defined in `src/main/statePoller.ts` (`detectStateFromPane()` function). Pattern strings should be confirmed empirically against the installed Copilot CLI version and updated as needed — the CLI has changed its prompt chrome before and will again. State is polled from tmux `capture-pane` output every 3 seconds.

To re-derive the patterns after a CLI upgrade, capture live panes in each state and replay them through the detector:

```bash
tmux capture-pane -p -t smith-<sessionId> | tail -6
```

`src/main/statePoller.test.ts` holds trimmed real captures for each state; update those fixtures rather than inventing synthetic panes.

---

## Prerequisites & Setup

DAD requires the following to run:

| Dependency | Purpose | Install |
|---|---|---|
| **tmux** | Session persistence — the coding agents run inside tmux and survive app restarts | `sudo apt-get install tmux` |
| **Node.js** (≥ 20) | Electron + build tooling | Via [fnm](https://github.com/Schniz/fnm) or nvm |
| **build-essential, python3** | Native module compilation (`node-pty`, `better-sqlite3`) | `sudo apt-get install build-essential python3` |
| **@github/copilot** | The Copilot CLI agent that runs inside each session | `npm install -g @github/copilot` |
| **OpenCode 2** | The default coding agent (OpenCode 1 is not supported) | `curl -fsSL https://opencode.ai/v2/install \| bash` |

### Automated setup

Run the included setup script to install everything in one go:

```bash
./setup.sh
```

It is idempotent — safe to re-run at any time.

### Startup dependency check

On launch the app validates that `tmux`, `copilot`, `gh` and OpenCode 2 are available. If any is missing, a native warning dialog is shown with install instructions and a pointer to `./setup.sh`. The app window still opens, but sessions of a missing agent cannot be created until it is installed.

OpenCode is resolved through `$SHELL -lic` with the same PATH fallback the runtime launcher uses (`readOpenCodeCliVersion` in `tmux.ts`), not through Electron's own PATH — the two can differ, and the check must find the binary sessions will actually run. A found OpenCode 1 is reported with the install command and a reminder to remove the old binary. The check is advisory: each runtime re-checks the version its running server reports.

`setup.sh` installs OpenCode 2 with the official installer when no OpenCode 2 is on PATH, names (but does not delete) any other `opencode` binary on PATH that is not version 2, and reminds the user to connect a provider with `/connect`.

---

## Running

```bash
./launch.sh
```

`launch.sh` auto-detects fnm or nvm to ensure Node is on PATH, then runs `npm start` (electron-vite dev).

Development uses `electron-vite dev` with Vite HMR for the renderer and auto-rebuild for the main process. Native modules (`better-sqlite3`, `node-pty`) are externalised and rebuilt via `postinstall`.

**The renderer dev server is pinned to port 5173 with `strictPort: true`, and must stay that way.** In dev the renderer's origin *is* the dev-server URL, and Chromium partitions `localStorage` per origin. Vite's default is to fall back to the next free port when 5173 is taken, which silently moves the app to a new origin: it then boots against an empty store, and every `localStorage`-backed preference (`dad-theme`, the CRT toggles, `dad-zoom`, `dad-active-tab`, `dad-dashboard-<tabId>`, …) reads as its default, exactly as if settings had been wiped. `strictPort` converts that into a loud `Port 5173 is already in use` and no app launch, which is the correct outcome — a busy port means a dev instance is already running, and a second one would also contend for the same SQLite database and tmux sessions.

If you hit that error, stop the running instance rather than changing the port. Production is unaffected either way: packaged builds `loadFile()` from a stable `file://` origin, which is why this only ever showed up during development. Note that `settings.json`-backed preferences (workspaces, notes root, default working directory, window bounds) live in `userData` and never reset this way — if only theme/effects/layout are gone, the origin changed.

Checks:

```bash
npm run typecheck   # tsc --noEmit
npm test            # vitest run
npm run build       # electron-vite build
```

Unit tests use **vitest** and cover pure logic only (e.g. `src/main/archivePolicy.ts`). There is no Electron/DOM test harness — keep testable logic in dependency-free modules rather than reaching for one.

To package a distributable:

```bash
npm run package
```

This runs `electron-vite build` followed by `electron-builder` to produce a `.deb` package in `dist/`.

### Releasing

```bash
npm version patch          # bumps version in package.json, creates git tag
git push --follow-tags     # triggers GitHub Actions CI
```

The `.github/workflows/release.yml` workflow builds the `.deb` and publishes it as a GitHub Release with auto-generated release notes. `electron-updater` reads `latest-linux.yml` from the release to detect new versions.

### Auto-update

On each launch (production only — skipped in dev mode), `electron-updater` checks GitHub Releases for a newer version. If found, it downloads silently in the background. Once downloaded, an `UpdateIndicator` appears in the TitleBar (left of window controls) showing "v{x.y.z} ready" with a **Restart** button. The indicator can be dismissed; it reappears on next launch. If the user never clicks Restart, the update is applied automatically when the app quits (`autoInstallOnAppQuit`).

**Privilege escalation must not go through pkexec alone.** `electron-updater`'s `LinuxUpdater` picks the first of gksudo/kdesudo/pkexec that exists and only falls back to plain `sudo` if none are present. WSLg has pkexec installed (via policykit) but runs **no polkit authentication agent**, so pkexec always exits 127 (`No authentication agent found`) and the update fails. `updater.ts` therefore checks `sudo -n true` first and, when unattended sudo works, installs the `.deb` itself (`sudo -n dpkg -i`, falling back to `sudo -n apt-get install -f -y`) before calling `app.relaunch()`. Only when unattended sudo is unavailable does it delegate to `quitAndInstall()`, which still works on a desktop session with a polkit agent.

Two invariants when touching this path:
- After installing the package ourselves, set `autoUpdater.autoInstallOnAppQuit = false` before quitting. `BaseUpdater`'s quit handler re-checks the flag at quit time, and without this it runs the installer a second time.
- Never treat `apt-get install -f -y` exiting 0 as proof of success — it exits 0 whenever nothing is broken, even if the new package was never unpacked. `installDeb()` confirms via `dpkg-query` that the installed version matches the `.deb`, otherwise the app relaunches into the old version and silently loses the update.

**Update states** (`UpdaterStatus.state`): `downloading` → `ready` → `installing` → (relaunch) or `manual`. `installing` is sent *before* the synchronous `dpkg` call, because that call freezes the main process and a user who thinks the app has hung may kill it mid-install and leave dpkg needing `dpkg --configure -a`. `manual` carries a shell-quoted `sudo dpkg -i '<file>'` command that the indicator offers to copy — it is the fallback whenever no escalation method works, and exists so a failed install can never look like a button that does nothing.

**IPC channels:** `updater:status` (main → renderer, event), `updater:install` (renderer → main, fire-and-forget).

**Files:** `src/main/updater.ts`, `src/renderer/components/UpdateIndicator.tsx` + `.css`, wired into `TitleBar.tsx`.

**Testing the updater** requires a packaged install — it is skipped in dev mode. Build a `.deb` at a version *below* the latest published release (`npm version <ver> --no-git-tag-version` then `npm run package`), install it, launch `/usr/bin/dad` with the dev env vars unset (`env -u ELECTRON_RENDERER_URL …`, otherwise the packaged app loads the Vite dev server and skips the updater entirely), then exercise the Restart button. Restore the `-dev` version afterwards.

**IPC channels:** `updater:status` (main → renderer, event), `updater:install` (renderer → main, fire-and-forget).

**Files:** `src/main/updater.ts`, `src/renderer/components/UpdateIndicator.tsx` + `.css`, wired into `TitleBar.tsx`.
