// en-US overlay for the in-app update notes (lib/whats-new.js).
//
// The Chinese list is the content source of truth and the release contract is
// pinned to it (last version == package.json, release notes must exist). This
// file only adds translations, keyed by version and item index, so the source
// list keeps its append-only order and release tests stay untouched.
//
// The host sends both languages in `whatsNew`; the client selects by locale and
// falls back to Chinese item by item. `test/whats-new-i18n.mjs` enforces that
// every version and item here has a translation with no CJK characters, so a
// newly appended release cannot ship with a missing English note.
//
// Keep Markdown (**bold**, `code`, ~/ paths) intact; only prose is translated.
export const WHATS_NEW_EN = {
  '1.3.0': [
    {
      text: 'New "Entry visibility" switch: keep just one of the floating button and the sidebar entry',
      where: '"Entry" at the top right of the panel',
    },
    {
      text: 'Fixed a DSH 0.1.6-alpha.2 issue where a typert codec contract change prevented the panel from opening at all',
    },
  ],
  '1.4.0': [
    {
      text: 'New "Import from local clients": automatically detects Claude Code, Codex, OpenCode (including .jsonc), pi, Claude Desktop, Cursor, Windsurf, VS Code, Gemini CLI, Roo Code, and cross-tool shared configs; click one to import. Read-only, and secrets from the source are never sent to the browser',
      where: 'Panel -> "Import MCP"',
    },
    {
      text: 'Fixed an import bug that could prevent the host from starting: unset `${VAR}` variables no longer evaluate to undefined (which made the whole plugin tree fail to load and the panel unopenable)',
    },
    {
      text: 'Duplicate MCP names no longer fail an entire import batch: only the conflicting entry is skipped, and the preview and results say which one (previously it could write config the host could not load, or silently drop an entry from a project file)',
      where: 'Import preview -> "Hints"',
    },
    {
      text: 'Codex http_headers / env_http_headers / bearer_token_env_var placed on a mismatched transport now produce per-entry warnings instead of being silently dropped',
    },
  ],
  '1.4.1': [
    {
      text: 'Fixed collapsed project tabs ("...N") that could not be opened or selected: the popover was rendered inside the horizontally scrolling tab strip and was clipped to zero height, making collapsed projects unclickable; it now renders outside the strip',
      where: 'Project tabs at the top of the panel',
    },
    {
      text: 'Compatibility verified through DSH `0.2.0-rc.2` (including real-device checks for panel rendering, project-scope writes, and built-in MCP installation)',
    },
  ],
  '1.4.2': [
    {
      text: 'Fixed 1.4.1\'s "visible but overflowing" collapsed-project popover: rows reused the tab chip box model (content-box plus its own padding/margin), making each row wider than the popover and pushing it past the right edge; now uses border-box',
      where: 'Project tabs at the top of the panel -> "...N"',
    },
  ],
  '1.5.0': [
    {
      text: '"Built-in MCP" became the **MCP market**: 47 services in 10 categories, each verified hands-on (the package exists and starts). Search is the primary action, with category filters, sorting, and "keyless only"; cards install directly instead of select-then-confirm',
      where: 'Market at the top of the panel',
    },
    {
      text: 'New "Security & Reverse Engineering" category: JS Hook, IDA Pro, Frida, and similar reverse-engineering / dynamic instrumentation tools used to be mixed into Developer Tools and required scrolling the whole category',
      where: 'Market -> "Security & Reverse Engineering"',
    },
    {
      text: 'Every card now states what you need up front: a key, connection details (Redis / ClickHouse HOST/PORT are not secrets), post-install parameter edits (entries with `<placeholders>`), and the free quota where applicable',
      where: 'Badges on market cards',
    },
    {
      text: 'Credentials never enter the browser: the market only carries variable names; values stay in the host configuration',
    },
    {
      text: '**One-click upgrade**: when a new version is shown at the top of the panel, click "Upgrade" to install it without running `dsh plugin update`. The official DSH pluginManager performs the upgrade (and restores config on failure); restart the host afterwards to apply it',
      where: 'Update notice at the top of the panel',
    },
    {
      text: '**Project-level MCP changes take effect immediately**: additions attach to running sessions, removals detach tools, and config edits reload connections in place, with no need to restart sessions or the host (previously you had to wait for all sessions to end and the panel showed "pending")',
      where: 'This project tab',
    },
    {
      text: 'Project connections are no longer torn down when sessions end: the last session keeps the connection for 5 minutes (`idleTimeoutMs` configurable, `0` = never reap) and the next session reuses it; new sessions see project tools on the **first turn**',
      where: 'Row status in the This project tab',
    },
    {
      text: 'Project MCPs gained a "Reconnect" button: once mcp-client exhausts reconnects it unregisters tools and stops; previously only a config reload or host restart recovered it. Now one click tears down and recreates the connection (the next session mount also rebuilds it automatically)',
      where: 'Project MCP details page',
    },
    {
      text: 'Project row status no longer compresses "is it connected" and "how many sessions use it" into one line: `Connected - no active sessions (connection kept, ready for next use)` and `Connected - N sessions active` are shown separately; the misleading "waiting for session mount" and "config pending" labels are gone',
      where: 'Secondary text on rows in the This project tab',
    },
  ],
  '1.6.0': [
    {
      text: 'Entry moved to the top-left: the sidebar global panel now includes "Skills - MCP - Experts" next to "Plugins"; click it to switch pages like switching chats instead of opening an overlay. The bottom-right floating button and sidebar-bottom entry remain and also switch pages',
      where: 'Global panel at the top of the sidebar',
    },
    {
      text: 'Unified Skill + MCP board: a new Skill category groups all local skills by source (project / user / custom / bundled with DSH) with descriptions, when-to-use guidance, invocation policy, and full instructions',
      where: 'Skill at the top of the board',
    },
    {
      text: 'Skill details can open the containing directory (read-only reveal through the host file manager); when the skill registry is absent it says so instead of failing',
      where: 'Skill details -> "Open directory" at the top right',
    },
    {
      text: 'All MCP capabilities (market, import, project scope, one-click upgrade, update notice) are unchanged; only the host location moved from an overlay to a main panel page',
    },
  ],
  '1.7.0': [
    {
      text: 'New "Tool Tailor": scans local session logs and reports per-tool calls, error rate, and last use over the past 7/30/90 days, plus an estimate of the context tokens each tool schema costs per request. Every installed MCP adds its tool descriptions to every request, so unused tools are pure context tax',
      where: 'Tool Tailor at the top of the board',
    },
    {
      text: 'Dead-tool list with one-click trimming: MCP tools with zero calls in the window are flagged, and the row can disable/enable the owning server (through the official write path, reversible at any time); tool names are annotated with their MCP server',
      where: 'Table rows on the Tool Tailor page',
    },
    {
      text: 'The ledger is read-only and contains no conversation content: it parses only tool/call and tool/result counts and pairing, never config or message bodies; multi-frame zstd logs are parsed frame by frame (a damaged frame is skipped without stopping)',
    },
  ],
  '1.8.0': [
    {
      text: 'New "WB Market": direct access to the official WorkBuddy connector market (static.workbuddy.cn, 316 connectors) and the SkillHub skill market (api.skillhub.cn, 190k+ skills) for browsing, search, details, and one-click install',
      where: 'WB Market at the top of the board',
    },
    {
      text: 'Installing a connector merges its mcpServers into the MCP config (same path as Import JSON: admission, duplicate skipping, and entry-id reservation). 74 CLI-only connectors or those needing WorkBuddy token injection are marked "display only" with the reason',
      where: 'Connector card -> "Install"',
    },
    {
      text: 'Installing a skill downloads each file, verifies sha256, and writes it under ~/.agents/skills/ (the same discovery scope as the official skill subsystem), effective immediately; installed cards show "Installed" with one-click uninstall, and reinstalling updates',
      where: 'Skill card -> "Install / Uninstall"',
    },
    {
      text: 'Connector ZIPs are cached under ~/.dsh/wb-market/ by ETag, so an unchanged upstream does not re-download 24 MB; ZIP extraction uses Node built-in zlib (no new runtime dependencies)',
    },
    {
      text: 'Market pages merged: the old "MCP market" dialog retired and the 47-item built-in MCP catalog became the third market tab, "Built-in MCP" (search / category / keyless-only, one-click install). The MCP page header is now "MCP" and its "Market" button is gone; the board "Market" tab now combines connectors, built-in MCPs, and skills',
      where: 'Market -> "Built-in MCP" tab at the top of the board',
    },
  ],
  '1.8.1': [
    {
      text: 'The Market tab now has three sub-pages (Connectors / Built-in MCP / Skills): the 47 verified built-in MCPs moved from a dialog into the market page with category and keyless-only filters; connectors (316) and skills (190k+) support search, sort, and paging, and detail dialogs show publisher verification and security scan status',
      where: 'Market at the top of the board',
    },
  ],
  '1.8.2': [
    {
      text: 'Market search box redesigned: pill shape, inset magnifier, focus highlight, and one-click clear. Fixed two skill-search defects: the "Search" button did nothing (it was type=button and did not submit the form) and typing did not apply until Enter; it now searches as you type (550ms debounce), Enter searches immediately, and clearing restores the full list',
      where: 'Search box on the Market page',
    },
  ],
  '1.9.0': [
    {
      text: 'Expert direct connect (aligned with the WorkBuddy Expert Center): the board adds an "Experts" category that reads the official WorkBuddy Expert Center distribution (429 experts / 15 industry categories, ETag-cached). "Summon" writes an agent preset into the profile patch (persona = the full expert persona; standard tools unchanged) - choose "WorkBuddy Expert - ..." when creating a session and the expert takes over; multiple experts coexist. "Return" removes the preset (hot reload, no restart)',
      where: 'Experts category at the top of the board',
    },
    {
      text: 'Summon can also install bundled skills: if the local WorkBuddy cache has the full skill tree, copy it recursively (discovered immediately by the skill registry); otherwise fall back to the single SKILL.md and say so. Skill directories use the wbexpert__ prefix and are cleaned up on return',
      where: 'Checkbox in the expert details dialog',
    },
    {
      text: 'Sidebar entry renamed "Skills - MCP - Experts"; the market no longer embeds an Experts sub-tab (Experts is now a top-level board category)',
      where: 'Sidebar bottom entry / global panel row',
    },
    {
      text: 'Composer summon menu: clicking a category opens its submenu (without navigating); clicking an entry inserts the reference at the caret, and "Manage..." sits at the bottom. Fixed field misalignment in the MCP list. Menu and submenu fade/slide in over 120ms (opacity/transform only, respects reduced-motion) to remove the flash; submenus are vertically centered on the anchor row and flip at viewport edges. Submenu order puts recently used entries first (marked "Recent", newest first) and keeps the rest in their original order. Reference semantics fixed: skills use /name slash references (actually invoke the skill instead of being treated as a file and failing with "file not found"); MCP uses the mcp__server__* tool prefix',
      where: 'Board icon at the right of the composer toolbar',
    },
    {
      text: 'Expert market gained paging (60/page, same as connectors) and fixed "missing experts": searches now match the whole library instead of being swallowed by the selected category (testing found only 1 result under a category where the full library had 42)',
      where: 'Market -> Experts (Summon) tab',
    },
    {
      text: 'Fixed Tool Tailor being completely unusable: the host method existed all along, but the Remote contract was missing on both client and host, so panel calls always returned 404. With the contract restored the ledger works immediately (tested: 11 sessions / 2,313 calls / 400ms). Board category order adjusted: Tool Tailor now sits to the right of Experts',
      where: 'Tool Tailor at the top of the board',
    },
    {
      text: 'Expert summon upgraded to WorkBuddy-style "mounting": clicking an expert in the menu mounts it to the current session (via official agentPresets.select; effective immediately in a blank session, with the expert persona taking over the whole session), and an expert chip appears above the composer (mount state plus one-click removal back to the default preset). If the session has already started, the UI clearly says it will apply to a new session',
      where: 'Composer summon menu -> Experts',
    },
  ],
  '1.9.1': [
    {
      text: 'Fixed "Mount failed: Unknown agent preset": preset rows were written as bare entries at the top level of the patch, which the host interpreted as overriding an existing row and skipped entirely (so the preset was never registered). They now use the host insert directive and old-format rows are migrated automatically - the first panel open or summon after upgrading fixes it, and existing sessions keep working',
      where: 'Composer summon menu -> Experts',
    },
    {
      text: 'Experts now work in already-started sessions: the host does not allow changing presets mid-session, so the UI offers a one-click "New session with this expert" (create a new session -> mount the expert -> jump to it) instead of a dead end',
      where: 'Summon menu -> Experts -> button below the hint',
    },
    {
      text: 'Two summon-menu UX fixes: moving the mouse over "Skills" no longer closes the menu (open/close is owned by the whole menu, and the hint area is no longer misread as "leave"); the composer no longer jitters when the hint bar makes the menu taller (the menu is a viewport overlay and no longer expands the session scroll area)',
      where: 'Board icon at the right of the composer toolbar',
    },
    {
      text: 'Safer one-click upgrade: it used to decide "is this installed from npm?" from a field the host never returned, so users with local file:/link: installs would replace their development copy with the npm package. It now asks the host for the real install source from the profile; local and unknown sources only show a hint and never write',
      where: 'Update notice at the top of the panel',
    },
  ],
  '1.9.2': [
    {
      text: 'Experts upgraded to WorkBuddy-style "mount / switch / unmount anytime": any session, including one already in progress, can mount an expert, switch by clicking another, and unmount by clicking the chip X. No more "session already started, cannot mount" dead end, and a conversation is no longer limited to one reference',
      where: 'Board icon at the right of the composer toolbar -> Experts',
    },
    {
      text: 'Switching experts clearly says "replaced the previous expert"; after cancelling you can mount another expert again. Chip state reconciles with the host when the component remounts or the session changes, so it always reflects reality (experts mounted through the preset picker or other entry points included)',
      where: 'Expert chip and hint bar in the summon menu',
    },
  ],
  '1.9.3': [
    {
      text: 'Summon submenus for Skills / MCP / Experts now show **the full list with scrolling**: six rows per screen with a themed thin scrollbar; the "Manage skills/MCP/experts..." button stays pinned at the bottom. Previously only the first six of each type were listed, so a seventh skill was simply unreachable',
      where: 'Board icon at the right of the composer toolbar',
    },
    {
      text: 'Submenus are sorted by **recent use**: what you just used moves to the top with a "Recent" marker (first six), the rest keep their original order. The recent-use pool grows from 8 to 40 entries',
      where: 'Summon menu -> Skills / MCP / Experts',
    },
    {
      text: 'Fixed "after switching experts, the session header still shows the first one": the **preset label** in the header reflects session creation and does not change when the expert changes (the host is read-only). Once an expert is mounted, that label yields to a badge showing the **currently effective** expert, updated on every switch',
      where: 'Session title bar (after mounting an expert)',
    },
    {
      text: 'Fixed the "three places disagree" expert display: the preset label, composer chip, and session header each queried state separately, so a switch only appeared after a remount. They now update in the same frame, with a 5-second reconciliation fallback (covering experts mounted through the preset picker or elsewhere)',
      where: 'Session title bar + composer expert chip',
    },
    {
      text: 'Expert mounting no longer uses the "preset channel": that path wrote a **never-updated** expert name into the session projection, the root cause of "header shows A while B is active". It now uses the session-level persona channel - mount/switch/unmount anytime, with display and effect finally in sync',
      where: 'Summon menu -> Experts',
    },
  ],
  '1.9.4': [
    {
      text: '**Team experts can now be summoned**: 53 expert teams (software development team, content factory, etc.) used to show "team type, read-only for now"; clicking "Summon team" now works. Summoning writes the lead preset and also materializes each member persona into local files (`~/.dsh/wb-market/experts/teams/<expert>/`), all removed on return',
      where: 'Experts -> any card marked "Team"',
    },
    {
      text: 'The team lead **dispatches members automatically according to the roster**: WorkBuddy team personas rely on `TeamCreate` and `Agent(name=...)`, which DSH does not have. Summoning now appends a runtime adaptation that maps both to DSH `subagent` (member personas are read and embedded into the prompt) while keeping the original rules such as "never write member output for them" and "members do not talk directly"',
      where: 'Experts -> team details dialog ("Team roster" lists each member and role)',
    },
    {
      text: 'Member personas **do not count toward the system prompt**: putting five personas into the preset would charge context for them on every request. They are written to disk and read on demand by the lead; the preset still contains only the lead persona',
      where: '- (implementation detail affecting per-turn token cost)',
    },
    {
      text: 'Fixed "Tool Tailor reports zero calls for every tool": that was a filtering illusion - the table defaulted to "dead tools only", so every count on screen was 0. It now **shows all tools with real call counts by default**, shading zero-call rows; the button becomes "Zero-call only (N)" and is opt-in, and a persistent "Showing N/M tools" readout prevents mistaking the filter for broken detection',
      where: 'Tool Tailor tab',
    },
  ],
  '1.10.0': [
    {
      text: '**The English UI actually works now**: the `t()` framework had promised since 1.9.x that "translations can be merged into the dictionary without touching call sites", but the dictionary was empty. It now contains **720 keys**, covering all 685 Chinese source strings; language falls back through `localStorage["dsh-armory.locale"]` -> `navigator.language` -> `zh-CN`, so users whose host is English get an English panel. Also fixed `fmtInt` / `fmtTax` hard-coding `en-US` thousands separators',
      where: '- (follows the host language; set dsh-armory.locale in localStorage to force English)',
    },
    {
      text: '**Fixed "I chose sidebar-only, why did the floating button come back?"**: `whatsNew.seen` used to store a bare version string, so an upgrade cleared the whole key and the entry-visibility preference with it. Both preferences are now structured (`whatsNew.state` / `updateHint.state`) with fallback to the old bare keys (no state loss on upgrade); only the "show dialog" flag resets per version',
      where: 'Update dialog + update banner in the panel header',
    },
    {
      text: '**Connection diagnostics card**: a new section in server details lists connection state (including session slots), session reuse count, idle-reap countdown, last teardown duration (red on timeout), whether config changed, and duplicate project names - data from `projectConnections`, which was registered long ago but never called by the panel. When state is not ready, the card offers "Reconnect this server". Fetched on demand, not polled, with a refresh button',
      where: 'MCP -> Project scope -> any server details',
    },
    {
      text: '**Teardown residue is now visible**: to be clear, **this plugin does not spawn any MCP child processes** (zero hits for `SIGTERM` / `SIGKILL` / `taskkill` under `lib/`), so "the plugin kills the process tree itself" is architecturally impossible; that is the host mcp-client job. This release adds local observability: teardown duration and outcome are recorded (>5s = stuck, last 64 entries, expire after 10 minutes) and exposed through the existing `projectConnections` row as a `teardown` field, **with no new RPC**; the upstream proposal written back then was a development-only internal doc and has since been removed - the conclusion stands',
      where: '- (diagnostics appear in the "Last teardown" row of the connection diagnostics card)',
    },
    {
      text: '**VS Code configs with `${input:xxx}` no longer fail as a whole**: a single interactive input reference used to reject the entire file. Now each entry degrades individually - entries whose core fields (`url` / `command` / `cwd`) contain input go to an "unsupported" group with a reason (removing them would invent a guessed value, a silent error), while input in `env.*` / `headers.*` / `args` elements only drops that item with a warning and the entry remains importable. The preview dialog groups results by "importable / unsupported"',
      where: 'MCP -> Import -> Scan sources (VS Code config)',
    },
    {
      text: '**Three Tool Tailor improvements**: (1) a "Today" time window for checking same-day effects without switching to 7 days; (2) on Node < 22.15, zstd stats are all zero and looked like "no calls"; these now render as `-` (missing data), distinct from a real 0; (3) the panel adds a "Cache: x MB / 32 entries" line with a "Clear ledger cache" button, refreshing from the returned report without another scan',
      where: 'Tool Tailor tab',
    },
    {
      text: '**Expert details no longer stop at 4,000 characters**: the truncated persona now has "Expand full text (N characters) / Collapse", with the magic number promoted to `PERSONA_PREVIEW_MAX` (both summoned and market dialogs); quickPrompts over 3 get "Show all N / Collapse"; card descriptions truncated at 48 characters now have a `title` for hover',
      where: 'Experts -> any expert details dialog',
    },
    {
      text: '**Auth badges, page jumping, and a clear read-only board**: (1) the built-in MCP catalog has long carried `auth` / `authNote` metadata; badges are now colored by type - interactive authorization (OAuth / OAuth-or-PAT) in a warning color, key-only in neutral, `none` hidden; these are display metadata only and are never written to user config. (2) all three pagers now use the same `Pager` component with first/last and page-number jump plus a persistent "Page x / y - N items" count. (3) the skill board states up front that it is read-only: the host only provides `listSkills` / `skillDetail`; edit `SKILL.md` to change content',
      where: 'MCP -> Built-in catalog / Market connectors / Market skills; Skills tab',
    },
    {
      text: '**Four general UX improvements**: (1) a light skeleton on first load (shimmer disabled under `prefers-reduced-motion`) instead of a blank half-second that looks frozen; (2) `FAB_SIZE` / `FAB_EDGE` moved before the CSS and interpolated, eliminating "change one place, forget the other"; (3) all 9 `role="dialog"` surfaces use `useFocusTrap` - focus the first interactive element, Tab cycles inside, and focus is restored on close; (4) the crash panel adds "Copy error details" (`error.stack` + componentStack + time and locale) to make reporting easier',
      where: '- (anywhere in the panel; crash panel appears on error)',
    },
    {
      text: '**Tests grew from 13 suites to 18**, locking down contracts that were "promised in comments but untested": three-way contract consistency, import-source degradation shape, bidirectional i18n dictionary diff (the gap behind Chinese leaking into English UI), persona threshold, Tailor default window, copyable crash details, and teardown residue diagnostics. Every suite includes mutation self-tests proving the assertions are not vacuously true',
      where: '- (developer view: `npm test`)',
    },
  ],
  '2.0.0': [
    {
      text: '**A third market source: the Plugins page**: a new "Plugins" page combines three sources into one searchable, filterable catalog - **Official** (components bundled with the DSH host, not separately installable), **CodeBuddy Official** (ZIP distribution), and **DSH Community** (`awesome-dsh-plugins` list via jsdelivr CDN). Installation goes through the host `pluginManager`, and **a host restart is required**; if the host does not provide `pluginManager`, it reports an explicit error instead of pretending to succeed. Entries without an npm package name or repository say "installation not supported" / "display only" rather than guessing',
      where: 'Plugins page in the panel',
    },
    {
      text: '**Connectors that need a token now prompt during install**: before installing, `${...}` placeholders in `mcpServers` are detected and a "Credentials for {connector}" dialog asks for each slot; leaving one blank means you will fill it later, and after install it notes "N placeholders left blank, kept as-is in the config". Connectors without placeholders install directly',
      where: 'MCP market -> any connector with placeholders -> Install',
    },
    {
      text: '**One-click MCP OAuth**: remote MCPs previously only honored `requestInit.headers` and had no authProvider, so OAuth setups could not be installed without hand-crafting a token. The full flow now follows RFC 9728 / 8414 / 7591 / 7636 / 8707: protected-resource and authorization-server discovery -> dynamic client registration -> PKCE(S256) -> browser authorization -> code-for-token exchange -> write into patch headers, with automatic refresh. The callback path has **three fallbacks**: local loopback (most implementations), pasting the full callback URL when the server only accepts a custom scheme, or pasting a Bearer token',
      where: 'MCP market -> connector returning 401 -> Authorize',
    },
    {
      text: '**Install-state ledger + cross-page "Installed" filter**: new `~/.dsh/armory/install-state.json` records who installed each connector / skill / plugin and from which market; the market uses it to separate "installed by this plugin" from "installed elsewhere" and supports **cross-page** filtering of installed items (skills still filter the current page only, and the UI says so). A failed registration does not fail the install; it only adds "installed, but state registration failed"',
      where: 'Filters / installed counts at the top of each market page',
    },
    {
      text: '**The skill board categorizes skills**: skills are grouped into **Programming & Development / Design & Creation / Documents & Office / Productivity & Automation / DevOps / Uncategorized**, with grid and list views and category filtering; details add the category, source directory, and file location, plus one-click "Copy SKILL.md path" and "Copy @session reference"',
      where: 'Skills tab',
    },
    {
      text: '**Community catalog opens instantly**: the last successful community index is mirrored into browser `localStorage` (7 days / 4 MB, keeping the old snapshot if quota is exceeded); the first render uses the snapshot and is silently replaced by the live result - **zero network, zero IPC**. When the source is unreachable it explicitly says "catalog cache expired, showing local cache" instead of an empty list',
      where: 'Plugins -> DSH Community',
    },
    {
      text: '**Lightweight install toast + read-only injection rules**: installs show an overlay that survives panel unmount (plain DOM, `textContent` only, no `createPortal`, top 64px); connector details parse `auth_injection_rules` from `connectors.json` and mark connectors that rely on WB account "proxy injection" - **DSH does not proxy-inject; it only parses and displays**, and the boundary is stated in both code comments and UI',
      where: 'Any install action / MCP -> Connector details',
    },
    {
      text: '**Multi-market registry**: market sources are no longer hard-coded; they live in `~/.dsh/armory/marketplaces.json` (falls back to built-in defaults if missing or corrupt, written on first read) and can be added, edited, or removed; writes use staging + rename for atomic replacement',
      where: '- (`~/.dsh/armory/marketplaces.json`)',
    },
  ],
  '2.1.0': [
    {
      text: '**Community plugins now show READMEs**: clicking any card in DSH Community fetches that repository README and renders it as readable content (headings, paragraphs, lists, code blocks, tables, quotes) without leaving the app. Fetched once on demand (20s timeout / 160k character cap) and cached to disk by "repository or npm package name" for 7 days, so reopening is instant and works offline. Images use a read-only proxy to bypass hotlink protection; the renderer is custom and **never touches `dangerouslySetInnerHTML`**, and pseudo-protocol links such as `javascript:` degrade to plain text',
      where: 'Plugins -> DSH Community -> any card',
    },
    {
      text: '**Community catalog no longer gets stuck on an old snapshot**: the first render uses the localStorage snapshot (zero network, zero IPC), but the live catalog result must replace it. Previously the live result was dropped once the snapshot rendered, so the catalog stayed stale; now both paths feed the same state, giving instant open and fresh data',
      where: 'Plugins -> DSH Community',
    },
    {
      text: '**Fixed "update probe failed"**: the probe used to query only the primary source, so machines where the primary source was down but the catalog loaded from a backup saw repeated probe failures. The probe now follows the same source chain as the catalog - first ask which source the cache actually came from (ETags are comparable only from the same source), then fall back through the others; the first source that returns an ETag wins, and only total failure reports `probe-failed`',
      where: 'Plugins -> DSH Community -> Check for updates',
    },
  ],
  '2.2.0': [
    {
      text: '**Custom suites**: package frequently used skills into a suite; one click in the summon menu expands it into multiple `/name` references in your draft in member order. Create and edit under "Suites" in the Skill board toolbar: click + or drag skills in, reorder by dragging, and confirm deletion in place; saving replaces the whole collection and writes `~/.dsh/armory/suites.json` (staging + rename atomic write). Limits: 100 suites / 40 members each',
      where: 'Skills -> "Suites"; composer summon menu -> Skills -> suite group',
    },
    {
      text: '**Uninstall skills from the board**: skills in user-level or project-level directories can be uninstalled from details (in-place confirmation; permanent deletion, not Trash); skills bundled with DSH, runtime-registered, or in custom directories remain read-only. Uninstall uses this plugin `removeSkill` with source allow-listing, root containment, and symlink-only-link deletion checks',
      where: 'Skills -> any local skill -> Details',
    },
    {
      text: '**Instant refresh after install / uninstall**: after installing or uninstalling a skill in the market, the top **Skill** count badge and the skill board list update immediately without switching pages or reopening the panel; async refreshes carry sequence guards so rapid clicks cannot be rolled back by a stale response',
      where: 'Market <-> Skills',
    },
    {
      text: '**Tool Tailor gains a time dimension**: samples the tool list **actually sent** in `request/header` per day, computes the real wire tax, and reports "how many times the list changed in the window" and "last change time"; when it differs from the registry snapshot it says whether the change is "not taking effect" or "more tools are sent than registered". If local logs span less than the selected window or calls lack timestamps, the note says so',
      where: 'Tool Tailor -> tax trend below the metric cards',
    },
    {
      text: '**SkillHub "downloads" sorting no longer hangs**: upstream `sortBy=downloads` now accepts the request but never responds, so the plugin no longer sends it and instead sorts the current page locally by downloads; other sorts still go remote. Requests are abandoned after 15 seconds and Node English timeout is replaced with a clear message',
      where: 'Market -> Skills -> Sort',
    },
    {
      text: 'Tool Tailor ledger cache row is now read-only: removed the "Clear cache" button (testing showed it reclaimed no space, fixed nothing, and stayed at "Clearing cache..." forever)',
      where: 'Tool Tailor -> Ledger info',
    },
  ],
  '2.2.1': [
    {
      text: '**The UI now truly follows DSH**: switching the host to English under Settings -> General -> Language updates the sidebar entry, the five tabs, toolbar, forms, dialogs and update notices immediately - no restart, and no dependency on the OS locale. Precedence is explicit override -> host -> browser -> Chinese; locales such as `ja` / `de` / `fr` fall back to English until a translation exists, instead of showing Chinese to people who cannot read it',
      where: 'DSH Settings -> General -> Language',
    },
    {
      text: 'Release notes and the built-in MCP catalog are translated too: 20 versions / 84 update items, plus 47 built-in services and 10 categories. Missing translations fall back field by field to Chinese - never empty strings or `undefined`',
      where: 'Update notice modal / Market -> Built-in MCPs',
    },
    {
      text: "Third-party content (connectors, skills, expert descriptions and community READMEs) stays in the publisher's original language - that is data, not UI copy",
    },
  ],
  '2.3.0': [
    {
      text: '**Skill ledger**: the Tool Tailor now parses the skill name from `skill` calls in the same log scan, tracks calls / errors / last use per skill, and adds zero-call rows for registered skills that were never invoked - see at a glance which skills are registered but unused',
      where: 'Tool Tailor -> below the tool table -> "Skills (skill tool)"',
    },
    {
      text: 'Calls whose arguments carry no skill name are counted separately instead of being dropped; when the registry is unavailable, the panel lists only skills seen in logs instead of faking a zero',
      where: 'Tool Tailor -> note under the skill table',
    },
  ],
  '2.3.1': [
    {
      text: '**Fixed two dead ends in the market caches; offline degradation now keeps its promise**: with a corrupted or cleaned local cache and an unchanged upstream, the expert catalog and connector market crashed on an empty 304 response and failed on every call; offline, a perfectly good disk cache was thrown away and the panel went empty. Both cases now degrade correctly: a broken cache triggers a full re-download without the stale ETag, and a network outage keeps serving the disk cache (loadedFrom=disk)',
      where: 'Market / Experts',
    },
    {
      text: '**Network data is validated before it is written**: catalog / ZIP responses must pass a structure check first (a missing experts array or a corrupt ZIP directory counts as a download failure), so a proxy interstitial that parses as JSON can no longer overwrite a good cache; writes go through a unique temp file + rename, so an interrupted run never leaves a truncated cache body',
      where: 'Market / Experts',
    },
    {
      text: '**Expert persona path now follows the marketplace manifest**: the manifest-provided promptFile was dropped during projection, so experts whose plugin.json could not be fetched failed with "no persona file path" or installed the wrong persona file; the authoritative path takes effect directly now',
      where: 'Experts -> Detail / Summon',
    },
    {
      text: '**Fixed a write race in local caches**: the multi-market registry, custom suites, install state, community meta and npm downloads now write through a unique temp file, so concurrently returning detail cards no longer trample each other into corrupt files - the worst case previously lost user-defined marketplace entries',
      where: 'Global panel',
    },
    {
      text: 'Awesome cold start no longer discards data fetched from source 2 when source 1 fails; removed 19 one-off developer patch scripts and two dead exports',
    },
  ],
  '2.3.2': [
    {
      text: '**Fixed a whole-panel crash when installing an OAuth connector (Minified React error #62)**: a warning line in the authorization dialog passed its style as a string, so the moment the dialog rendered after the browser failed to open, the error boundary replaced the entire panel. The dialog now renders properly, the client immediately retries opening the browser, and the authorize link with a "reopen browser" button remains as the fallback; the same latent bug in the expert detail dialog is fixed too',
      where: 'Market -> install a connector that needs authorization',
    },
  ],
  '2.4.0': [
    {
      text: '**Every Skill card now shows its install time**: "Added 3 h ago / Added 2026-09-01" sits right on the card (green highlight within 7 days). The install ledger\'s first-install time takes priority, falling back to the directory\'s creation time — the card you just installed is obvious at a glance; the detail panel gains an "Install time" row too',
      where: 'Skill board / Market -> skills',
    },
    {
      text: '**New "Recently installed" filter**: a flat timeline sorted by install time, newest first, with a green highlight within 7 days. Categories are keyword guesses and not always right — the timeline fills that navigation gap; search, source and category filters keep working on top',
      where: 'Skill board -> filter bar',
    },
    {
      text: '**Market-name correspondence**: when a skill\'s board name (the name field in SKILL.md) differs from its market name, the card shows a "From market: …" badge and the detail panel gains a "Market name" row — no more "I installed X from the market but can\'t find X on the board"; matching names stay badge-free to avoid noise',
      where: 'Skill board / Market -> skills',
    },
    {
      text: '**Install-time lookup now uses a host-built name map (skillInstallInfo)**: the host scans the standard skill roots, reads the name field from each SKILL.md header and returns the map keyed by name — no longer depending on the path column that the registry rows may omit entirely (hit in practice: path-based lookups silently returned nothing); when the API is unavailable the board says so and asks for a restart instead of staying silent',
      where: 'Skill board',
    },
  ],
  '2.4.1': [
    {
      text: '**Skill details no longer go blank and titles no longer fall back to the slug**: SkillHub\'s detail endpoint keeps the name and summary under the `skill` object (`displayName` / `summary_zh`), while the old mapping only read the root level — the title became the slug and the summary was empty. It now falls back `summary_zh -> summary -> legacy fields` and merges the list item\'s existing name, summary and created time into the detail; empty strings from the response no longer overwrite what is already on screen, and the list summary stays visible while the detail loads (issue #4)',
      where: 'Market -> Skills -> detail',
    },
    {
      text: '**"Source homepage" now opens a readable page**: upstream `homepage` is actually the `api.skillhub.cn` JSON endpoint (405 in a browser). It is now rewritten to the public `https://skillhub.cn/<namespace>/<slug>` page, with a second guard at render time so the API host is never handed to the browser (issue #4)',
      where: 'Market -> Skills -> Source homepage',
    },
    {
      text: '**The floating button can be hidden and steps aside on the board**: right-click (or a 0.5 s long-press on touch) opens a Hide action with a hint on how to bring it back from the top-left entry or the "Entries" menu; a new "panel + sidebar entry" mode keeps at least two entry points. The button hides automatically while the board occupies the center panel and returns when you go back to the conversation (issue #4)',
      where: 'Floating button / Panel -> Entries',
    },
  ],
  '2.4.2': [
    {
      text: '**Documentation release**: the README (Chinese and English) now matches what actually ships — the three entry seats with six modes, hiding the floating button by right-click or long-press, how it steps aside while the board occupies the centre column, and the 2.4.1 SkillHub detail fixes. Runtime code is identical to 2.4.1; nothing changes in behaviour',
      where: 'Project README',
    },
    {
      text: '**A new FAQ entry**: if the detail dialog is still blank after upgrading, confirm the installed package version and then quit DSH completely and start it again — the market field mapping lives in host-side modules loaded once at process start, so reloading the panel is not enough',
      where: 'README -> FAQ',
    },
  ],
  '2.4.3': [
    {
      text: '**Summoning an expert is no longer blocked by an upstream 404**: the persona now comes from "local WorkBuddy cache first, public distribution URL second". Roughly four in ten experts in the upstream directory (185 of 429) have no publicly distributed persona file at all, which used to fail with "failed to fetch persona" every time; now, as long as your local WorkBuddy has used that expert, its detail opens and it can be summoned (issue #5)',
      where: 'Experts -> Detail / Summon',
    },
    {
      text: '**An expert whose original persona is unavailable is still always usable**: when all three proper sources (local override, local WorkBuddy cache, public distribution) are empty, a **stand-in persona** is built from the public description, tags and sample prompts of the expert center. Its first paragraph states that this is not the original text and gives the path where the original belongs, so the expert can be viewed and summoned normally instead of turning into a dead 404. 185 of the 429 upstream experts fall into this case (issue #5)',
      where: 'Experts -> Detail / Summon',
    },
    {
      text: '**New local override**: `~/.dsh/wb-market/experts/overrides/<plugin>.md` has the highest priority — drop the original persona there (copied from another machine, exported from WorkBuddy, or written yourself) and it is used automatically, with the detail source labelled "local override"; delete the file to fall back to cache, distribution or the stand-in. The plugin name is sanitised, so no name can climb out of the directory (issue #5)',
      where: 'Experts -> Detail',
    },
    {
      text: '**Two README updates (Chinese and English)**: the experts section now states the resolution order (local override, WorkBuddy cache, public distribution, stand-in) and how the stand-in is labelled, and the FAQ gains "what does it mean when the detail says this is not the original text", with the path to restore the original; the FAQ correction left over from the previous release is in the npm package this time too',
      where: 'README -> Experts / FAQ',
    },
  ],
  '2.4.4': [
    {
      text: '**A new Community MCP source on the Connectors tab**: reads the official MCP Registry directly and needs no WorkBuddy account; search by name or description, cursor pagination, an "only directly runnable (npx / uvx)" filter, details with the exact command, args and environment variables, and "Add MCP" only prefills the form — nothing is written until you confirm. Community entries are not reviewed by the Armory, and a permanent notice asks you to verify the command and environment variables yourself',
      where: 'Market -> Connectors -> Source switch',
    },
    {
      text: '**Disable or release a skill from the Tool Tailor skill ledger**: the inline Disable button writes the official `disable-model-invocation` flag into SKILL.md, so the model no longer loads that skill or pays its context tax, while manual `/` references keep working; Release removes the flag. Only user-level and project-level `.agents/skills` and `.dsh/skills` are accepted, after a source allowlist, strict root containment and a realpath check',
      where: 'Tool Tailor -> Skills (skill tool)',
    },
    {
      text: '**Connector cards now say whether the connector is actually connected**: an installed connector with zero tools is labelled "not connected" or "needs authorization" (401/403 failures that reconnecting cannot fix), with Reconnect or Re-authorize offered right there. Details show the authorization expiry; when the server issued a refresh_token, Refresh authorization renews it and writes the new credential back to the config, falling back to browser authorization if that fails. CLI-based connectors also get a local-dependency check',
      where: 'Market -> Connectors',
    },
    {
      text: '**Your expert choice is remembered per session**: an attached expert is recorded in `~/.dsh/wb-market/experts/session-persona.json` (only which session has which expert), so switching sessions, restarting the host, or an agent rebuild after context compaction brings it back automatically; only the × button cancels it for good. Stand-in personas are never persisted, so generated text is not remembered as the original',
      where: 'Summon menu -> Experts / session header badge',
    },
    {
      text: '**Two lifecycle fixes**: a project `.dsh/mcp.json` added while a session is already open is registered and reconciled immediately, with no need to start a new session (issue #6); on a headless host with no `xdg-open`, clicking Authorize no longer takes the host process down with it (issue #7)',
      where: 'Project MCP / Connector authorization',
    },
    {
      text: '**Security hardening and a faster market**: external links are https-only (http only for loopback), skill paths are trusted only from the host registry, community repository links filter out pseudo-protocols, and skill-disable writes are pinned to the four skills roots; the host market modules load on demand, the first paint prefetches only the current tab, snapshots are written on an idle frame after a signature comparison, the skill list uses stale-while-revalidate, and hovering a card prefetches its details — switching tabs no longer reparses and rewrites the whole directory',
      where: 'Market / Security',
    },
  ],
  '2.4.5': [
    {
      text: '**The Community MCP badge now shows the size of the whole catalog, and stays on screen**: it used to show how many rows this query had read, which reads as "this is all there is". The official Registry returns no total, so the panel counts the catalog page by page in the background (up to 12 pages per session, progress kept locally so the next visit resumes): an exact number once the crawl finishes, a "N+" lower bound while it is still running, and "..." before counting starts — the badge never disappears again. The tooltip says which of the two you are looking at, and the toolbar keeps showing the rows read by the current query',
      where: 'Market -> Connectors -> Community MCP',
    },
    {
      text: '**MCP servers added from the market or the community now start on Windows**: the host spawns stdio servers without a shell, but `npx` / `npm` on Windows are `.cmd` wrappers, so a bare spawn dies with `ENOENT` in milliseconds and the panel is left with "Connection closed" until the reconnect budget runs out. The single write boundary now rewrites a bare `npx` / `npm` into the absolute `node.exe` on this machine plus the CLI entry script, and injects a writable npm cache directory (an existing `npm_config_cache` setting is never overwritten, in any casing). Non-Windows, absolute paths, `uvx`, `${VAR}` and `!!js` are passed through untouched, saving twice is idempotent, and every rewrite is reported in the install notice. Know the trade-off: the rewritten command is specific to this machine, so moving the config to another machine means adding the connector again',
      where: 'Market -> Connectors -> Add MCP',
    },
    {
      text: '**Community cards now mark what you already added**: the list name carries a collision suffix (installing a second entry with the same id shows up as `xxx-2`), so comparing it against the installed command never matched — the badge stayed dark, the button stayed enabled, and clicking again silently created a duplicate. The comparison now uses the name with the suffix removed',
      where: 'Market -> Connectors -> Community MCP',
    },
    {
      text: '**Lightweight feedback when installing or reconnecting, and the dark-blue notice is finally readable**: adding or reconnecting a community MCP opens a small loading toast, and progress and result now travel through the same path. The old notice paired dark text with a deep blue background at a measured 1.49:1 contrast (WCAG AA asks 4.5:1 for body text); it is now 11.6:1 on light and 16.1:1 on dark, with both palettes carried by the overlay itself instead of drifting with the host background',
      where: 'Market -> Connectors / Skills',
    },
  ],
  '2.4.6': [
    {
      text: '**The skill board now switches by workspace (issue #8)**: a new Global / workspaces segmented control at the top reads project-level skills from the workspace\'s `.agents/skills` and `.dsh/skills` directories. The choice is stored in the link (`skillws`), so refresh and shared links return to it. Before this, the board only scanned user-level and bundled directories and showed no project-level skill at all',
      where: 'Skill -> scope row at the top',
    },
    {
      text: '**Project scope now lists only the project\'s own skills**: switching to a workspace no longer mixes in user-level or bundled skills; if the project has none, the board shows an empty state explaining where to put them. Switch back to Global to see user-level and bundled skills',
      where: 'Skill -> workspace tabs',
    },
    {
      text: '**Fixed scope tabs that stayed collapsed**: with many workspaces the tabs collapse into "Global …N"; once collapsed they used to stay that way even on a wide panel. The visible set is now recomputed from the available width, and "…" opens the rest',
      where: 'Skill -> scope row at the top',
    },
  ],
  '2.4.7': [
    {
      text: '**A fourth summon-menu category: This project**: without opening the board\'s project tab, the composer\'s summon menu now lists the current project\'s own skills and MCP servers — a Skills group, a separator, then an MCP group, with the count on the right being the sum of both. An empty state appears when the project has none. Project skills are narrowed to project-root sources and project MCP servers drop disabled or project-excluded entries, matching the board. The host gains a read-only `wbSessionWorkspace` RPC that resolves the project root from the session cwd; a render crash caused by declaring `sessionId` after its dependency arrays is also fixed (the summon button used to disappear entirely)',
      where: 'Composer -> Summon menu -> This project',
    },
    {
      text: '**Token-based connectors now tell you where to get the credential**: details and the token dialog add a Get credentials entry point — first auto-extracted from the bundled `SKILL.md` auth section (console / `api-keys` URLs), then inferred from the MCP endpoint domain, and finally a search fallback. Only public https links are shown; URLs are never guessed and no value is filled in on your behalf. Previously the UI only said a token was required, leaving you to find the application page yourself',
      where: 'Market -> Connectors -> Details / Token',
    },
    {
      text: '**The tail of the expert category strip is reachable again**: the 16 categories stay on one line, but the scrollbar itself is hidden, so mouse users could not see the trailing Legal & Security / Industry Advisor / Global Growth / Tencent categories. Both sides now carry persistent arrows, a vertical wheel over the strip scrolls horizontally, and the selected category scrolls into view — any of the three reaches the rest. The arrows keep a fixed position, so their appearance no longer squeezes the available chip width back and forth',
      where: 'Market -> Experts -> category strip',
    },
  ],
  '2.4.8': [
    {
      text: '**The skill and connector markets now follow your UI language (issue #9)**: lists and details carry both Chinese and English fields, and the English UI prefers English. When SkillHub provides only a Chinese description, the panel shows a neutral placeholder instead of quietly dropping Chinese text into an English interface. Skill titles fall back to a readable name generated from the Latin slug (`find-skills` becomes `Find Skills`) when upstream has no English name; connector titles prefer `name_en`',
      where: 'Market -> Skills / Connectors',
    },
    {
      text: '**Fixed empty summaries when only English exists, and English examples being shadowed by Chinese**: a missing Chinese description now falls back to English; English examples take precedence over Chinese ones; and in the English UI a connector with no English examples hides that section rather than mixing Chinese into it',
      where: 'Market -> Skills / Connectors -> Details',
    },
  ],
  '2.4.9': [
    {
      text: '**Legacy MCP entries are no longer stuck in "connection failed, try reconnecting"**: bare `npx` / `npm` entries left over from earlier Windows setups are now flagged as "launch command needs repair" on both the list badge and the server detail. Re-saving or re-adding repoints the command to this machine `node.exe` plus the real entry script, and says what changed. Cases we cannot fix silently - no Node found on this machine, npm cache directory not writable - now come back with the reason attached to the save result instead of a bare failure',
      where: 'MCP -> list / server detail',
    },
    {
      text: '**Shared project config is no longer written dirty**: reading a project `.dsh/mcp.json` no longer applies machine-specific path rewriting, so saving anything else in that project never bakes one person absolute Node path and private npm cache directory into a file that belongs in version control. Opening the project on another machine no longer starts broken',
      where: 'MCP -> project scope',
    },
    {
      text: '**Secret defaults from community entries are no longer pre-filled**: registry environment-variable defaults are only shown and pre-filled for non-secret fields. A secret field just says the registry provided a default - the value is neither displayed nor carried into the draft that "Add MCP" writes to your machine (the upstream registry really does contain entries that ship a usable token as an example value)',
      where: 'Market -> community MCP -> Add MCP',
    },
    {
      text: '**When the authorization page cannot be opened, you are told why**: a disallowed link scheme, no usable browser opener on this machine, or an empty authorization link each get an actionable sentence plus the copy-the-link fallback. The "Reopen browser" button no longer silently swallows the result',
      where: 'Market -> connectors -> authorization',
    },
    {
      text: '**Disabling a skill can no longer corrupt its file**: a `SKILL.md` whose frontmatter is a flow-style block is refused rather than appended into, and before anything reaches disk the rewritten frontmatter is parsed again and the target key is verified - if it does not match, the write is abandoned. Files like that exist in the upstream directory; this is not a synthetic edge case',
      where: 'Skill board -> disable / release',
    },
    {
      text: '**Session experts and the "This project" menu are more accurate**: sticky session choices now evict by recent use and never strip a persona from a session that is still running; runtime records for finished sessions are cleaned up on attach instead of pinning the whole agent scope in memory; and the "This project" quick menu no longer hides a working project MCP entry just because a global entry with the same name is excluded',
      where: 'Experts -> session expert / input box quick menu',
    },
    {
      text: '**Market stability**: when the background count of community entries stops on a failure, the badge now says it was interrupted and will resume next time instead of promising work that is not happening; and the connector catalog package limit moved from 64 MiB to 128 MiB - the upstream package already measures 54 MiB and grows weekly, so crossing the old cap blanked the whole connectors page behind what looked like a download error',
      where: 'Market -> connectors',
    },
  ],
  '2.4.10': [
    {
      text: '**The summon menu no longer jumps to the screen edge**: the first-level menu is centered on the summon icon and clamped inside the viewport. It re-measures when the menu grows (recent items / project skills arrive) or the window resizes, instead of using only the first frame width. DSH 0.2.2 wraps the conversation column in a transform, which used to push the menu about 279px to the right; this release also fixes that coordinate system',
      where: 'Summon button at the right of the input box',
    },
    {
      text: '**The summon menu no longer disappears on click**: when a roster description was not a string (localized object or array), the old render-time exception unmounted the whole entry. All roster text is now normalized to strings before it reaches the UI, so one malformed row can no longer take down the menu',
      where: 'Summon button at the right of the input box / Skill board',
    },
    {
      text: 'Compatibility verified on DSH `0.2.2-rc.1`: the panel, summon menu, and Skill board were tested on the upgraded host. No RPC contract changes in this release',
    },
  ],
  '2.5.0': [
    {
      text: '**Favorites on the Skill board**: the grid card (top right), list row (right) and detail header share one star. Favorites are stored in `~/.dsh/armory/skill-favorites.json`, capped at 20 with the most recent first; the oldest is evicted when the cap is crossed. Uninstalling a skill keeps its favorite. On an old host that has not restarted, the stars are hidden instead of showing buttons that cannot work',
      where: 'Skill board',
    },
    {
      text: '**Search and a third-level favorites panel in the skill submenu**: the search box stays at the top and filters by name / description as you type. The favorites row below it opens a 196px panel sorted by most recently favorited, six rows per page, flipping left or clamping to the viewport edge when the right side is tight. Clicking an entry inserts its `/name` and closes the menu, just like a normal skill row',
      where: 'Summon button at the right of the input box -> Skills',
    },
    {
      text: '**The "Recent" badge is gone while recent-first ordering stays**: recently used skills still move to the top, but no longer carry a per-row label. The skill submenu is 216px wide with a 280px height budget, so the search box, favorites row, six-row list and both management buttons fit together in a 737px-high window',
      where: 'Summon button at the right of the input box -> Skills / Skill board',
    },
  ],
  '2.5.1': [
    {
      text: '**Right-click a skill row to favorite it**: right-click any skill in the summon menu to add or remove it from favorites; the "This project" submenu works the same way. Favorited rows show a filled star and the count updates, so there is no need to go back to the Skill board',
      where: 'Summon button at the right of the input box -> Skills / This project',
    },
  ],
  '2.5.2': [
    {
      text: '**The Skill board can now toggle skills directly**: turn model invocation off or on from the grid card, the list row, or the detail panel. User-level and project-level skills are both supported; project scope writes to that project\'s own `SKILL.md`. Disabling only stops automatic model loading — manual `/reference` still works and no files are deleted. A "Disabled" filter is now in the filter bar',
      where: 'Skill board -> card / list / detail',
    },
    {
      text: '**Linked skills warn about the shared source first**: when a skill directory points to a shared location (for example `.dsh/skills` linked to a central skill store), the detail panel says the switch rewrites the source file and affects other agents that share it, preventing accidental cross-agent changes',
      where: 'Skill board -> detail -> Model invocation',
    },
    {
      text: 'Corrected the actual location of "Disable / release" in the v2.4.9 notes: it lives in Tool Tailor\'s skill ledger, not the Skill board',
      where: 'Tool Tailor -> Skills (skill tool)',
    },
  ],
  '2.5.3': [
    {
      text: '**Fixed linked skills failing to toggle**: the host registry returns the realpath of the link target, which 2.5.2 misread as outside the skills root. The plugin now maps it back to the direct entry inside the root, so linked skills can be disabled/enabled while the link itself stays intact. Ancestor-directory links are still rejected; the write surface is not widened. The shared-source warning in the detail panel now appears as intended',
      where: 'Skill board -> card / list / detail',
    },
    {
      text: '**Also fixed uninstalling linked skills**: the same realpath lookup finds the in-root link and removes only the link, leaving the shared directory and its SKILL.md untouched',
      where: 'Skill board -> detail -> Uninstall',
    },
  ],
  '2.5.4': [
    {
      text: '**Fixed the whole board flashing when toggling a skill**: the busy lock is now tracked per skill instead of one global string, so only the switch being written enters the busy state. The busy state no longer changes opacity and keeps a progress cursor; all other switches stay untouched',
      where: 'Skill board -> card / list / detail',
    },
  ],
  '2.5.5': [
    {
      text: '**Local experts now appear in the expert market**: armory reads WorkBuddy\'s `my-experts` directory automatically. Local experts are listed first with a "Local ·" tag, and you can view their persona, folder and summon them. A local expert and a marketplace expert with the same name can coexist. If the marketplace catalog is unreachable, the local half still works',
      where: 'Expert market -> list / detail',
    },
    {
      text: '**Fixed the page jumping when the summon menu opens**: the menu now renders at the top level of the page, so it no longer contributes to the conversation scroll area. The first open also skips the three skeleton rows. Submenus can no longer be clipped by the menu border',
      where: 'Summon menu on the right of the composer',
    },
    {
      text: '**Fixed MCP detail failing to render (React #31)**: `!!js` expressions injected by external plugins are unevaluated objects in the loader; they are now converted to text before reaching the panel. List search and edit prefill no longer treat objects as strings',
      where: 'MCP panel -> detail / search / edit',
    },
    {
      text: '**Coexists with the official MCP manager**: since DSH `0.2.2-rc.2`, the bundled mcp-manager claims the `mcpManager` service name. armory now registers as `armoryMcp`; the panel API and call sites are unchanged, and both plugins can be enabled together',
      where: 'Plugin enable list in settings',
    },
    {
      text: '**Clearer wording on the Skill board**: the enable switch changed from "Model invocation: on / off" to "Invocation: automatic / manual only". Description fields are normalized so a localized object from the host can no longer make the whole board fail to load',
      where: 'Skill board -> card / list / detail',
    },
  ],
  '2.5.6': [
    {
      text: '**Fixed every tool call timing out instantly after setting a huge timeout**: values above 2147483647 ms (~24.8 days) are clamped to 1 ms by the system timer, so every tool call failed immediately. Saving now rejects out-of-range values with a clear reason, and 0 means never time out. Re-save any entry previously stored with an oversized value',
      where: 'MCP panel -> add / edit -> tool call timeout',
    },
  ],
  '2.5.7': [
    {
      text: '**Fixed marketplace skills that showed as installed but never worked**: some skill packages use manifest names the host cannot recognize (CJK, uppercase, underscores, spaces), so DSH silently dropped them after install. The installer now normalizes the name and keeps the original for display; malformed packages are rejected with a clear error instead of a false success; and if the host has not picked a skill up yet, you get a restart hint',
      where: 'Marketplace -> skills -> install',
    },
  ],
  '2.5.8': [
    {
      text: '**MCP servers managed by the official mcp-manager now appear in the panel**: the list, connection state, tool counts and tool ledger include them. Managed rows carry a "Managed" badge; edit, reconnect and remove from Settings -> MCP servers',
      where: 'MCP panel / Tool tailor',
    },
    {
      text: '**The entry is fixed to the top-left panel**: the "Entries" selector in the panel header is gone, and old preferences fall back to the default, so there is no more state where only the floating button exists and the panel cannot be found',
      where: 'Panel header / Sidebar',
    },
    {
      text: '**Safer marketplace actions**: uninstalling asks for confirmation; failed paging or searches no longer show the previous batch; install/uninstall and summon/dismiss errors are shown inside the current dialog',
      where: 'Marketplace -> skills / experts',
    },
    {
      text: '**Failure notices no longer disappear by themselves**: failed install and MCP tasks stay until you copy the reason or close them; success notices still fade after 4.2 seconds',
      where: 'Top task notice',
    },
    {
      text: '**Shared skill toggles explain the impact first**: the first change to a shared source warns that other agents using it are affected; normal skills still toggle in one click. The Skill board label "disabled" is now "manual only"',
      where: 'Skill board / skill details',
    },
  ],
  '2.5.10': [
    {
      text: '**Fixed "enabled but failed immediately" on newer DSH hosts**: DSH 0.2.3-alpha.2 and later bundle a plugin framework that removed the legacy root-context accessor, so this plugin threw during startup — the enable action reported success, but neither the panel nor the MCP services appeared, and downgrading to 2.5.7 / 2.5.8 did not help. Both old and new hosts now work, with no behaviour change on older hosts',
    },
  ],
  '2.5.11': [
    {
      text: '**Corrected the dependency declaration used at install time**: the previously declared plugin-framework version range was too narrow, so installing this plugin on newer DSH hosts made npm report `ERESOLVE` / `Could not resolve dependency` and rewrite the dependency tree on its own, possibly pulling in a second copy of the framework. The range now covers every host version since DSH `0.1.2`',
    },
  ],
  '2.5.12': [
    {
      text: '**Enumerated the plugin loader range against real host versions**: the previous release fixed the plugin framework, but the loader was declared just as narrowly, so npm still reported `ERESOLVE` for it on the newest DSH hosts. Both now line up with the versions hosts actually ship, and npm no longer flags the runtime dependencies as mismatched',
    },
  ],
  '2.5.13': [
    {
      text: '**Fixed "Source homepage" opening a Page not found**: the previous release built the SkillHub public page as `skillhub.cn/<publisher>/<skill>`, dropping the `/skills` segment. The site is a single-page app, so that URL still returns 200 — just an empty shell that the frontend renders as Page not found. It looked like the whole site was down, but the link was simply malformed. URLs now use `skillhub.cn/skills/<publisher>/<skill>`, and the renderer rejects any leftover `/skills`-less form, so old cached values cannot reach the browser either (issue #30 / #28)',
      where: 'Market → Skill → Source homepage',
    },
  ],
  '2.5.14': [
    {
      text: '**The composer quick menu (Skills / MCP / Experts) no longer vanishes under the cursor**: the menu opens on click, but closing was tied to "pointer left the icon 180ms ago" — and a 6px gap sits between the icon and the menu. If a single enter event is missed while the pointer crosses that gap, the menu closes before you can click anything (issue #31: "it disappears as soon as the mouse leaves the icon, and I cannot click the popup"). It now stays open until you click the icon again, click outside, press Esc, pick an item, or scroll the page; hovering only expands the second-level submenu',
      where: 'Composer, bottom-right board icon',
    },
  ],
  '2.5.15': [
    {
      text: '**"Most downloads" in the skill market is a real global ranking again**: back in October the upstream `sortBy=downloads` accepted the request but never answered (it hung until timeout), so that option was treated as retired and downgraded to "sort this page only" — paging gave you a different local ranking of another 20 entries instead of rank #21, which lost the leaderboard meaning entirely (issue #32). Upstream recovered long ago: all four sorts (downloads / installs / stars / score) now use the upstream global order, the "(this page)" suffix is gone from the dropdown, and if upstream ever regresses the panel falls back to a page sort instead of trading a 15-second timeout for a blank list',
      where: 'Market → Skills → Sort',
    },
  ],
  '2.5.16': [
    {
      text: '**The MCP panel is no longer blank on DSH 0.2.3-alpha.3**: the new host removed `ctx.tools.schemas()`, and the old code threw a `TypeError` **before** it assembled the server list — so `list` / `status` / `tools` all failed together and the panel rendered as "no MCP servers yet", hiding your connections and blocking installs (issue #33). Tool reads now go through one compatibility layer: `getAll(scope)` on new hosts, `schemas(scope)` on old ones, degrading to an empty list with the reason recorded instead of taking the whole list down. New hosts return full definitions carrying `execute` and friends, so they are projected down to the model-facing `name/description/parameters/deferLoading` before the change fingerprint is computed — otherwise the functions get dropped by JSON and everything looks unchanged forever',
      where: 'Panel → MCP',
    },
    {
      text: '**Removing a connector in the MCP tab no longer leaves the market card showing "Installed"**: the install ledger only ever grew, so manually removed entries kept a green badge (issue #34). Removal now clears the ledger entry (matched strictly by scope, so a same-named record in another workspace is never touched); if that misses, the card switches to an amber "Installed · removed from local config" with a one-click reinstall hint instead of a green light that lies. Cross-profile setups are never misjudged — no catalog `serverNames`, or a server list that has not loaded yet, keeps the previous state',
      where: 'Market → Connectors',
    },
    {
      text: '**The quick menu vanished by itself while the session was streaming**: the previous version treated any page scroll as an exit condition, but DSH auto-scrolls while generating, grows the composer, and reflows the panel — all of which emit scroll events, so the menu was closed by itself on the next frame after you clicked the board icon (issue #31 follow-up). Scrolling now only repositions the menu against its icon; it closes only when the icon really leaves the viewport',
      where: 'Composer bottom-right board icon',
    },
  ],
  '2.5.17': [
    {
      text: '**Sessions started from a summoned expert preset no longer fail on the very first message**: since runtime 0.2.2 the system prompt registers only `provider` and `model`, so the `{{cwd}}` variable is gone — yet presets written by earlier summons still carried `Your working directory is {{cwd}}.`, and any message in such a session aborted while assembling the persona section with `unknown prompt variable` (issue #35). New presets no longer write that line (the host working-directory context supplies the path, matching the official standard preset), and existing presets are cleaned up automatically at startup — no need to re-summon each expert',
      where: 'Expert summon / Panel → Market → Experts',
    },
  ],
  '2.5.18': [
    {
      text: '**The plugin market no longer renders empty**: the upstream catalog grew to 24MB, past jsDelivr\'s 20MB per-file limit, so both cdn and fastly return 403 "File size exceeded the configured limit of 20 MB." for `@main` and `@<sha>` and the panel could not load a single entry. The fetch chain now degrades in order: jsDelivr → fastly → GitHub raw → a relay reachable from mainland networks, trying the next only when the previous one fails; immutable commit-SHA URLs and ETag conditional requests behave exactly as before, so cached users keep refreshing in the background',
      where: 'Panel → Market → Plugins',
    },
    {
      text: '**The catalog is reachable from mainland networks too**: all four A records of `raw.githubusercontent.com` time out from China, so an overseas-only raw fallback was no fallback at all — a reachable relay is now tried after raw (measured 24MB in 4 seconds, response ETag identical to GitHub raw)',
    },
    {
      text: '**Slow links no longer wait minutes only to fail**: raw and the relay are single-stream large files (measured 70–300KB/s, i.e. 1–5 minutes for 24MB), so the download timeout now depends on the source — 300 seconds for large files, still 120 seconds for the CDNs; the response body also has a hard 64MB cap that fails fast instead of feeding a giant payload to the parser. Non-2xx errors now carry a snippet of the response body, so a root cause like "file exceeds 20MB" is visible at a glance instead of a bare HTTP 403',
    },
  ],
  '2.5.19': [
    {
      text: '**Skills that ship large files can be installed again**: the panel installed skills through SkillHub\'s `/file` endpoint, which is actually a **preview** endpoint with a hard 1MB per-file cap — so a 1.5MB file such as textbook data was always rejected with 413 and the install died halfway (issue #38). Installation now uses the whole-package `/download` endpoint (302 to a CDN zip): one request fetches everything, and every file is still verified against its sha256 from the manifest after extraction. If the packaging endpoint is unavailable it falls back to per-file downloads, so the install still completes. The CLI always worked because it already used the package path',
      where: 'Panel → Market → Skills',
    },
    {
      text: '**When an install fails you can see why**: non-2xx responses used to surface as a bare "HTTP 413" plus a long URL, swallowing the actual reason. Error messages now include a snippet of the response body, and a 413 spells out the "1MB preview cap per file"; before falling back to per-file downloads the sizes in the manifest are pre-checked, so you are told **which file and how big** instead of failing after half the files are already written',
      where: 'Panel → Market → Skills',
    },
    {
      text: '**Installed files have the right names and the right content**: files are now written using the paths from the manifest, so `SKILL.md` is no longer saved as `skill.md` — which produced a package the registry silently ignored. Entries that are not in the manifest (such as `_meta.json`) are dropped instead of being written into the skill directory. Extraction also verifies the declared size against the actual length and fails on a mismatch, which doubles as a zip-bomb guard',
      where: 'Panel → Market → Skills',
    },
  ],
  '2.5.20': [
    {
      text: '**Skill "Enable / Release" no longer reports a YAML error**: the validation step dropped the trailing newline when assembling the frontmatter block, so a CRLF file whose last line ends with a quoted value (such as `mcp-compatible: "1.8.0 …"`) failed YAML parsing with `Unexpected scalar at node end` — blocking both Enable and Release while Disable happened to succeed (issue #43). The block is now sliced the same way the host does it and keeps the trailing newline, so both directions work and the file stays byte-for-byte unchanged',
      where: 'Panel → Skills → Enable / Release',
    },
    {
      text: '**MCP counts in the chat input bar now match the panel**: the submenu read the global MCP list directly and treated servers blocked for the current project as available — picking one only mentioned a set of tools that are already denied. Counts now follow the project `exclude` list as "visible / total"; blocked entries stay listed but are marked "Blocked" and not clickable, and two panel captions explain the difference between project-defined MCPs and globally visible ones (issue #39)',
      where: 'Chat input summon menu → MCP / Panel → MCP',
    },
    {
      text: '**Connectors such as CamScanner can be installed again**: a few upstream catalog entries name their server `connector:camscanner-mcp`; the colon violates the DSH `[A-Za-z0-9_-]{1,32}` rule and the install was always rejected. The shared entry point used by preview, install and OAuth now strips the `connector:` prefix; other invalid names keep their original error instead of being silently renamed (issue #42)',
      where: 'Panel → Market → Connectors',
    },
  ],
  '2.5.21': [
    {
      text: '**Project-scoped MCPs no longer show "Connection failed / 0 tools"**: the project scope tool lookup passed the wrong argument (the scoped context instead of the scope key), so DSH could not resolve the scope and silently fell back to the global view — a configured project MCP was connected with diagnostics reporting Ready, yet the panel showed 0 tools and the session received no `mcp__*` tools (issue #40, reproduced on DSH 0.3.0-rc.4). Both host generations now read by scope key, restoring project MCP tool counts, status and session projection; global MCPs are unaffected',
      where: 'Panel → MCP → project tab',
    },
  ],
};

/**
 * Attach `textEn` / `whereEn` to each item without changing the Chinese source
 * or the release-order contract. Missing translations fall back to Chinese, so
 * an out-of-date overlay degrades gracefully at runtime (the parity test is what
 * prevents that state from shipping).
 */
export function attachWhatsNewEnglish(entries) {
  return entries.map((entry) => {
    const translated = WHATS_NEW_EN[entry.version] || [];
    return {
      ...entry,
      items: entry.items.map((item, index) => {
        const en = translated[index];
        if (!en) return { ...item };
        return {
          ...item,
          textEn: en.text,
          ...(en.where ? { whereEn: en.where } : {}),
        };
      }),
    };
  });
}
