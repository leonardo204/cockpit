// packages/feature/agent/src/server/lib/systemMcp.ts
//
// SYSTEM MCP PRESETS — the in-house servers, declared once (skill-hub-builtin §2.1).
//
// An in-house MCP server is an ordinary MCP server. skill-hub and cic are
// http+headers; atlassian is http+browser OAuth (org-harness-sync §3.8); aside is
// a local CLI over stdio with no fields (§2.8); the
// runtime loader (src/runtime/mcp.ts) carries all of them. So NOTHING HERE IS A NEW TRANSPORT. What is
// new is that the product, not the user, knows the URL, the transport, the header
// name and the env var names — the user knows a token, and maybe their own email
// address.
//
// That is why the general "add an MCP server" form is the wrong door for these.
// It asks for a name, a transport, a URL or a command, and a `Key: Value` block:
// four or five chances to mistype a setup whose answers never vary. A preset
// declares those answers and asks for the one or two values that genuinely differ
// per user.
//
// THIS FILE IS A REGISTRY, NOT A SWITCH. Every surface — the settings rows, the
// onboarding step, the API actions — iterates `SYSTEM_MCP_PRESETS` and branches on
// nothing. A third in-house server is one entry below and zero edits anywhere
// else, which is the whole reason the 0.1.0 skill-hub-only version was generalized
// before it shipped.
//
// PURITY. Everything here is a pure function of its arguments: no store reads, no
// settings, no IO. The two impure inputs a preset can need — a settings URL
// override and the absolute path of a launcher binary (lib/commandPath.ts) — are
// passed IN by the server action, so this module stays trivially testable and the
// policy for those two lives in one visible place.
//
// SECRETS. A preset's secret fields land where MCP secrets already land:
// `payload.headers` for http, `payload.env` for stdio. Both are read back through
// `redactEntry` (api/naby.ts), which keeps KEY NAMES and drops every VALUE. Same
// grade as the Telegram bot token; vault promotion is out of scope (spec §2.5) and
// belongs with app.db encryption.

import {
  ATLASSIAN_MCP_SERVER_NAME,
  ATLASSIAN_MCP_URL,
  atlassianOAuthEntry,
  orgHarnessMcpUrl,
  atlassianRowShape,
  CIC_HARNESS_BUNDLE_ID,
  mcpOAuthStatus,
} from '../../../../../../../dist/naby-runtime.mjs';
import type { McpEntry, McpOAuthStatus, Store } from '../../../../../../../dist/naby-runtime.mjs';
import { launchSpec } from './commandPath';
import { readAsideState } from './asideExec';

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

/** One value the USER supplies. Everything else about a preset is a constant. */
export type SystemMcpField = {
  /** Stable id: the key in the `fields` payload and in the stored-value reader. */
  readonly id: string;
  readonly labelKey: string;
  readonly placeholderKey: string;
  /** True when the value must never travel outwards again. A secret is write-only:
   *  blank input on a configured preset means "keep the stored one", exactly like
   *  the Telegram token and the provider API keys. */
  readonly secret: boolean;
};

/** The two things a preset may need from the server that it cannot know itself. */
export type SystemMcpBuildOptions = {
  /** The per-install URL override, already read from settings. Blank = built-in. */
  readonly url?: string;
  /** The absolute path of `preset.launcher`, resolved by the caller at save time.
   *  Absent/blank makes a launcher-bearing preset refuse to build (see §2.1: the
   *  refusal is deliberate — better than an entry that ENOENTs on first use). */
  readonly commandPath?: string;
  /** The OS the entry will be spawned on, and its `ComSpec` — how a Windows
   *  `.cmd`/`.bat` launcher is wrapped (`launchSpec`). Passed in so the build
   *  stays pure; default `process.platform` / `cmd.exe`. */
  readonly platform?: NodeJS.Platform;
  readonly comSpec?: string;
};

export type SystemMcpBuildResult =
  | { ok: true; entry: McpEntry }
  | {
      ok: false;
      /** English, for logs and for a client with no dictionary. */
      error: string;
      /** i18n key the UI should prefer. */
      errorKey?: string;
      /** The field id an `errorKey` refers to, so the UI can name it in the user's
       *  own language without the server having to translate anything. */
      errorField?: string;
    };

export type SystemMcpPreset = {
  /** The registry name the preset OWNS. The settings row, the general-list filter
   *  and every action key on this one string, so an agent that proposes a server
   *  by the same name through `naby_add_mcp` lands on the preset's row rather than
   *  shadowing it. */
  readonly name: string;
  readonly titleKey: string;
  readonly descriptionKey: string;
  readonly fields: readonly SystemMcpField[];
  /** The external executable a stdio preset spawns, if any. Its absolute path is
   *  resolved at save time and frozen into the entry. */
  readonly launcher?: string;
  /** Run through its CLI for each call, not kept as an MCP server: connecting
   *  turns a setting on and stores the CLI path (`aside`, lib/asideExec.ts). */
  readonly execOnly?: true;
  /** The built-in endpoint, and the setting key that overrides it per install.
   *  The override is never shown in the UI — it exists for in-house staging.
   *  Absent on a stdio preset, which has no endpoint to override. */
  readonly defaultUrl?: string;
  readonly urlSettingKey?: string;
  /**
   * The BUILT-IN HARNESS BUNDLE this credential switches (skill-hub-builtin §2.7).
   *
   * Some in-house servers ship with harness that is useless without them: the
   * `confluence-context` skill delegates to a subagent whose only tools come from
   * `cic`, so with no cic entry it can do nothing but announce its own failure.
   * Naming the bundle here makes "saving the token is the opt-in" a REGISTRY FACT,
   * so the save/remove actions stay free of per-preset branching — they ask the
   * preset, and the runtime (`applyBuiltinHarnessActivation`) decides what may be
   * flipped and what the user has since claimed as theirs.
   */
  readonly harnessBundle?: string;
  /**
   * THIS PRESET'S TOKEN IS THE SKILL HUB API KEY the org harness runs on
   * (org-harness-sync §3.6, §4.3). Saving it is the org harness's install step,
   * removing it switches the org harness off. A registry fact for the same reason
   * `harnessBundle` is one: the save/remove actions ask the preset instead of
   * branching on its name. Exactly one preset may carry it (`orgHarnessKeyPreset`).
   */
  readonly ownsOrgHarnessKey?: boolean;
  /**
   * THIS PRESET SIGNS IN THROUGH THE BROWSER (org-harness-sync §3.8). It has no
   * fields; the UI shows a "log in" button instead of a form, the tokens live in
   * the runtime's OAuth store (never in the entry), and `build` makes the row a
   * signed-in user should have. A registry fact for the same reason as the two
   * above: the surfaces ask the preset, not its name.
   */
  readonly oauth?: boolean;
  /** Assemble the entry. PURE. */
  build(fields: Record<string, string>, opts?: SystemMcpBuildOptions): SystemMcpBuildResult;
  /** Read the field values back OUT of a stored entry — including secret ones.
   *  Server-only: it is how a save that changed just the email keeps the token
   *  the user is not retyping. The API never returns the secret half; see
   *  `readNonSecretFields`. */
  readStoredFields(entry: McpEntry): Record<string, string>;
};

/** What any surface is ever told about a preset's connection. */
export type SystemMcpStatus = {
  configured: boolean;
  /** Browser-OAuth presets only: the sign-in state, and whether the row is
   *  still the pre-OAuth one (§4.4 "OAuth 전환 대기"). */
  oauth?: { status: McpOAuthStatus; legacy: boolean };
  /** Present only when configured. 'proposed' means an AGENT added a server under
   *  this name (`naby_add_mcp`) and it is still waiting on the human approval
   *  every agent-added server waits on — the row shows that state rather than
   *  pretending the server is live. */
  /** `disabled` = turned off in the harness map (specs/harness-map.md). */
  status?: 'enabled' | 'proposed' | 'disabled';
  /** Launcher presets only (`preset.launcher`), and only when the server just
   *  looked: whether the local CLI resolves on this machine. Absent means "not
   *  checked in this reply" — the plain GET never spawns the login-shell probe;
   *  the `systemMcp.check` action does (skill-hub-builtin §2.8). */
  cli?: { found: boolean };
  /** Stored values of the NON-SECRET fields, so the form can show what is
   *  configured (an email address) instead of a blank box that implies nothing is.
   *  Secret fields are never in here, by construction (see `readNonSecretFields`).
   *  Absent when there is nothing non-secret to show. */
  nonSecretFields?: Record<string, string>;
};

// ---------------------------------------------------------------------------
// skill-hub — HTTP + Bearer
// ---------------------------------------------------------------------------

export const SKILL_HUB_SERVER_NAME = 'skill-hub';
export const DEFAULT_SKILL_HUB_URL = 'https://skills.altimedia.com/mcp';
export const SKILL_HUB_URL_KEY = 'skillHub.url';

/**
 * Normalize a pasted bearer token.
 *
 * Two things happen to a token between the hub's UI and this function: it picks
 * up whitespace from the copy, and — often enough to be worth handling — it
 * arrives as `Bearer shub_…` because the user copied a whole header line out of
 * some documentation. Prefixing that a second time produces
 * `Bearer Bearer shub_…`, which fails at the server with a 401 that looks like a
 * bad token rather than a bad paste. So the prefix is stripped here and added
 * back exactly once by the preset's `build`.
 */
export function normalizeBearerToken(raw: string): string {
  const trimmed = raw.trim();
  // Case-insensitive, only at the very start, and only on a WORD BOUNDARY: a
  // token whose own body happened to begin with those letters (`bearer_of_keys`)
  // must not be cut. The trailing space is optional rather than required so a
  // paste of the prefix alone normalizes to empty and is rejected as such,
  // instead of being stored as the literal token "Bearer".
  return trimmed.replace(/^bearer\b\s*/i, '').trim();
}

const SKILL_HUB_PRESET: SystemMcpPreset = {
  name: SKILL_HUB_SERVER_NAME,
  // The skill-hub token is the key the org harness activates with (§3.6).
  ownsOrgHarnessKey: true,
  titleKey: 'systemMcp.presets.skillHub.title',
  descriptionKey: 'systemMcp.presets.skillHub.description',
  defaultUrl: DEFAULT_SKILL_HUB_URL,
  urlSettingKey: SKILL_HUB_URL_KEY,
  fields: [
    {
      id: 'token',
      labelKey: 'systemMcp.presets.skillHub.fields.token.label',
      placeholderKey: 'systemMcp.presets.skillHub.fields.token.placeholder',
      secret: true,
    },
  ],
  build(fields, opts) {
    const token = normalizeBearerToken(fields.token ?? '');
    // An empty token is refused rather than stored: an entry carrying
    // `Authorization: Bearer ` would read as "configured" in the settings row and
    // then 401 on the first turn, which is the worst of both answers.
    if (!token) return missing('token');
    return {
      ok: true,
      entry: {
        name: SKILL_HUB_SERVER_NAME,
        transport: 'http',
        url: (opts?.url ?? '').trim() || DEFAULT_SKILL_HUB_URL,
        headers: { Authorization: `Bearer ${token}` },
        // A token the user typed IS the approval — 'proposed' exists for servers
        // an AGENT added, not for one a human just pasted a credential into.
        status: 'enabled',
      },
    };
  },
  readStoredFields(entry) {
    if (entry.transport === 'stdio') return {};
    const token = normalizeBearerToken(entry.headers?.Authorization ?? '');
    const out: Record<string, string> = {};
    if (token) out.token = token;
    return out;
  },
};

// ---------------------------------------------------------------------------
// atlassian — the official remote MCP, browser OAuth (org-harness-sync §3.8)
// ---------------------------------------------------------------------------
//
// ONE WAY IN. Until the OAuth release this preset collected an email and an API
// token and started `uvx mcp-atlassian` over stdio. That path is gone: the preset
// has no fields, the connect button runs the browser sign-in (`atlassian.login`),
// and the row is `http` to `https://mcp.atlassian.com/v1/mcp` with `auth:
// 'oauth'`. The name stays `atlassian` — the plugin's server name too, which is
// what makes the org skills' tool names (`getConfluencePage` …) line up.
//
// AN EXISTING API-TOKEN ROW KEEPS RUNNING until the user signs in (§4.4); the
// runtime swaps it in place at the next turn boundary after the sign-in
// (atlassian-migration.ts). Nothing here reads its stored token any more.

export const ATLASSIAN_SERVER_NAME = ATLASSIAN_MCP_SERVER_NAME;
/** Kept as a key so an existing per-install override does not error; the OAuth
 *  preset has no URL to override (the remote MCP's address is fixed). */
export const ATLASSIAN_URL_KEY = 'atlassian.confluenceUrl';

const ATLASSIAN_PRESET: SystemMcpPreset = {
  name: ATLASSIAN_SERVER_NAME,
  titleKey: 'systemMcp.presets.atlassian.title',
  descriptionKey: 'systemMcp.presets.atlassian.description',
  defaultUrl: ATLASSIAN_MCP_URL,
  urlSettingKey: ATLASSIAN_URL_KEY,
  oauth: true,
  fields: [],
  build(_fields, opts) {
    // The row of a signed-in user. Saving it does not sign anyone in — the
    // tokens come from `atlassian.login` — and a turn refuses to connect it
    // until they exist (mcp.ts fast path), so building it early is harmless.
    return { ok: true, entry: atlassianOAuthEntry((opts?.url ?? '').trim() || ATLASSIAN_MCP_URL) };
  },
  readStoredFields() {
    // No field reads back from either shape: the OAuth row has none, and the
    // legacy row's email/API token are never shown or reused again.
    return {};
  },
};

/** Atlassian as a status (Settings, the org harness card). */
export type AtlassianPresetState = {
  /** The browser sign-in. */
  oauth: McpOAuthStatus;
  /** `legacy` = the API-token row still runs, waiting for the sign-in (§4.4). */
  row: 'none' | 'legacy' | 'oauth' | 'other';
};

export function readAtlassianPresetState(store: Pick<Store, 'listMcpEntries' | 'getSetting'>): AtlassianPresetState {
  return { oauth: mcpOAuthStatus(store, ATLASSIAN_SERVER_NAME), row: atlassianRowShape(store) };
}

// ---------------------------------------------------------------------------
// cic — HTTP + Bearer, and the switch for the built-in Confluence bundle
// ---------------------------------------------------------------------------
//
// CIC is the in-house Confluence index: `find_docs` locates pages, `read_section`
// pulls one section's body, `search_cql` is the fallback when the index is not
// built yet, `submit_feedback` closes the rating loop. Transport-wise it is the
// same shape as skill-hub — HTTP plus a bearer token — which is why this preset is
// a near-copy and not a new mechanism.
//
// THE SERVER NAME IS LOAD-BEARING: IT MUST BE `cic`.
//
// The built-in `confluence-researcher` subagent (src/runtime/harness-assets/agents/
// confluence-researcher.md) declares `tools: mcp__cic__find_docs, ...`, and naby
// namespaces every MCP tool as `<server>__<tool>` (src/runtime/mcp.ts
// `qualifiedToolName`). So the subagent's allow-list only resolves to real tools
// while THIS ENTRY IS NAMED `cic`. Rename the preset and the subagent silently runs
// with an EMPTY toolset — it still answers, it just answers "I could not research
// Confluence", which is the failure mode hardest to trace back to a name. The
// shell's `restrictToolset` (lib/delegation.ts) is what bridges Claude's
// `mcp__<server>__<tool>` spelling to naby's `<server>__<tool>`; it does not, and
// must not, guess at the server half.
//
// SAVING A TOKEN HERE IS ALSO THE OPT-IN FOR THE BUILT-IN HARNESS BUNDLE — see
// `harnessBundle` below and src/runtime/harness-seed.ts.

export const CIC_SERVER_NAME = 'cic';
export const DEFAULT_CIC_URL = 'https://cic.altimedia.com/mcp';
export const CIC_URL_KEY = 'cic.url';

const CIC_PRESET: SystemMcpPreset = {
  name: CIC_SERVER_NAME,
  titleKey: 'systemMcp.presets.cic.title',
  descriptionKey: 'systemMcp.presets.cic.description',
  defaultUrl: DEFAULT_CIC_URL,
  urlSettingKey: CIC_URL_KEY,
  // The bundle this credential switches on. Declared HERE so `api/naby.ts` keeps
  // its no-per-preset-branching property: it asks the registry whether the preset
  // it just saved owns a bundle, and never asks "is this cic".
  harnessBundle: CIC_HARNESS_BUNDLE_ID,
  fields: [
    {
      id: 'token',
      labelKey: 'systemMcp.presets.cic.fields.token.label',
      placeholderKey: 'systemMcp.presets.cic.fields.token.placeholder',
      secret: true,
    },
  ],
  build(fields, opts) {
    const token = normalizeBearerToken(fields.token ?? '');
    if (!token) return missing('token');
    return {
      ok: true,
      entry: {
        name: CIC_SERVER_NAME,
        transport: 'http',
        url: (opts?.url ?? '').trim() || DEFAULT_CIC_URL,
        headers: { Authorization: `Bearer ${token}` },
        status: 'enabled',
      },
    };
  },
  readStoredFields(entry) {
    if (entry.transport === 'stdio') return {};
    const token = normalizeBearerToken(entry.headers?.Authorization ?? '');
    const out: Record<string, string> = {};
    if (token) out.token = token;
    return out;
  },
};

// ---------------------------------------------------------------------------
// aside — a local CLI over stdio, no fields (skill-hub-builtin §2.8)
// ---------------------------------------------------------------------------
//
// The Aside browser's MCP server is its own CLI: `aside mcp` (Claude Code:
// `claude mcp add aside -- aside mcp`). There is no URL, no token and no OAuth —
// the CLI talks to the Aside app the user is already signed in to. So this is the
// first preset with NO FIELDS that is not a browser sign-in: "connect" is
// `systemMcp.set` with an empty field set, "disconnect" is `systemMcp.remove`.
//
// DEFAULT IS READY, NOT CONNECTED. Nothing writes this entry until the user
// presses Connect. The CLI's absolute path is resolved at that moment through the
// `launcher` mechanism (lib/commandPath.ts) and frozen into the row, for the same
// reason the old uvx row was: a Finder-launched app has no user bin directories
// on PATH, so a stored bare `aside` would ENOENT in the packaged build. A CLI
// that does not resolve refuses the build — the card shows the install guidance
// instead of an entry that can never start.
//
// THE NAME IS THE TOOL PREFIX: tools arrive as `mcp__aside__*`, and an entry the
// user added by hand under the same name before this preset existed reads as
// connected (status is keyed on the name), never as a second row.

export const ASIDE_SERVER_NAME = 'aside';
export const ASIDE_LAUNCHER = 'aside';
export const ASIDE_MCP_ARGS: readonly string[] = ['mcp'];

const ASIDE_PRESET: SystemMcpPreset = {
  name: ASIDE_SERVER_NAME,
  titleKey: 'systemMcp.presets.aside.title',
  descriptionKey: 'systemMcp.presets.aside.description',
  launcher: ASIDE_LAUNCHER,
  // Exec only (2026-12-18): no `aside mcp` server. `build` below still says what
  // a CLI that cannot be found looks like; the save turns `aside.enabled` on.
  execOnly: true,
  fields: [],
  build(_fields, opts) {
    const command = (opts?.commandPath ?? '').trim();
    if (!command) {
      return {
        ok: false,
        error: `the "${ASIDE_LAUNCHER}" CLI was not found on this machine`,
        errorKey: 'systemMcp.cli.missing',
      };
    }
    // A Windows `.cmd`/`.bat` shim cannot be spawned with `shell: false`; it is
    // wrapped in `cmd.exe /d /c` (lib/commandPath.ts `launchSpec`).
    const launch = launchSpec(command, ASIDE_MCP_ARGS, {
      platform: opts?.platform,
      comSpec: opts?.comSpec,
    });
    if (!launch.ok) {
      return { ok: false, error: launch.error, errorKey: 'systemMcp.cli.shimPath' };
    }
    return {
      ok: true,
      entry: {
        name: ASIDE_SERVER_NAME,
        transport: 'stdio',
        command: launch.command,
        args: launch.args,
        // Pressing Connect IS the approval, like a typed token.
        status: 'enabled',
      },
    };
  },
  readStoredFields() {
    return {};
  },
};

/** "This field has no value" — one shape for every preset, so the UI renders the
 *  same sentence with the field's own label whichever preset raised it. */
function missing(field: string): SystemMcpBuildResult {
  return {
    ok: false,
    error: `the "${field}" field is required`,
    errorKey: 'systemMcp.fieldRequired',
    errorField: field,
  };
}

// ---------------------------------------------------------------------------
// The registry
// ---------------------------------------------------------------------------

/** Every built-in preset, in the order the UI stacks them. */
export const SYSTEM_MCP_PRESETS: readonly SystemMcpPreset[] = [
  SKILL_HUB_PRESET,
  ATLASSIAN_PRESET,
  CIC_PRESET,
  ASIDE_PRESET,
];

/** The names a preset owns — what the general MCP list filters out, so a preset's
 *  entry is never shown twice (once with the URL and header block the preset
 *  exists to hide, and once without). */
export const SYSTEM_MCP_PRESET_NAMES: readonly string[] = SYSTEM_MCP_PRESETS.map((p) => p.name);

export function findSystemMcpPreset(name: string): SystemMcpPreset | undefined {
  return SYSTEM_MCP_PRESETS.find((p) => p.name === name);
}

/** The preset whose token is the org harness's Skill Hub key (§3.6). */
export function orgHarnessKeyPreset(): SystemMcpPreset | undefined {
  return SYSTEM_MCP_PRESETS.find((p) => p.ownsOrgHarnessKey === true);
}

/** The endpoint this install should use for a preset: the settings override when
 *  set, then the address the org package names (org-harness-sync §3.10), then the
 *  built-in constant. One reader for the setting key.
 *
 *  The OAuth preset (Atlassian) has no override: its legacy key held a Confluence
 *  site URL, never the MCP address. */
export function readPresetUrl(store: Pick<Store, 'getSetting'>, preset: SystemMcpPreset): string {
  const override = preset.urlSettingKey && !preset.oauth ? store.getSetting(preset.urlSettingKey)?.trim() : '';
  return override || orgHarnessMcpUrl(store, preset.name) || preset.defaultUrl || '';
}

/** The presets that spawn a local CLI — the ones whose status can carry `cli`. */
export function launcherPresets(): SystemMcpPreset[] {
  return SYSTEM_MCP_PRESETS.filter((p) => !!p.launcher);
}

/** Options for `readSystemMcpStatus`. */
export type SystemMcpStatusOptions = {
  /** Per preset name: whether its launcher resolved, as the CALLER just found
   *  out. Only launcher presets read it; the reader itself never probes. */
  cli?: Readonly<Record<string, boolean>>;
};

/** The subset of a stored entry's field values that is safe to hand the UI. Built
 *  by FILTERING the single reader rather than by a second reader, so a field that
 *  is later marked secret stops being returned everywhere at once. */
export function readNonSecretFields(
  preset: SystemMcpPreset,
  entry: McpEntry,
): Record<string, string> {
  const stored = preset.readStoredFields(entry);
  const out: Record<string, string> = {};
  for (const field of preset.fields) {
    if (field.secret) continue;
    const value = stored[field.id];
    if (value) out[field.id] = value;
  }
  return out;
}

/**
 * IS THIS PRESET CONNECTED — asked in ONE place, for every preset at once.
 *
 * The settings rows, the onboarding step and the GET state all need this answer,
 * and a second function that re-derived it from a redacted entry list would be the
 * sibling of the `isClaudeAgentSdkAvailable` duplication the project already paid
 * for: two answers to one question, with the UI trusting the wrong one.
 */
/**
 * The harness bundles whose preset is ALREADY CONFIGURED — what the boot seed needs
 * so a built-in that ships in a later release still arrives switched on for a user
 * who saved the credential months ago (skill-hub-builtin §2.7, `activeBundles`).
 *
 * Registry-driven like everything else here: it asks each preset whether it owns a
 * bundle and whether it is configured, and branches on no preset name. A `proposed`
 * entry counts as configured for the same reason `readSystemMcpStatus` reports it as
 * configured — the credential is in the store; what is pending is the human approval
 * of an AGENT-added server, and the harness rows are independently reviewable.
 */
export function configuredHarnessBundles(store: Pick<Store, 'listMcpEntries'>): string[] {
  const names = new Set(store.listMcpEntries().map((e) => e.name));
  const out: string[] = [];
  for (const preset of SYSTEM_MCP_PRESETS) {
    if (preset.harnessBundle && names.has(preset.name)) out.push(preset.harnessBundle);
  }
  return out;
}

export function readSystemMcpStatus(
  store: Pick<Store, 'listMcpEntries'> & Partial<Pick<Store, 'getSetting'>>,
  opts: SystemMcpStatusOptions = {},
): Record<string, SystemMcpStatus> {
  const entries = store.listMcpEntries();
  const out: Record<string, SystemMcpStatus> = {};
  for (const preset of SYSTEM_MCP_PRESETS) {
    if (preset.execOnly && store.getSetting) {
      // Its state is the settings, not a row (lib/asideExec.ts).
      const found = opts.cli?.[preset.name];
      const aside = readAsideState(store as unknown as Pick<Store, 'getSetting' | 'setSetting'>);
      out[preset.name] = {
        configured: aside.enabled || aside.command !== undefined,
        ...(aside.enabled || aside.command !== undefined ? { status: aside.enabled ? ('enabled' as const) : ('disabled' as const) } : {}),
        ...(typeof found === 'boolean' ? { cli: { found } } : {}),
      };
      continue;
    }
    const entry = entries.find((e) => e.name === preset.name);
    const oauth =
      preset.oauth && store.getSetting
        ? {
            oauth: {
              status: mcpOAuthStatus(store as Pick<Store, 'getSetting'>, preset.name),
              legacy: entry?.transport === 'stdio',
            },
          }
        : {};
    const found = preset.launcher ? opts.cli?.[preset.name] : undefined;
    const cli = typeof found === 'boolean' ? { cli: { found } } : {};
    if (!entry) {
      out[preset.name] = { configured: false, ...oauth, ...cli };
      continue;
    }
    const nonSecret = readNonSecretFields(preset, entry);
    out[preset.name] = {
      configured: true,
      status: entry.status === 'proposed' ? 'proposed' : entry.status === 'disabled' ? 'disabled' : 'enabled',
      ...(Object.keys(nonSecret).length > 0 ? { nonSecretFields: nonSecret } : {}),
      ...oauth,
      ...cli,
    };
  }
  return out;
}

/**
 * The field values a save should build from: what is stored, overlaid with what
 * the user just typed.
 *
 * BLANK MEANS KEEP. A configured preset shows a secret field as an empty password
 * box (the value has no way back out of the server), so an empty string there is
 * "I did not retype my token", never "clear my token". Without this merge, editing
 * the Atlassian email would silently wipe the API token — the exact failure the
 * one-field 0.1.0 version could not have.
 */
export function mergeSystemMcpFields(
  preset: SystemMcpPreset,
  existing: McpEntry | undefined,
  incoming: Record<string, string>,
): Record<string, string> {
  const merged: Record<string, string> = existing ? { ...preset.readStoredFields(existing) } : {};
  for (const field of preset.fields) {
    const value = incoming[field.id];
    if (typeof value !== 'string') continue;
    if (!value.trim()) continue;
    merged[field.id] = value;
  }
  return merged;
}
