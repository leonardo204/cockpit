import { describe, it, expect } from 'vitest';
import { ATLASSIAN_MCP_URL, type McpEntry } from '../../../../../../../dist/naby-runtime.mjs';
import {
  ASIDE_SERVER_NAME,
  ATLASSIAN_SERVER_NAME,
  ATLASSIAN_URL_KEY,
  CIC_SERVER_NAME,
  CIC_URL_KEY,
  DEFAULT_CIC_URL,
  DEFAULT_SKILL_HUB_URL,
  SKILL_HUB_SERVER_NAME,
  SKILL_HUB_URL_KEY,
  SYSTEM_MCP_PRESETS,
  SYSTEM_MCP_PRESET_NAMES,
  findSystemMcpPreset,
  launcherPresets,
  mergeSystemMcpFields,
  normalizeBearerToken,
  readNonSecretFields,
  readPresetUrl,
  readSystemMcpStatus,
  type SystemMcpBuildOptions,
  type SystemMcpPreset,
} from './systemMcp';

/**
 * THE SYSTEM MCP PRESET REGISTRY (skill-hub-builtin §2.1, §3).
 *
 * The point of a preset is that the user supplies one or two strings and the
 * product supplies everything else, so what is worth asserting is what happens to
 * those strings on their way into an MCP entry — and that "is this connected" has
 * exactly one answer, computed here rather than re-derived by each surface.
 *
 * The registry is also asserted AS A REGISTRY: the invariants every preset must
 * hold are checked by iterating it, so a third preset added later is tested by
 * these same cases without anyone remembering to extend them.
 */

/** The mcp_servers table plus the settings table, as two maps. */
function fakeStore(entries: McpEntry[] = [], settings: Record<string, string> = {}) {
  const map = new Map(Object.entries(settings));
  return {
    listMcpEntries: (): McpEntry[] => entries,
    getSetting: (key: string): string | undefined => map.get(key),
  };
}

const skillHub = findSystemMcpPreset(SKILL_HUB_SERVER_NAME)!;
const atlassian = findSystemMcpPreset(ATLASSIAN_SERVER_NAME)!;
const cic = findSystemMcpPreset(CIC_SERVER_NAME)!;

/** Never a real credential — the shape is all any of these tests reads. */
const CIC_TOKEN = 'cic_test_placeholder_token';

/** Build or throw — for the cases where the build is a precondition, not the
 *  thing under test. */
function built(
  preset: SystemMcpPreset,
  fields: Record<string, string>,
  opts?: SystemMcpBuildOptions,
): McpEntry {
  const res = preset.build(fields, opts);
  if (!res.ok) throw new Error(`build failed: ${res.error}`);
  return res.entry;
}

const UVX = '/opt/homebrew/bin/uvx';
/** The pre-OAuth row an existing install still has (org-harness-sync §4.4). */
const LEGACY_ATLASSIAN: McpEntry = {
  name: ATLASSIAN_SERVER_NAME,
  transport: 'stdio',
  command: UVX,
  args: ['mcp-atlassian'],
  env: {
    CONFLUENCE_URL: 'https://altimedia.atlassian.net/wiki',
    CONFLUENCE_USERNAME: 'lee@altimedia.com',
    CONFLUENCE_API_TOKEN: 'atl_secret',
  },
  status: 'enabled',
};
/** What `readSystemMcpStatus` says about a browser-OAuth preset nobody signed in to. */
const OAUTH_NONE = { status: 'none', legacy: false };
const expectedEmpty = () =>
  Object.fromEntries(
    SYSTEM_MCP_PRESETS.map((p) => [p.name, p.oauth ? { configured: false, oauth: OAUTH_NONE } : { configured: false }]),
  );

describe('the registry itself', () => {
  it('holds every built-in preset, in display order', () => {
    expect(SYSTEM_MCP_PRESET_NAMES).toEqual([
      SKILL_HUB_SERVER_NAME,
      ATLASSIAN_SERVER_NAME,
      CIC_SERVER_NAME,
      ASIDE_SERVER_NAME,
    ]);
  });

  it('gives every preset a unique name, and a field unless it signs in through the browser', () => {
    const names = new Set(SYSTEM_MCP_PRESETS.map((p) => p.name));
    expect(names.size).toBe(SYSTEM_MCP_PRESETS.length);
    for (const preset of SYSTEM_MCP_PRESETS) {
      if (preset.oauth) {
        // org-harness-sync §3.8: a log-in button, no form.
        expect(preset.fields, `${preset.name} is OAuth and still asks for fields`).toEqual([]);
        continue;
      }
      if (preset.launcher && preset.fields.length === 0) {
        // skill-hub-builtin §2.8: a local CLI with nothing to type — Connect only.
        continue;
      }
      expect(preset.fields.length, `${preset.name} asks for nothing`).toBeGreaterThan(0);
      // Two fields with one id would silently overwrite each other in the payload.
      const ids = new Set(preset.fields.map((f) => f.id));
      expect(ids.size).toBe(preset.fields.length);
    }
  });

  it('names an i18n key for everything it wants rendered', () => {
    // The UI translates; it never falls back to a raw identifier. A preset that
    // forgot a key would render "systemMcp.presets.x.title" to a user.
    for (const preset of SYSTEM_MCP_PRESETS) {
      expect(preset.titleKey).toMatch(/^systemMcp\./);
      expect(preset.descriptionKey).toMatch(/^systemMcp\./);
      for (const field of preset.fields) {
        expect(field.labelKey).toMatch(/^systemMcp\./);
        expect(field.placeholderKey).toMatch(/^systemMcp\./);
      }
    }
  });

  it('answers with nothing for a name it does not own', () => {
    expect(findSystemMcpPreset('filesystem')).toBeUndefined();
  });

  it('builds an entry whose name is the preset name', () => {
    // The general-list filter, the status reader and `mcp.approve` all key on it;
    // a build that named the entry anything else would strand its own row.
    expect(built(skillHub, { token: 'shub_abc' }).name).toBe(SKILL_HUB_SERVER_NAME);
    expect(built(atlassian, {}).name).toBe(ATLASSIAN_SERVER_NAME);
  });

  it('enables what it builds, because typed credentials ARE the approval', () => {
    // 'proposed' exists for servers an AGENT added. A human who just typed a
    // credential should not then have to approve their own action.
    expect(built(skillHub, { token: 'shub_abc' }).status).toBe('enabled');
    expect(built(atlassian, {}).status).toBe('enabled');
  });

  it('refuses every preset when a required field is blank, naming the field', () => {
    for (const preset of SYSTEM_MCP_PRESETS) {
      for (const field of preset.fields) {
        // Everything filled except this one.
        const fields: Record<string, string> = {};
        for (const other of preset.fields) {
          if (other.id !== field.id) fields[other.id] = other.id === 'username' ? 'a@b.com' : 'x';
        }
        const res = preset.build(fields, { commandPath: UVX });
        expect(res.ok, `${preset.name}/${field.id} was accepted blank`).toBe(false);
        if (res.ok) continue;
        expect(res.errorKey).toBe('systemMcp.fieldRequired');
        expect(res.errorField).toBe(field.id);
      }
    }
  });

  it('round-trips its own build through readStoredFields', () => {
    // This is what makes "blank keeps the stored secret" work: the reader must
    // recover exactly what the builder wrote, or an edit of one field would
    // rewrite the entry with a corrupted copy of the other.
    expect(skillHub.readStoredFields(built(skillHub, { token: 'shub_abc' }))).toEqual({
      token: 'shub_abc',
    });
    // An OAuth preset stores no field, so there is nothing to read back.
    expect(atlassian.readStoredFields(built(atlassian, {}))).toEqual({});
  });

  it('is pure — two builds with the same inputs are indistinguishable', () => {
    expect(built(skillHub, { token: 'shub_x' })).toEqual(built(skillHub, { token: 'shub_x' }));
    expect(built(atlassian, {})).toEqual(built(atlassian, {}));
  });
});

describe('normalizeBearerToken', () => {
  it('trims the whitespace a paste drags in', () => {
    expect(normalizeBearerToken('  shub_abc123\n')).toBe('shub_abc123');
  });

  it('strips a leading Bearer the user copied with the token', () => {
    // The failure this prevents: `Bearer Bearer shub_…`, which the hub rejects
    // with a 401 that reads like a bad token rather than a bad paste.
    expect(normalizeBearerToken('Bearer shub_abc123')).toBe('shub_abc123');
    expect(normalizeBearerToken('bearer   shub_abc123  ')).toBe('shub_abc123');
    expect(normalizeBearerToken('BEARER\tshub_abc123')).toBe('shub_abc123');
  });

  it('leaves a token that merely CONTAINS the word alone', () => {
    // Only a leading prefix is a prefix. Cutting mid-token would corrupt a
    // perfectly good credential and be near-impossible to diagnose.
    expect(normalizeBearerToken('shub_bearer_of_keys')).toBe('shub_bearer_of_keys');
  });

  it('reads an empty paste as empty rather than inventing something', () => {
    expect(normalizeBearerToken('   ')).toBe('');
    expect(normalizeBearerToken('Bearer   ')).toBe('');
  });
});

describe('the skill-hub preset', () => {
  it('assembles the whole entry from the token alone', () => {
    expect(built(skillHub, { token: 'shub_abc123' })).toEqual({
      name: SKILL_HUB_SERVER_NAME,
      transport: 'http',
      url: DEFAULT_SKILL_HUB_URL,
      headers: { Authorization: 'Bearer shub_abc123' },
      status: 'enabled',
    });
  });

  it('prefixes Bearer exactly once, however the token arrived', () => {
    const auth = (fields: Record<string, string>) => {
      const entry = built(skillHub, fields);
      return entry.transport === 'stdio' ? undefined : entry.headers?.Authorization;
    };
    expect(auth({ token: 'shub_abc123' })).toBe('Bearer shub_abc123');
    expect(auth({ token: 'Bearer shub_abc123' })).toBe('Bearer shub_abc123');
    expect(auth({ token: '  bearer shub_abc123 ' })).toBe('Bearer shub_abc123');
  });

  it('takes a URL override when one is passed', () => {
    const entry = built(skillHub, { token: 'shub_abc' }, { url: 'https://staging.internal/mcp' });
    expect(entry.transport === 'http' && entry.url).toBe('https://staging.internal/mcp');
  });

  it('falls back to the built-in URL for a blank override', () => {
    // The override reaches this from a settings row that may exist and be empty;
    // '' must mean "not overridden", not "no URL".
    const entry = built(skillHub, { token: 'shub_abc' }, { url: '   ' });
    expect(entry.transport === 'http' && entry.url).toBe(DEFAULT_SKILL_HUB_URL);
  });

  it('exposes nothing as a non-secret field — the token is all there is', () => {
    expect(readNonSecretFields(skillHub, built(skillHub, { token: 'shub_abc' }))).toEqual({});
  });

  it('ignores a launcher it does not have', () => {
    // http presets have no command to resolve; a build must not start demanding
    // one just because the registry supports launchers.
    expect(skillHub.launcher).toBeUndefined();
    expect(skillHub.build({ token: 'shub_abc' }).ok).toBe(true);
  });
});

describe('the atlassian preset (browser OAuth, org-harness-sync §3.8)', () => {
  it('builds the official remote MCP over http, signed in with OAuth', () => {
    expect(built(atlassian, {})).toEqual({
      name: ATLASSIAN_SERVER_NAME,
      transport: 'http',
      url: ATLASSIAN_MCP_URL,
      auth: 'oauth',
      status: 'enabled',
    });
  });

  it('asks for nothing, launches nothing, and switches no built-in bundle', () => {
    expect(atlassian.oauth).toBe(true);
    expect(atlassian.fields).toEqual([]);
    expect(atlassian.launcher).toBeUndefined();
    // `confluence-upload` is withdrawn (§4.4): the preset no longer owns a bundle.
    expect(atlassian.harnessBundle).toBeUndefined();
  });

  it('ignores whatever a client sends — there is no field to fill', () => {
    expect(built(atlassian, { username: 'lee@altimedia.com', apiToken: 'atl_secret' })).toEqual(built(atlassian, {}));
  });

  it('reads NOTHING back from the old API-token row — not the email, not the token', () => {
    expect(atlassian.readStoredFields(LEGACY_ATLASSIAN)).toEqual({});
    expect(readNonSecretFields(atlassian, LEGACY_ATLASSIAN)).toEqual({});
  });
});

describe('the cic preset', () => {
  it('REFUSES to build without a token, naming the field', () => {
    // An entry carrying `Authorization: Bearer ` would read as connected in the
    // settings row and 401 on the first research turn — and, worse here, it would
    // switch on a skill whose subagent then has no working tools.
    const res = cic.build({ token: '   ' });
    expect(res.ok).toBe(false);
    expect(!res.ok && res.errorField).toBe('token');
    expect(!res.ok && res.errorKey).toBe('systemMcp.fieldRequired');
  });

  it('assembles the whole HTTP entry from the token alone', () => {
    const entry = built(cic, { token: CIC_TOKEN });
    expect(entry).toEqual({
      name: 'cic',
      transport: 'http',
      url: DEFAULT_CIC_URL,
      headers: { Authorization: `Bearer ${CIC_TOKEN}` },
      status: 'enabled',
    });
  });

  it('is named `cic` exactly — the built-in subagent addresses its tools by it', () => {
    // `confluence-researcher` declares `tools: mcp__cic__find_docs, ...`, which
    // resolves to `cic__find_docs` and nothing else. Rename the server and the
    // subagent runs with an empty toolset, reporting only its own failure.
    expect(CIC_SERVER_NAME).toBe('cic');
    expect(built(cic, { token: CIC_TOKEN }).name).toBe('cic');
  });

  it('prefixes Bearer exactly once, however the token was pasted', () => {
    for (const typed of [CIC_TOKEN, `  ${CIC_TOKEN}  `, `Bearer ${CIC_TOKEN}`, `bearer ${CIC_TOKEN}`]) {
      const entry = built(cic, { token: typed });
      expect(entry.transport === 'http' && entry.headers?.Authorization).toBe(
        `Bearer ${CIC_TOKEN}`,
      );
    }
  });

  it('takes a URL override, and defaults without one', () => {
    const overridden = built(cic, { token: CIC_TOKEN }, { url: 'https://staging.internal/cic/mcp' });
    expect(overridden.transport === 'http' && overridden.url).toBe(
      'https://staging.internal/cic/mcp',
    );
    const blank = built(cic, { token: CIC_TOKEN }, { url: '   ' });
    expect(blank.transport === 'http' && blank.url).toBe(DEFAULT_CIC_URL);
  });

  it('NEVER hands the token back — there is nothing non-secret to show', () => {
    const entry = built(cic, { token: CIC_TOKEN });
    expect(readNonSecretFields(cic, entry)).toEqual({});
    expect(JSON.stringify(readSystemMcpStatus(fakeStore([entry])))).not.toContain(CIC_TOKEN);
  });

  it('reads its own token back on the SERVER side, so an edit does not wipe it', () => {
    const entry = built(cic, { token: CIC_TOKEN });
    expect(cic.readStoredFields(entry)).toEqual({ token: CIC_TOKEN });
    expect(mergeSystemMcpFields(cic, entry, { token: '' })).toEqual({ token: CIC_TOKEN });
  });

  it('needs no launcher — it is HTTP, like skill-hub', () => {
    expect(cic.launcher).toBeUndefined();
    expect(built(cic, { token: CIC_TOKEN }).transport).toBe('http');
  });
});

describe('readPresetUrl', () => {
  it('answers the built-in URL when nothing is overridden', () => {
    expect(readPresetUrl(fakeStore(), skillHub)).toBe(DEFAULT_SKILL_HUB_URL);
    expect(readPresetUrl(fakeStore(), atlassian)).toBe(ATLASSIAN_MCP_URL);
    expect(readPresetUrl(fakeStore(), cic)).toBe(DEFAULT_CIC_URL);
    expect(readPresetUrl(fakeStore([], { [CIC_URL_KEY]: 'https://staging/cic/mcp' }), cic)).toBe(
      'https://staging/cic/mcp',
    );
  });

  it('answers each preset own override key', () => {
    const store = fakeStore([], {
      [SKILL_HUB_URL_KEY]: 'https://staging.internal/mcp',
      [ATLASSIAN_URL_KEY]: 'https://other.atlassian.net/wiki',
    });
    expect(readPresetUrl(store, skillHub)).toBe('https://staging.internal/mcp');
    // Atlassian's legacy key held a Confluence site, never the MCP address.
    expect(readPresetUrl(store, atlassian)).toBe(ATLASSIAN_MCP_URL);
  });

  it('answers the org package address between the override and the constant (org-harness-sync §3.10)', () => {
    const v2 = 'https://mcp.atlassian.com/v2/mcp?tools=all';
    const store = fakeStore([], {
      'harness.org.mcp.atlassian.url': v2,
      'harness.org.mcp.cic.url': 'https://cic2.altimedia.com/mcp',
    });
    expect(readPresetUrl(store, atlassian)).toBe(v2);
    expect(readPresetUrl(store, cic)).toBe('https://cic2.altimedia.com/mcp');
    expect(readPresetUrl(store, skillHub)).toBe(DEFAULT_SKILL_HUB_URL);
    // The user's own override still wins.
    const mine = fakeStore([], { 'harness.org.mcp.cic.url': 'https://cic2.altimedia.com/mcp', [CIC_URL_KEY]: 'https://mine/mcp' });
    expect(readPresetUrl(mine, cic)).toBe('https://mine/mcp');
    // The Atlassian preset builds the row with the address it is handed.
    expect(atlassian.build({}, { url: v2 })).toMatchObject({ ok: true, entry: { url: v2, auth: 'oauth' } });
  });

  it('treats a blank override as absent', () => {
    expect(readPresetUrl(fakeStore([], { [SKILL_HUB_URL_KEY]: '  ' }), skillHub)).toBe(
      DEFAULT_SKILL_HUB_URL,
    );
  });
});

describe('readSystemMcpStatus', () => {
  it('answers for EVERY preset, configured or not', () => {
    // A map missing a key would render as a blank row rather than as "not
    // connected", so absence is stated explicitly. Derived from the REGISTRY, so a
    // fourth preset is covered by this case without anyone remembering to add it.
    expect(readSystemMcpStatus(fakeStore())).toEqual(expectedEmpty());
  });

  it('reads enabled once an entry exists, per preset independently', () => {
    const store = fakeStore([built(skillHub, { token: 'shub_abc' })]);
    const status = readSystemMcpStatus(store);
    expect(status[SKILL_HUB_SERVER_NAME]).toEqual({ configured: true, status: 'enabled' });
    expect(status[ATLASSIAN_SERVER_NAME]).toEqual({ configured: false, oauth: OAUTH_NONE });
  });

  it('reports the old API-token row as configured-but-legacy, with nothing from it', () => {
    const store = fakeStore([LEGACY_ATLASSIAN]);
    const status = readSystemMcpStatus(store)[ATLASSIAN_SERVER_NAME];
    expect(status).toEqual({ configured: true, status: 'enabled', oauth: { status: 'none', legacy: true } });
    // The serialized status is the thing that crosses the wire.
    expect(JSON.stringify(status)).not.toContain('atl_secret');
    expect(JSON.stringify(status)).not.toContain('lee@altimedia.com');
  });

  it('reports the sign-in of a browser-OAuth preset', () => {
    const store = fakeStore([built(atlassian, {})], {
      'mcp.oauth.atlassian': JSON.stringify({
        v: 1,
        state: 'ok',
        client: { client_id: 'c' },
        tokens: { access_token: 'secret_access', token_type: 'Bearer', obtained_at: 1 },
      }),
    });
    const status = readSystemMcpStatus(store)[ATLASSIAN_SERVER_NAME];
    expect(status).toEqual({ configured: true, status: 'enabled', oauth: { status: 'connected', legacy: false } });
    expect(JSON.stringify(status)).not.toContain('secret_access');
  });

  it('omits nonSecretFields entirely when there is nothing to show', () => {
    const store = fakeStore([built(skillHub, { token: 'shub_abc' })]);
    expect(readSystemMcpStatus(store)[SKILL_HUB_SERVER_NAME]).not.toHaveProperty('nonSecretFields');
  });

  it('reports an agent-proposed entry as proposed, not as connected', () => {
    // `naby_add_mcp` can propose a server under either preset name. It is
    // configured — the row exists — but it is NOT running until a human approves
    // it, and saying "connected" there would be the one lie that matters.
    const store = fakeStore([
      { name: SKILL_HUB_SERVER_NAME, transport: 'http', url: DEFAULT_SKILL_HUB_URL, status: 'proposed' },
      { name: ATLASSIAN_SERVER_NAME, transport: 'stdio', command: UVX, status: 'proposed' },
    ]);
    const status = readSystemMcpStatus(store);
    expect(status[SKILL_HUB_SERVER_NAME]?.status).toBe('proposed');
    expect(status[ATLASSIAN_SERVER_NAME]?.status).toBe('proposed');
  });

  it('treats a status-less legacy entry as enabled', () => {
    // The store leaves `status` off an ordinary entry; only a proposal carries it.
    const store = fakeStore([
      { name: SKILL_HUB_SERVER_NAME, transport: 'http', url: DEFAULT_SKILL_HUB_URL },
    ]);
    expect(readSystemMcpStatus(store)[SKILL_HUB_SERVER_NAME]).toEqual({
      configured: true,
      status: 'enabled',
    });
  });

  it('ignores every other server in the registry', () => {
    const store = fakeStore([
      { name: 'filesystem', transport: 'stdio', command: 'npx' },
      { name: 'weather', transport: 'http', url: 'https://example.com/mcp' },
    ]);
    expect(readSystemMcpStatus(store)).toEqual(expectedEmpty());
  });
});

describe('mergeSystemMcpFields', () => {
  it('keeps a stored secret the user did not retype', () => {
    // THE FAILURE THIS PREVENTS: an edit with the token box left blank (as it
    // always is — the value cannot be shown) would otherwise rebuild the entry
    // with an empty token and silently break the connection.
    const stored = built(cic, { token: CIC_TOKEN });
    expect(mergeSystemMcpFields(cic, stored, { token: '' })).toEqual({ token: CIC_TOKEN });
  });

  it('replaces a secret the user DID retype', () => {
    const stored = built(cic, { token: CIC_TOKEN });
    expect(mergeSystemMcpFields(cic, stored, { token: 'cic_rotated' })).toEqual({ token: 'cic_rotated' });
  });

  it('treats whitespace as blank rather than as a new value', () => {
    const stored = built(skillHub, { token: 'shub_abc' });
    expect(mergeSystemMcpFields(skillHub, stored, { token: '   ' })).toEqual({ token: 'shub_abc' });
  });

  it('starts from nothing when the preset was never configured', () => {
    expect(mergeSystemMcpFields(skillHub, undefined, { token: 'shub_new' })).toEqual({
      token: 'shub_new',
    });
    expect(mergeSystemMcpFields(skillHub, undefined, {})).toEqual({});
  });

  it('ignores keys the preset does not declare', () => {
    // The payload comes from a client; a field the preset never asked for must
    // not reach `build` and must not survive into a stored entry.
    const merged = mergeSystemMcpFields(skillHub, undefined, {
      token: 'shub_new',
      somethingElse: 'x',
    });
    expect(merged).toEqual({ token: 'shub_new' });
    // Nor into a browser-OAuth preset, which declares none.
    expect(mergeSystemMcpFields(atlassian, LEGACY_ATLASSIAN, { apiToken: 'x' })).toEqual({});
  });
});

describe('the aside preset (local CLI over stdio, skill-hub-builtin §2.8)', () => {
  const aside = findSystemMcpPreset(ASIDE_SERVER_NAME)!;
  const ASIDE = '/usr/local/bin/aside';

  it('is a field-less launcher preset that switches no bundle', () => {
    expect(aside.fields).toEqual([]);
    expect(aside.launcher).toBe('aside');
    expect(aside.oauth).toBeUndefined();
    expect(aside.harnessBundle).toBeUndefined();
    expect(aside.ownsOrgHarnessKey).toBeUndefined();
    expect(launcherPresets().map((p) => p.name)).toEqual([ASIDE_SERVER_NAME]);
  });

  it('assembles `<resolved aside> mcp` over stdio, enabled', () => {
    expect(built(aside, {}, { commandPath: ASIDE })).toEqual({
      name: ASIDE_SERVER_NAME,
      transport: 'stdio',
      command: ASIDE,
      args: ['mcp'],
      status: 'enabled',
    });
  });

  it('on Windows runs aside.exe directly and wraps aside.cmd in cmd.exe /d /c', () => {
    const comSpec = 'C:\\Windows\\System32\\cmd.exe';
    const exe = 'C:\\Users\\me\\.local\\bin\\aside.exe';
    const shim = 'C:\\Users\\me\\AppData\\Roaming\\npm\\aside.cmd';
    const direct = built(aside, {}, { commandPath: exe, platform: 'win32', comSpec });
    expect(direct).toMatchObject({ transport: 'stdio', command: exe, args: ['mcp'] });
    const wrapped = built(aside, {}, { commandPath: shim, platform: 'win32', comSpec });
    expect(wrapped).toMatchObject({ transport: 'stdio', command: comSpec, args: ['/d', '/c', shim, 'mcp'] });
    const refused = aside.build({}, { commandPath: 'C:\\Program Files (x86)\\aside.cmd', platform: 'win32' });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.errorKey).toBe('systemMcp.cli.shimPath');
  });

  it('ignores whatever fields a client sends', () => {
    expect(built(aside, { token: 'x' }, { commandPath: ASIDE })).toEqual(
      built(aside, {}, { commandPath: ASIDE }),
    );
  });

  it('REFUSES to build when the CLI did not resolve', () => {
    for (const opts of [undefined, {}, { commandPath: '  ' }]) {
      const res = aside.build({}, opts);
      expect(res.ok).toBe(false);
      if (res.ok) continue;
      expect(res.errorKey).toBe('systemMcp.cli.missing');
    }
  });

  it('has no URL to override', () => {
    expect(readPresetUrl(fakeStore([], { 'aside.url': 'https://x' }), aside)).toBe('');
  });

  it('carries `cli` in its status only when the caller looked', () => {
    expect(readSystemMcpStatus(fakeStore())[ASIDE_SERVER_NAME]).toEqual({ configured: false });
    const missing = readSystemMcpStatus(fakeStore(), { cli: { [ASIDE_SERVER_NAME]: false } });
    expect(missing[ASIDE_SERVER_NAME]).toEqual({ configured: false, cli: { found: false } });
    // A non-launcher preset never takes a `cli` answer, even if one is passed.
    const stray = readSystemMcpStatus(fakeStore(), { cli: { [SKILL_HUB_SERVER_NAME]: true } });
    expect(stray[SKILL_HUB_SERVER_NAME]).toEqual({ configured: false });
  });

  it('exec only (2026-12-18): its state is two settings, not a row', () => {
    const on = readSystemMcpStatus(fakeStore([], { 'aside.enabled': 'true', 'aside.command': '/opt/bin/aside' }), { cli: { aside: true } });
    expect(on[ASIDE_SERVER_NAME]).toEqual({ configured: true, status: 'enabled', cli: { found: true } });
    const off = readSystemMcpStatus(fakeStore([], { 'aside.enabled': 'false', 'aside.command': '/opt/bin/aside' }));
    expect(off[ASIDE_SERVER_NAME]).toEqual({ configured: true, status: 'disabled' });
    expect(readSystemMcpStatus(fakeStore([]))[ASIDE_SERVER_NAME]).toEqual({ configured: false });
    expect(SYSTEM_MCP_PRESET_NAMES).toContain('aside');
    expect(findSystemMcpPreset('aside')!.execOnly).toBe(true);
  });
});
