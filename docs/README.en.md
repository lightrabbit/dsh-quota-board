# Quota Board (`dsh-quota-board`)

**All your model providers' quotas and balances on one panel — others tell you *how much* you've used; Quota Board tells you whether you're burning *too fast*.**

[![npm](https://img.shields.io/npm/v/dsh-quota-board)](https://www.npmjs.com/package/dsh-quota-board)
[![license](https://img.shields.io/npm/l/dsh-quota-board)](../LICENSE)
[![DSH](https://img.shields.io/badge/DSH-%3E%3D0.3.0--rc.1%20%3C0.5.0--0-blueviolet.svg)](../package.json)

[简体中文](../README.md) · **English**

> An all-provider quota and pace board for DeepSeek Harness. It adds a native **Quota** section to the Session panel with one bar per quota window and a **pace line** comparing how much you've used against how much time has elapsed. Includes the read-only **`query_model_quota`** agent tool, **15 built-in adapters**, a public **`quotaAdapters`** Cordis contract, and a bundled **`quota-adapter-authoring`** skill — like DSH itself, agents can write and plug in their own adapter plugins for it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/panel-preview-dark.png">
  <img src="./assets/panel-preview-light.png" width="416" alt="Quota Board preview: Quota Panel header with GitHub link, DeepSeek API balance collapsed summary, kimi-coding monthly window over-pace in red, minimax-cn collapsed summary, and zai-coding-cn pace lines">
</picture>

<sub>Preview rendered with the real QuotaPanel component and official design tokens (synthetic demo data). Fill = usage; tick line = time elapsed. Kimi Coding's monthly window is burning faster than time (41.73%, red) while its 5-hour and GLM windows stay on pace; DeepSeek is balance-only (inline amount when collapsed), and unconfigured providers fold into the title hover tooltip.</sub>

---

## Why Quota Board?

1. **Pace line: see if you'll hit the wall early**
   A static "68% used" doesn't tell you whether 68% is fine or alarming. The **pace line** marks how far through the window's time you are. When the bar overtakes the line (**over pace**), the row turns **red** — long before you hit 100%. Switch between four reading modes (**Usage / Remaining × Full / Pace**) to read remaining **pace budget** directly.
2. **Built for agents, not just humans**
   The read-only **`query_model_quota`** tool lets an agent check quota, pace budget, time until reset, model pricing, and rate multipliers before planning a large task. **Progressive disclosure** keeps pricing tables out of the overview until requested, saving model context.
3. **Like DSH itself, an agent can write plugins for this plugin**
   DSH is extensible because agents can write plugins for it; Quota Board brings that same self-extension idea to quota tracking. Out of the box it covers 11 provider families (15 built-in adapters), but when a provider is missing you don't have to file an issue and wait: through the hot-pluggable **`quotaAdapters`** service, **`dsh-quota-board/contract`** types, and the bundled **`quota-adapter-authoring`** skill (with offline `verify-adapter` checks), **the agent in your current session can write an external Host-only adapter plugin for this plugin**, test it offline, and plug it into the board. Unloading removes it cleanly with no leftovers (verified end-to-end in an isolated DSH instance).
4. **Upstream-friendly by design**
   Default **15-minute fixed fallback polling** (never accelerates with usage percentage). **Activity-driven refresh** only queries a provider while you're actively using its model (60s throttle + 60s debounce, shared accounts merged via `rowGroup`). The UI reads host snapshots via **`ETag` conditional long-polling**, and a **45s per-adapter watchdog** isolates slow or failing providers so one bad row never freezes the board.
5. **Honest data, zero credential persistence, native DSH UI**
   Balance-only providers show balances without fake reset windows or pace lines. Unconfigured rows are labeled honestly instead of inventing `0%` numbers. Credentials are resolved in memory via the host credential service and never persisted (`credentialKind` only), with multi-layer redaction and dedicated leak tests. Uses the official `conversation.session.panel.section` slot with `--dsw-alias-*` theme tokens and zh/en localization.

### How to choose among quota plugins

| What you care about | **Quota Board (this plugin)** | Cost ledger / heatmap plugins | Single-provider widget plugins | Subscription account managers |
|---|---|---|---|---|
| Focus | **Live quota & pace** for humans and agents | Historical spend & heatmaps | Desktop pet for one provider | Multi-account OAuth & switching |
| Pace line / over-pace highlight / pace budget | ✅ **Core feature** (4 modes) | ❌ | ❌ | ❌ |
| Agent self-service quota tool | ✅ `query_model_quota` (progressive pricing) | Not built in | ❌ | ❌ |
| Agent can write adapter plugins for it | ✅ **Flagship**: hot-pluggable `quotaAdapters` + `contract` + bundled skill | Mostly closed templates | N/A | Channel-specific |
| Historical cost curves / heatmaps | ❌ **Not built** (focused scope) | ✅ **Strength** | Partial | ✅ |
| Proactive budget push alerts | ❌ Uses row highlighting instead | ✅ | ✅ | Partial |

---

## Installation (30 seconds)

**Requirements**: DSH `>=0.3.0-rc.1 <0.5.0-0` (**compatible with DSH 0.3.x starting from 0.3.0-rc.1 and with 0.4.x**; `<0.5.0-0` also blocks unverified 0.5.0 prereleases).

**1. Install** (the npm package ships prebuilt artifacts — zero build step):

```bash
dsh plugin --profile web add dsh-quota-board
```

- **Pin a version**: `dsh plugin --profile web add dsh-quota-board@<version>` (e.g. a prerelease like `dsh-quota-board@0.3.0-rc.1`).
- **Plugins UI**: you can also search `dsh-quota-board` directly in DSH's left sidebar **Plugins** page and click Install.
- **Why no local toolchain is needed**: the published npm package already includes compiled Host and Client bundles (`dist/`), the bundled `skills/` resources, and locale files. You do **not** need TypeScript, esbuild, or pnpm build approvals on your machine.

**2. Load and open the panel**:

- On HMR-enabled profiles, enabling via the Plugins UI or `plugin_manager` activates the bundle and applies it live (`applied`).
- On profiles without HMR (or if the install reports `restart-required`), restart the host service in your terminal to load it (e.g. `systemctl restart dsh-web.service`; for shared instances, have a maintainer schedule the restart window).
- Once loaded, click the **Session panel** toggle in the session header and open the **Quota** section.

**3. Upgrade**: update from the Plugins page when a new version is published, or run `dsh plugin --profile web add dsh-quota-board@latest`.

### Where to find it

- **Panel**: Open the **Session panel** toggle in the session header and select the **Quota** section.
- **Settings**: Left sidebar **Plugins** → top quick-settings card **Quota board** (or **Installed** → `dsh-quota-board` → row `quota-board` → details config).

---

## Reading the panel

- **Bar vs. pace line**: Bar = quota used; tick = fraction of window time elapsed.
- **Red highlight (`hot`)**: triggers when usage is **≥ 100% (window exhausted)** OR **over pace** (usage % ahead of elapsed time %) — you get warned early, not just at 100%.
- **Two toggles (4 modes)**: `Usage ↔ Remaining` and `Full ↔ Pace`. In Pace mode the panel shows pace-budget readings and omits the pace tick (hover for full vs. pace-budget details).
- **Reset time**: click a reset label to switch between absolute time and countdown. Click a provider header to collapse/expand (persisted locally); collapsed headers show compact usage summaries. `Peak`/`Off-peak` (`峰`/`谷`) badges have accessible tooltips with pricing details.
- **No fabrication**: balance/credit pools show only amounts. If window length is missing, no pace line is drawn. Derived starts (`resetAtMs - periodMs`) are flagged internally with `startIsEstimate: true`.

---

## The `query_model_quota` agent tool

Read-only tool (reads the current snapshot unless `refresh: true`):

| Parameter | Type | Default | Description |
|---|---|---|---|
| `provider` | string | — | Provider id or display name. Omit to query all providers |
| `refresh` | boolean | `false` | Run a live probe cycle first; default reads the current snapshot |
| `include_unconfigured` | boolean | `false` | Also list placeholder rows lacking credentials or a quota API |
| `include_pricing` | boolean | `false` | Include model prices (per 1M tokens) and multipliers; combine with `provider` for a full table |

Outputs are bounded (caps on providers, windows, and price rows, with explicit truncation notes). Hidden rows and available pricing are explained in notes.

Companion HTTP routes (guarded by the host trust fence, session-cookie / same-origin checks):

- `GET /api/dsh-quota-board/overview` — snapshot with `ETag` / `If-None-Match` support and up to 15s conditional long-poll.
- `POST /api/dsh-quota-board/refresh` — force one probe cycle (60s client timeout; failed rows keep previous numbers and mark `stale`).

---

## Configuration

All fields are `volatile` and take effect immediately on save (no restart required):

| Field | Default | Range | Meaning |
|---|---|---|---|
| `enabled` | `true` | boolean | Master background polling switch (snapshot remains readable when off) |
| `pollIntervalSec` | `900` (15m) | 30–3600s | Fixed delay after each full background cycle; never accelerates on usage |
| `activityRefresh` | `true` | boolean | Activity-driven targeted refresh on `llm/stream` (non-blocking, read-only side tap) |
| `activityThrottleSec` | `60` | 1–300s | Minimum interval between throttled probes while a provider is active |
| `activityDebounceSec` | `60` | 0–300s | Quiet delay after activity stops before one trailing probe to capture final billing |

The title-bar GitHub icon is a per-browser `localStorage` preference: toggle **Show GitHub icon in title** above the settings form — it applies on click without Save and survives reloads (default on). Hovering the icon also shows a two-line tooltip pointing to that switch below the link label.

---

## Supported providers & optional connectors

**15 built-in adapters** covering **11 provider families**:

| Family | Adapters | Source | Notes |
|---|---|---|---|
| DeepSeek | 1 | Official endpoint | Windows + balance + peak/off-peak pricing table |
| Moonshot (CN / intl) | 2 | Public endpoints | Quota windows |
| Kimi Coding | 1 | Public endpoint | 5h / weekly / monthly windows (2-decimal monthly %) |
| GLM (CN / intl) | 2 | Public endpoints | Windows + peak/off-peak badge |
| OpenCode Go | 1 | Public endpoint | Quota windows |
| MiniMax (CN / intl) | 2 | Public endpoints | Remaining % normalized to used % |
| OpenRouter | 1 | Public endpoint | Quota windows |
| SiliconFlow (CN / intl) | 2 | Public endpoints | Quota windows |
| ZenMux | 1 | Public endpoint | Quota windows |
| QwenWork (`.cn` / `.intl`) | 1 (connector) | `dsh-qwenwork-connect` credential seam | Credit pool, **no reset**, model multipliers |
| Codex (ChatGPT) | 1 (connector) | `dsh-codex-subscription` RPC | ±5% length classification; **never refreshes OAuth itself** |

**Optional connectors**: `dsh-qwenwork-connect` and `dsh-codex-subscription` are **not** `peerDependencies`. If absent, only those rows degrade gracefully and every other provider works normally. QwenWork resolution only trusts the profile that owns this plugin (never borrows credentials across profiles).

---

## Extending: public contract & bundled skill

External Host-only adapters call `ctx.quotaAdapters.register(adapter)` inside `apply(ctx)` (import types from `dsh-quota-board/contract`). Registration is bound to the plugin fiber (auto-unregister on unload), supports shared-account `rowGroup` merging (one read, one row, and `rowGroup` names remain globally unique), and gives the adapter full transport freedom (HTTP/SDK/RPC).

Conflict rules are two-tiered:

- **External vs external — fail-closed**: duplicate adapter `id`, overlapping `routeIds`/`familyOnlyRouteIds`, or overlapping `baseURLRules` against another external adapter throw at registration without mutating existing entries.
- **External overriding built-in — allowed and prioritized**: an external adapter that overlaps a built-in adapter's `id`, routes, or `baseURLRules` wins resolution for the overlapping routes/rules (the built-in's non-overlapping routes/rules keep working). Unloading or disabling the external plugin automatically falls back to the built-in adapter — no host restart or source edits needed. Keeping the built-in `id` and `match` while replacing `read`/parsing makes local hotfixes seamless.

For public AI providers whose official quota API changes, the bundled skill follows a community-first workflow ([`references/upstream-change.md`](https://github.com/lightrabbit/dsh-quota-board/blob/master/skills/quota-adapter-authoring/references/upstream-change.md)): check upstream issues and PRs first; if an unmerged PR already solves it, turn that PR's approach into a local overriding adapter plugin right away and — only with your permission — give the PR a 👍 or leave usage feedback; if there is no ready fix, ask for your authorization before filing an issue or a pull request (pushing only to your own fork), while also delivering the fix as a local override plugin so you are not blocked waiting for a release.

The bundled **`quota-adapter-authoring`** skill ships inside the package (`skills/quota-adapter-authoring/`) and works from installed packages — no git repository or source checkout required. It works even while polling is disabled (`enabled: false`):

```bash
SKILL_DIR="<installed-plugin-dir>/skills/quota-adapter-authoring"
node "$SKILL_DIR/scripts/init-adapter.mjs" --target ./quota-adapters/<pkg> \
  --package <pkg> --adapter <id> --display "<name>" --route <route> --env <ENV_NAME>
node "$SKILL_DIR/scripts/verify-adapter.mjs" --target ./quota-adapters/<pkg>
```

`verify-adapter.mjs` checks manifest structure, JS syntax, credential-shaped literals (never echoing values), runs the generated Cordis registration tests directly via `node --test` (no `npm install` required), and verifies the host plugin package is unchanged.

---

## How changes take effect

| What changed | How it applies |
|---|---|
| Fresh npm install / version upgrade | Applied via Plugins UI or `pluginManager`; on HMR profiles `installBundle` returns `applied` (hot-loaded), otherwise restart the host |
| Replacing a `link:` directory with an unpacked `.tgz` (or vice versa) | Reports `restart-required` (`package-moved`) because module real paths changed — restart must be scheduled by a maintainer |
| Source edits in a `link:` checkout | `pnpm run build`, then `plugin_manager` `set_plugin` (`enabled: true`) to recompose; client updates via Client HMR |
| `cordis.patch.yml` or `volatile` config form | Hot-reloaded config layer |
| `package.json` `exports` / `dsh.*` manifest | Read at process startup — requires a process restart |

**Restart policy**: agents must never restart a shared DSH process (`systemctl restart`, `busctl`, `systemd-run`) on their own. Report restart needs to a maintainer.

---

## Naming & stable identifiers

| Identifier | Value | Notes |
|---|---|---|
| Package name | `dsh-quota-board` | Also the Client bundle module id |
| Loader row id | `quota-board` | Settings addressing key; intentionally stable |
| HTTP routes | `/api/dsh-quota-board/*` | Stable for pages and scripts |
| Data dir | `$DSH_HOME/dsh-quota-board/` | Holds persisted `snapshot.json` |
| Agent tool | `query_model_quota` | Stable tool name |

## Documentation

- [Implementation details](./DETAIL.md) (Chinese)
- [Adapter contract](./ADAPTERS.md) (Chinese)
- [Design baseline (historical)](./DESIGN.md) (Chinese)
- [Authoring skill](../skills/quota-adapter-authoring/SKILL.md)
- [Adapter example bundle](../examples/host-only-adapter-bundle/README.md)
- [CHANGELOG](../CHANGELOG.md) (Chinese)

## Development

### Build from source (developers only)

npm users get prebuilt bundles and do not need any of this. To hack on the source (use **pnpm**, never `npm install`):

```bash
git clone https://github.com/lightrabbit/dsh-quota-board.git
cd dsh-quota-board
pnpm install --frozen-lockfile
pnpm run build        # Required before link: — symlinks do not auto-build!
dsh plugin --profile web add "$(pwd)"   # or add via Plugins UI
```

You can also `pnpm pack` to produce a prebuilt `.tgz` tarball. Direct `git+https://...` installs run `prepare` on install and require pnpm `onlyBuiltDependencies` approval (per commit), which is why installing from npm is simpler.

### Quality gates

```bash
pnpm install --frozen-lockfile
pnpm run verify          # typecheck + strict ESLint + tests + pack checks
pnpm run verify:mutants  # serial mutation guard
```

## License

[MIT](../LICENSE)

The title-bar GitHub link icon uses the original GitHub mark from simple-icons (CC0: solid circle with cutout cat), and can be hidden in plugin settings.

---

If this plugin helps you, a ⭐ on [GitHub](https://github.com/lightrabbit/dsh-quota-board) is the best way to support its maintenance.
