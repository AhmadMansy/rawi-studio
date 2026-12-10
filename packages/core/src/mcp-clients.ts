/**
 * MCP client setup: snippets and config-file installers for the common MCP clients, so Rawi's MCP server
 * (stdio: `node <cli.ts> mcp`; Streamable HTTP: `http://127.0.0.1:<port>/mcp` with `Authorization: Bearer`)
 * can be connected from any of them. Pure Node (fs, os, path) plus `yaml`; no Electron.
 *
 * Formats and paths, checked against each client's official docs on 2026-12-10:
 *
 * - Claude Code (code.claude.com/docs/en/mcp): command only. stdio:
 *   `claude mcp add --env K=V --transport stdio --scope user <name> -- <cmd> <args...>`; HTTP:
 *   `claude mcp add --transport http --scope user <name> <url> --header "Authorization: Bearer <t>"`.
 *   User scope is stored in `~/.claude.json` (`mcpServers`); read only, to tell whether it is installed.
 * - Claude Desktop (modelcontextprotocol.io/docs/develop/connect-local-servers): `claude_desktop_config.json`
 *   in `~/Library/Application Support/Claude` (macOS), `%APPDATA%\Claude` (Windows), `~/.config/Claude`
 *   (Linux); `mcpServers.<name> = { command, args, env }`. Remote servers are added as Connectors in the UI
 *   (they connect from Anthropic's cloud), so a local HTTP server is stdio-only here.
 * - Cursor (cursor.com/docs/context/mcp, which now redirects to docs.grok.com/build/agents-window/mcp):
 *   `~/.cursor/mcp.json`; `mcpServers.<name> = { type: "stdio", command, args, env }` or `{ url, headers }`.
 * - VS Code (code.visualstudio.com/docs/copilot/reference/mcp-configuration): user-profile `mcp.json`
 *   (`Code/User` in `~/Library/Application Support`, `%APPDATA%`, `~/.config`), JSONC, top-level `servers`;
 *   `{ type: "stdio", command, args, env }` or `{ type: "http", url, headers }`. The docs mark this
 *   "Local harness" format deprecated (removal February 2027) in favour of the Copilot file below.
 * - GitHub Copilot (same VS Code page; also Copilot CLI): `$COPILOT_HOME/mcp-config.json`, default
 *   `~/.copilot/mcp-config.json`; `mcpServers.<name> = { type: "stdio"|"http", ..., tools: ["*"] }`.
 * - Windsurf (docs.devin.ai/windsurf/plugins/cascade/mcp; Windsurf became Devin Desktop on 2026-06-02):
 *   editor discovery file `~/.codeium/windsurf/mcp_config.json`; `mcpServers`, stdio `{ command, args,
 *   env }`, remote `{ serverUrl, headers }`.
 * - Devin Desktop / Devin Local / Devin CLI (docs.devin.ai/cli/extensibility/mcp/configuration):
 *   `~/.config/devin/mcp_config.json` (or `$XDG_CONFIG_HOME/devin`), `%APPDATA%\devin\mcp_config.json`;
 *   `mcpServers`, stdio `{ command, args, env }`, remote `{ url, headers, transport: "http" }`.
 * - OpenAI Codex CLI (developers.openai.com/codex/mcp, now learn.chatgpt.com/docs/extend/mcp; env vars page
 *   for CODEX_HOME): `$CODEX_HOME/config.toml`, default `~/.codex/config.toml`; `[mcp_servers.<name>]` with
 *   `command`, `args`, `[mcp_servers.<name>.env]`, or `url` and `http_headers` (static header map).
 * - Gemini CLI (geminicli.com/docs/tools/mcp-server): `~/.gemini/settings.json`; `mcpServers`, stdio
 *   `{ command, args, env }`, Streamable HTTP `{ httpUrl, headers }` (`url` means SSE there).
 * - Zed (zed.dev/docs/ai/mcp, zed.dev/docs/configuring-zed): `~/.config/zed/settings.json` (Linux honours
 *   XDG_CONFIG_HOME), `%APPDATA%\Zed\settings.json`; JSON with comments; `context_servers.<name> =
 *   { command, args, env }` or `{ url, headers }`.
 * - Cline (docs.cline.bot/mcp/configuring-mcp-servers): `mcpServers`, stdio `{ command, args, env, disabled }`,
 *   remote `{ type: "streamableHttp", url, headers, disabled }`. The docs open the file from the UI and do not
 *   print the extension's path; the VS Code global-storage path used here
 *   (`Code/User/globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json`) is the one Cline's
 *   maintainers and many integration guides give. (Cline CLI uses `~/.cline/data/settings/` instead.)
 * - LM Studio (lmstudio.ai/docs/app/mcp, lmstudio.ai/blog/lmstudio-v0.3.17): `~/.lmstudio/mcp.json`,
 *   `%USERPROFILE%\.lmstudio\mcp.json`; "follows Cursor's mcp.json notation": `{ command, args, env }` or
 *   `{ url, headers }`.
 * - Goose (goose-docs.ai/docs/guides/config-files): `~/.config/goose/config.yaml`,
 *   `%APPDATA%\Block\goose\config\config.yaml`; `extensions.<name> = { type: stdio, name, enabled, cmd, args,
 *   envs, env_keys, timeout }` or `{ type: streamable_http, ..., uri, headers }`.
 * - Continue (docs.continue.dev/customize/deep-dives/mcp, /reference, /customize/deep-dives/configuration):
 *   `~/.continue/config.yaml`, `%USERPROFILE%\.continue\config.yaml` (needs `name`, `version`, `schema: v1`);
 *   `mcpServers` is a list of `{ name, type: stdio, command, args, env }` or `{ name, type: streamable-http,
 *   url, requestOptions: { headers } }`.
 * - JetBrains AI Assistant (jetbrains.com/help/ai-assistant/mcp.html): UI only (Settings | Tools | AI Assistant
 *   | Model Context Protocol), paste `{ mcpServers: { <name>: { command, args } } }`. The docs show remote
 *   servers by `url` but no header field, so only stdio is offered.
 * - Junie (junie.jetbrains.com/docs/junie-cli-mcp-configuration.html): `~/.junie/mcp/mcp.json`; `mcpServers`,
 *   `{ command, args, env }` or `{ url, headers }` (no `type`).
 * - opencode (opencode.ai/docs/mcp-servers, opencode.ai/docs/config): `~/.config/opencode/opencode.json(c)`,
 *   JSONC; `mcp.servers.<name> = { type: "local", command: [cmd, ...args], environment }` or
 *   `{ type: "remote", url, headers }`.
 * - Kiro, IDE and CLI (kiro.dev/docs/mcp/configuration): `~/.kiro/settings/mcp.json`; `mcpServers`,
 *   `{ command, args, env, disabled }` or `{ url, headers, disabled }`. Amazon Q Developer CLI was replaced by
 *   Kiro CLI (v1.20, Nov 2025; its `~/.aws/amazonq/mcp.json` moved here), so it has no entry of its own.
 * - Warp (docs.warp.dev/knowledge-and-collaboration/mcp): `~/.warp/.mcp.json`; `mcpServers`,
 *   `{ command, args, env, working_directory }` or `{ url, headers }`.
 * - ChatGPT (help.openai.com, developer mode / apps): UI only and remote only: it needs a public HTTPS MCP
 *   endpoint (or OpenAI's tunnel), so it cannot reach 127.0.0.1 directly.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';

export interface McpLaunch {
  command: string;
  args: string[];
  env?: Record<string, string>;
}
export interface McpHttp {
  url: string;
  token?: string;
}
export interface McpServerSpec {
  name: string;
  stdio?: McpLaunch;
  http?: McpHttp;
}
export type McpTransport = 'stdio' | 'http';
export interface McpPathOptions {
  home?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
}
export interface McpClientInfo {
  id: string;
  label: string;
  docsUrl: string;
  transports: McpTransport[];
  /** Config file this client reads on this OS, or null when it is configured by a command / UI only. */
  configPath(platform?: NodeJS.Platform, home?: string, env?: NodeJS.ProcessEnv): string | null;
  format: 'json' | 'toml' | 'yaml' | 'command' | 'ui';
}
export interface McpSnippet {
  kind: 'json' | 'toml' | 'yaml' | 'command' | 'text';
  text: string;
  path: string | null;
}

// ---------------------------------------------------------------------------------------------------------
// Paths

interface Ctx {
  platform: NodeJS.Platform;
  home: string;
  env: NodeJS.ProcessEnv;
  join: (...parts: string[]) => string;
  appData: string;
  xdgConfig: string;
}

function ctx(opts: McpPathOptions = {}): Ctx {
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const win = platform === 'win32';
  const join = win ? path.win32.join : path.posix.join;
  const home = opts.home ?? (win ? env.USERPROFILE : env.HOME) ?? os.homedir();
  const appData = win
    ? (env.APPDATA ?? join(home, 'AppData', 'Roaming'))
    : platform === 'darwin'
      ? join(home, 'Library', 'Application Support')
      : (env.XDG_CONFIG_HOME ?? join(home, '.config'));
  const xdgConfig = win ? join(home, '.config') : (env.XDG_CONFIG_HOME ?? join(home, '.config'));
  return { platform, home, env, join, appData, xdgConfig };
}

/** VS Code's user folder (`Code/User`) on this OS. */
const vscodeUser = (c: Ctx) => c.join(c.appData, 'Code', 'User');
const codexHome = (c: Ctx) => c.env.CODEX_HOME || c.join(c.home, '.codex');
const copilotHome = (c: Ctx) => c.env.COPILOT_HOME || c.join(c.home, '.copilot');
const zedDir = (c: Ctx) =>
  c.platform === 'win32'
    ? c.join(c.appData, 'Zed')
    : c.platform === 'darwin'
      ? c.join(c.home, '.config', 'zed')
      : c.join(c.xdgConfig, 'zed');
const devinDir = (c: Ctx) => (c.platform === 'win32' ? c.join(c.appData, 'devin') : c.join(c.xdgConfig, 'devin'));
const gooseDir = (c: Ctx) =>
  c.platform === 'win32' ? c.join(c.appData, 'Block', 'goose', 'config') : c.join(c.xdgConfig, 'goose');
const opencodeDir = (c: Ctx) => c.join(c.xdgConfig, 'opencode');

// ---------------------------------------------------------------------------------------------------------
// Client table

type Entry = Record<string, unknown>;

interface Spec {
  id: string;
  label: string;
  docsUrl: string;
  transports: McpTransport[];
  format: McpClientInfo['format'];
  /** File the user edits (json/toml/yaml clients). */
  path?: (c: Ctx) => string;
  /** File a command/ui client keeps its servers in, read only (for mcpInstalled). */
  readPath?: (c: Ctx) => string;
  /** Folders whose existence means the client is installed. */
  detect: (c: Ctx) => string[];
  /** JSON: key path of the object that holds the servers. */
  key?: string[];
  stdio?: (l: McpLaunch, name: string) => Entry;
  http?: (h: McpHttp, name: string) => Entry;
}

const withEnv = (l: McpLaunch): Entry => (l.env && Object.keys(l.env).length ? { env: l.env } : {});
const auth = (h: McpHttp): Record<string, string> | undefined =>
  h.token ? { Authorization: `Bearer ${h.token}` } : undefined;
const withHeaders = (h: McpHttp, field = 'headers'): Entry => {
  const a = auth(h);
  return a ? { [field]: a } : {};
};
const plainStdio = (l: McpLaunch): Entry => ({ command: l.command, args: l.args, ...withEnv(l) });
const plainHttp = (h: McpHttp): Entry => ({ url: h.url, ...withHeaders(h) });

const SPECS: Spec[] = [
  {
    id: 'claude-code',
    label: 'Claude Code',
    docsUrl: 'https://code.claude.com/docs/en/mcp',
    transports: ['stdio', 'http'],
    format: 'command',
    readPath: (c) => c.join(c.home, '.claude.json'),
    detect: (c) => [c.join(c.home, '.claude'), c.join(c.home, '.claude.json')],
  },
  {
    id: 'claude-desktop',
    label: 'Claude Desktop',
    docsUrl: 'https://modelcontextprotocol.io/docs/develop/connect-local-servers',
    transports: ['stdio'],
    format: 'json',
    path: (c) => c.join(c.appData, 'Claude', 'claude_desktop_config.json'),
    detect: (c) => [c.join(c.appData, 'Claude')],
    key: ['mcpServers'],
    stdio: plainStdio,
  },
  {
    id: 'cursor',
    label: 'Cursor',
    docsUrl: 'https://cursor.com/docs/context/mcp',
    transports: ['stdio', 'http'],
    format: 'json',
    path: (c) => c.join(c.home, '.cursor', 'mcp.json'),
    detect: (c) => [c.join(c.home, '.cursor')],
    key: ['mcpServers'],
    stdio: (l) => ({ type: 'stdio', ...plainStdio(l) }),
    http: plainHttp,
  },
  {
    id: 'vscode',
    label: 'VS Code',
    docsUrl: 'https://code.visualstudio.com/docs/copilot/reference/mcp-configuration',
    transports: ['stdio', 'http'],
    format: 'json',
    path: (c) => c.join(vscodeUser(c), 'mcp.json'),
    detect: (c) => [vscodeUser(c)],
    key: ['servers'],
    stdio: (l) => ({ type: 'stdio', ...plainStdio(l) }),
    http: (h) => ({ type: 'http', ...plainHttp(h) }),
  },
  {
    id: 'copilot',
    label: 'GitHub Copilot (VS Code agent, Copilot CLI)',
    docsUrl: 'https://code.visualstudio.com/docs/copilot/reference/mcp-configuration',
    transports: ['stdio', 'http'],
    format: 'json',
    path: (c) => c.join(copilotHome(c), 'mcp-config.json'),
    detect: (c) => [copilotHome(c)],
    key: ['mcpServers'],
    stdio: (l) => ({ type: 'stdio', ...plainStdio(l), tools: ['*'] }),
    http: (h) => ({ type: 'http', ...plainHttp(h), tools: ['*'] }),
  },
  {
    id: 'windsurf',
    label: 'Windsurf',
    docsUrl: 'https://docs.devin.ai/windsurf/plugins/cascade/mcp',
    transports: ['stdio', 'http'],
    format: 'json',
    path: (c) => c.join(c.home, '.codeium', 'windsurf', 'mcp_config.json'),
    detect: (c) => [c.join(c.home, '.codeium', 'windsurf')],
    key: ['mcpServers'],
    stdio: plainStdio,
    http: (h) => ({ serverUrl: h.url, ...withHeaders(h) }),
  },
  {
    id: 'devin',
    label: 'Devin Desktop / Devin CLI',
    docsUrl: 'https://docs.devin.ai/cli/extensibility/mcp/configuration',
    transports: ['stdio', 'http'],
    format: 'json',
    path: (c) => c.join(devinDir(c), 'mcp_config.json'),
    detect: (c) => [devinDir(c)],
    key: ['mcpServers'],
    stdio: plainStdio,
    http: (h) => ({ ...plainHttp(h), transport: 'http' }),
  },
  {
    id: 'codex',
    label: 'OpenAI Codex',
    docsUrl: 'https://developers.openai.com/codex/mcp',
    transports: ['stdio', 'http'],
    format: 'toml',
    path: (c) => c.join(codexHome(c), 'config.toml'),
    detect: (c) => [codexHome(c)],
  },
  {
    id: 'gemini',
    label: 'Gemini CLI',
    docsUrl: 'https://geminicli.com/docs/tools/mcp-server/',
    transports: ['stdio', 'http'],
    format: 'json',
    path: (c) => c.join(c.home, '.gemini', 'settings.json'),
    detect: (c) => [c.join(c.home, '.gemini')],
    key: ['mcpServers'],
    stdio: plainStdio,
    http: (h) => ({ httpUrl: h.url, ...withHeaders(h) }),
  },
  {
    id: 'zed',
    label: 'Zed',
    docsUrl: 'https://zed.dev/docs/ai/mcp',
    transports: ['stdio', 'http'],
    format: 'json',
    path: (c) => c.join(zedDir(c), 'settings.json'),
    detect: (c) => [zedDir(c)],
    key: ['context_servers'],
    stdio: plainStdio,
    http: plainHttp,
  },
  {
    id: 'cline',
    label: 'Cline (VS Code)',
    docsUrl: 'https://docs.cline.bot/mcp/configuring-mcp-servers',
    transports: ['stdio', 'http'],
    format: 'json',
    path: (c) =>
      c.join(vscodeUser(c), 'globalStorage', 'saoudrizwan.claude-dev', 'settings', 'cline_mcp_settings.json'),
    detect: (c) => [c.join(vscodeUser(c), 'globalStorage', 'saoudrizwan.claude-dev')],
    key: ['mcpServers'],
    stdio: (l) => ({ ...plainStdio(l), disabled: false }),
    http: (h) => ({ type: 'streamableHttp', ...plainHttp(h), disabled: false }),
  },
  {
    id: 'lmstudio',
    label: 'LM Studio',
    docsUrl: 'https://lmstudio.ai/docs/app/mcp',
    transports: ['stdio', 'http'],
    format: 'json',
    path: (c) => c.join(c.home, '.lmstudio', 'mcp.json'),
    detect: (c) => [c.join(c.home, '.lmstudio')],
    key: ['mcpServers'],
    stdio: plainStdio,
    http: plainHttp,
  },
  {
    id: 'goose',
    label: 'Goose',
    docsUrl: 'https://goose-docs.ai/docs/guides/config-files',
    transports: ['stdio', 'http'],
    format: 'yaml',
    path: (c) => c.join(gooseDir(c), 'config.yaml'),
    detect: (c) => [gooseDir(c)],
    stdio: (l, name) => ({
      type: 'stdio',
      name,
      enabled: true,
      cmd: l.command,
      args: l.args,
      envs: l.env ?? {},
      env_keys: [],
      timeout: 300,
    }),
    http: (h, name) => ({
      type: 'streamable_http',
      name,
      enabled: true,
      uri: h.url,
      headers: auth(h) ?? {},
      envs: {},
      env_keys: [],
      timeout: 300,
    }),
  },
  {
    id: 'continue',
    label: 'Continue',
    docsUrl: 'https://docs.continue.dev/customize/deep-dives/mcp',
    transports: ['stdio', 'http'],
    format: 'yaml',
    path: (c) => c.join(c.home, '.continue', 'config.yaml'),
    detect: (c) => [c.join(c.home, '.continue')],
    stdio: (l, name) => ({ name, type: 'stdio', ...plainStdio(l) }),
    http: (h, name) => {
      const a = auth(h);
      return { name, type: 'streamable-http', url: h.url, ...(a ? { requestOptions: { headers: a } } : {}) };
    },
  },
  {
    id: 'jetbrains',
    label: 'JetBrains AI Assistant',
    docsUrl: 'https://www.jetbrains.com/help/ai-assistant/mcp.html',
    transports: ['stdio'],
    format: 'ui',
    detect: (c) => [c.join(c.appData, 'JetBrains')],
    key: ['mcpServers'],
    stdio: plainStdio,
  },
  {
    id: 'junie',
    label: 'JetBrains Junie',
    docsUrl: 'https://junie.jetbrains.com/docs/junie-cli-mcp-configuration.html',
    transports: ['stdio', 'http'],
    format: 'json',
    path: (c) => c.join(c.home, '.junie', 'mcp', 'mcp.json'),
    detect: (c) => [c.join(c.home, '.junie')],
    key: ['mcpServers'],
    stdio: plainStdio,
    http: plainHttp,
  },
  {
    id: 'opencode',
    label: 'opencode',
    docsUrl: 'https://opencode.ai/docs/mcp-servers/',
    transports: ['stdio', 'http'],
    format: 'json',
    path: (c) => {
      const jsonc = c.join(opencodeDir(c), 'opencode.jsonc');
      const json = c.join(opencodeDir(c), 'opencode.json');
      return !fs.existsSync(json) && fs.existsSync(jsonc) ? jsonc : json;
    },
    detect: (c) => [opencodeDir(c)],
    key: ['mcp', 'servers'],
    stdio: (l) => ({
      type: 'local',
      command: [l.command, ...l.args],
      ...(l.env && Object.keys(l.env).length ? { environment: l.env } : {}),
    }),
    http: (h) => ({ type: 'remote', ...plainHttp(h) }),
  },
  {
    id: 'kiro',
    label: 'Kiro (IDE and CLI)',
    docsUrl: 'https://kiro.dev/docs/mcp/configuration/',
    transports: ['stdio', 'http'],
    format: 'json',
    path: (c) => c.join(c.home, '.kiro', 'settings', 'mcp.json'),
    detect: (c) => [c.join(c.home, '.kiro')],
    key: ['mcpServers'],
    stdio: (l) => ({ ...plainStdio(l), disabled: false }),
    http: (h) => ({ ...plainHttp(h), disabled: false }),
  },
  {
    id: 'warp',
    label: 'Warp',
    docsUrl: 'https://docs.warp.dev/knowledge-and-collaboration/mcp',
    transports: ['stdio', 'http'],
    format: 'json',
    path: (c) => c.join(c.home, '.warp', '.mcp.json'),
    detect: (c) => [c.join(c.home, '.warp')],
    key: ['mcpServers'],
    stdio: plainStdio,
    http: plainHttp,
  },
  {
    id: 'chatgpt',
    label: 'ChatGPT',
    docsUrl: 'https://help.openai.com/en/articles/12584461-developer-mode-apps-and-full-mcp-connectors-in-chatgpt-beta',
    transports: ['http'],
    format: 'ui',
    detect: (c) => (c.platform === 'darwin' ? ['/Applications/ChatGPT.app', c.join(c.appData, 'com.openai.chat')] : []),
  },
];

function spec(id: string): Spec {
  const s = SPECS.find((x) => x.id === id);
  if (!s) throw new Error(`Unknown MCP client: ${id}`);
  return s;
}

export const MCP_CLIENTS: McpClientInfo[] = SPECS.map((s) => ({
  id: s.id,
  label: s.label,
  docsUrl: s.docsUrl,
  transports: [...s.transports],
  format: s.format,
  configPath: (platform, home, env) => (s.path ? s.path(ctx({ platform, home, env })) : null),
}));

// ---------------------------------------------------------------------------------------------------------
// Snippets

function pickTransport(s: Spec, server: McpServerSpec, transport?: McpTransport): McpTransport {
  if (transport) return transport;
  if (server.stdio && s.transports.includes('stdio')) return 'stdio';
  if (server.http && s.transports.includes('http')) return 'http';
  return server.stdio ? 'stdio' : 'http';
}

function entryFor(s: Spec, server: McpServerSpec, transport: McpTransport): Entry {
  if (transport === 'stdio') {
    if (!server.stdio) throw new Error('No stdio launch given for the MCP server');
    if (!s.stdio) throw new Error(`${s.label} does not support stdio MCP servers`);
    return s.stdio(server.stdio, server.name);
  }
  if (!server.http) throw new Error('No HTTP address given for the MCP server');
  if (!s.http) throw new Error(`${s.label} cannot connect to a local HTTP MCP server`);
  return s.http(server.http, server.name);
}

/** Quote one shell argument (POSIX sh, or cmd/PowerShell on Windows). */
function shellArg(arg: string, platform: NodeJS.Platform): string {
  if (/^[A-Za-z0-9_\-./:=@%+,]+$/.test(arg)) return arg;
  if (platform === 'win32') return `"${arg.replace(/"/g, '""')}"`;
  return `"${arg.replace(/(["\\$`])/g, '\\$1')}"`;
}

function claudeCommand(server: McpServerSpec, transport: McpTransport, platform: NodeJS.Platform): string {
  const q = (a: string) => shellArg(a, platform);
  if (transport === 'stdio') {
    const l = server.stdio;
    if (!l) throw new Error('No stdio launch given for the MCP server');
    const env = Object.entries(l.env ?? {}).flatMap(([k, v]) => ['--env', q(`${k}=${v}`)]);
    // --env takes several values, so another option must sit between it and the name (Claude Code docs).
    return [
      'claude mcp add',
      ...env,
      '--transport stdio --scope user',
      q(server.name),
      '--',
      q(l.command),
      ...l.args.map(q),
    ].join(' ');
  }
  const h = server.http;
  if (!h) throw new Error('No HTTP address given for the MCP server');
  const header = h.token ? ['--header', q(`Authorization: Bearer ${h.token}`)] : [];
  return ['claude mcp add --transport http --scope user', q(server.name), q(h.url), ...header].join(' ');
}

function nest(keys: string[], leaf: unknown): unknown {
  return keys.reduceRight<unknown>((acc, k) => ({ [k]: acc }), leaf);
}

/** Text the user can paste: a JSON/TOML/YAML snippet or a shell command, for this client and transport. */
export function mcpSnippet(
  clientId: string,
  server: McpServerSpec,
  transport?: McpTransport,
  opts: McpPathOptions = {},
): McpSnippet {
  const s = spec(clientId);
  const c = ctx(opts);
  const t = pickTransport(s, server, transport);
  const file = s.path ? s.path(c) : null;
  if (!s.transports.includes(t)) {
    const other = t === 'http' ? 'stdio' : 'HTTP';
    const text =
      s.id === 'chatgpt'
        ? 'ChatGPT connects only to remote MCP servers at a public HTTPS address (Settings > Apps, developer mode). ' +
          'A server on this computer needs an HTTPS tunnel first.'
        : `${s.label} cannot use a local ${t === 'http' ? 'HTTP' : 'stdio'} MCP server here; use the ${other} setup.`;
    return { kind: 'text', text, path: file };
  }
  if (s.id === 'chatgpt') {
    const url = server.http?.url ?? '';
    return {
      kind: 'text',
      text:
        `ChatGPT connects only to remote MCP servers at a public HTTPS address (Settings > Apps, developer mode). ` +
        `${url} is on this computer, so it needs an HTTPS tunnel first.`,
      path: null,
    };
  }
  if (s.format === 'command') return { kind: 'command', text: claudeCommand(server, t, c.platform), path: null };
  if (s.format === 'toml') return { kind: 'toml', text: codexBlock(server, t, '\n'), path: file };
  if (s.format === 'yaml') {
    const entry = entryFor(s, server, t);
    const doc = s.id === 'continue' ? { mcpServers: [entry] } : { extensions: { [server.name]: entry } };
    return { kind: 'yaml', text: YAML.stringify(doc), path: file };
  }
  const entry = entryFor(s, server, t);
  return {
    kind: 'json',
    text: JSON.stringify(nest(s.key ?? ['mcpServers'], { [server.name]: entry }), null, 2),
    path: file,
  };
}

// ---------------------------------------------------------------------------------------------------------
// Install / uninstall

function readText(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
}

/** Write next to the file and rename, after a .bak copy of the old one; keeps the old file's mode. */
function writeConfig(file: string, text: string, existed: boolean): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let mode = 0o600;
  if (existed) {
    fs.copyFileSync(file, `${file}.bak`);
    mode = fs.statSync(file).mode & 0o777;
  }
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, { mode });
  fs.renameSync(tmp, file);
}

function editable(clientId: string, opts: McpPathOptions): { s: Spec; file: string } {
  const s = spec(clientId);
  if (!s.path) throw new Error(`${s.label} is set up with a command or in its own settings, not a config file`);
  return { s, file: s.path(ctx(opts)) };
}

/** Is the server already in this client's config? (reads the file; false when no file) */
export function mcpInstalled(clientId: string, name: string, opts: McpPathOptions = {}): boolean {
  const s = spec(clientId);
  const c = ctx(opts);
  const file = s.path?.(c) ?? s.readPath?.(c);
  if (!file) return false;
  const text = readText(file);
  if (text === null || !text.trim()) return false;
  try {
    if (s.format === 'toml') return tomlRanges(text, name).length > 0;
    if (s.format === 'yaml') {
      const doc = YAML.parseDocument(text);
      if (doc.errors.length) return false;
      if (s.id === 'continue') return continueIndex(doc, name) >= 0;
      return doc.hasIn(['extensions', name]);
    }
    let node: unknown = parseJsonc(stripBom(text)).value;
    for (const k of s.key ?? ['mcpServers']) node = isObj(node) ? node[k] : undefined;
    return isObj(node) && Object.hasOwn(node, name);
  } catch {
    return false;
  }
}

/**
 * Add or replace the server entry in the client's config file, keeping every other setting; writes a .bak copy
 * first; creates the file/dirs if missing. Throws for command/ui clients. Returns the path written.
 */
export function installMcp(
  clientId: string,
  server: McpServerSpec,
  transport: McpTransport,
  opts: McpPathOptions = {},
): string {
  const { s, file } = editable(clientId, opts);
  if (!s.transports.includes(transport)) {
    throw new Error(`${s.label} cannot use a local ${transport === 'http' ? 'HTTP' : 'stdio'} MCP server`);
  }
  const old = readText(file);
  let next: string;
  if (s.format === 'toml') {
    next = tomlSet(old ?? '', server.name, codexBlock(server, transport, eolOf(old ?? '')), file);
  } else if (s.format === 'yaml') {
    next = yamlSet(s, old ?? '', server.name, entryFor(s, server, transport), file);
  } else {
    next = jsonSet(old ?? '', s.key ?? ['mcpServers'], server.name, entryFor(s, server, transport), file, s.id);
  }
  writeConfig(file, next, old !== null);
  return file;
}

/** Remove the server entry from the client's config file. Returns false when it was not there. */
export function uninstallMcp(clientId: string, name: string, opts: McpPathOptions = {}): boolean {
  const { s, file } = editable(clientId, opts);
  const old = readText(file);
  if (old === null || !old.trim()) return false;
  let next: string | null;
  if (s.format === 'toml') next = tomlRemove(old, name, file);
  else if (s.format === 'yaml') next = yamlRemove(s, old, name, file);
  else next = jsonRemove(old, s.key ?? ['mcpServers'], name, file);
  if (next === null) return false;
  writeConfig(file, next, true);
  return true;
}

/** Which clients look installed on this machine (their config dir exists). */
export function detectMcpClients(opts: McpPathOptions = {}): string[] {
  const c = ctx(opts);
  return SPECS.filter((s) => s.detect(c).some((p) => fs.existsSync(p))).map((s) => s.id);
}

// ---------------------------------------------------------------------------------------------------------
// JSON / JSONC: a small parser that keeps positions, so edits touch only the server entry and every other
// byte (comments, order, formatting) stays as it was.

interface JNode {
  start: number;
  end: number;
  value: unknown;
  members?: JMember[];
}
interface JMember {
  key: string;
  keyStart: number;
  node: JNode;
  /** Position of the comma after this member, or -1. */
  comma: number;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const stripBom = (t: string) => (t.charCodeAt(0) === 0xfeff ? t.slice(1) : t);
const eolOf = (t: string) => (t.includes('\r\n') ? '\r\n' : '\n');

class JsonSyntaxError extends Error {}

/** Parse JSON with `//` and block comments and trailing commas. Throws JsonSyntaxError with a position only. */
function parseJsonc(text: string): JNode {
  let i = 0;
  const fail = (what: string): never => {
    const line = text.slice(0, i).split('\n').length;
    throw new JsonSyntaxError(`${what} at line ${line}`);
  };
  const ws = () => {
    for (;;) {
      const ch = text[i];
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') i++;
      else if (ch === '/' && text[i + 1] === '/') {
        while (i < text.length && text[i] !== '\n') i++;
      } else if (ch === '/' && text[i + 1] === '*') {
        const close = text.indexOf('*/', i + 2);
        if (close < 0) fail('unclosed comment');
        i = close + 2;
      } else return;
    }
  };
  const str = (): string => {
    const start = i;
    i++;
    while (i < text.length && text[i] !== '"') {
      if (text[i] === '\\') i++;
      else if (text[i] === '\n') fail('line break in string');
      i++;
    }
    if (i >= text.length) fail('unclosed string');
    i++;
    try {
      return JSON.parse(text.slice(start, i)) as string;
    } catch {
      return fail('bad string');
    }
  };
  const value = (): JNode => {
    ws();
    const start = i;
    const ch = text[i];
    if (ch === '{') {
      i++;
      const obj: Record<string, unknown> = {};
      const members: JMember[] = [];
      ws();
      while (text[i] !== '}') {
        if (text[i] !== '"') fail('expected a key');
        const keyStart = i;
        const key = str();
        ws();
        if (text[i] !== ':') fail('expected ":"');
        i++;
        const node = value();
        Object.defineProperty(obj, key, { value: node.value, enumerable: true, writable: true, configurable: true });
        const m: JMember = { key, keyStart, node, comma: -1 };
        members.push(m);
        ws();
        if (text[i] === ',') {
          m.comma = i;
          i++;
          ws();
        } else if (text[i] !== '}') fail('expected "," or "}"');
      }
      i++;
      return { start, end: i, value: obj, members };
    }
    if (ch === '[') {
      i++;
      const arr: unknown[] = [];
      ws();
      while (text[i] !== ']') {
        arr.push(value().value);
        ws();
        if (text[i] === ',') {
          i++;
          ws();
        } else if (text[i] !== ']') fail('expected "," or "]"');
      }
      i++;
      return { start, end: i, value: arr };
    }
    if (ch === '"') return { start, value: str(), end: i };
    const m = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(text.slice(i, i + 64));
    if (!m) return fail(i >= text.length ? 'unexpected end' : 'unexpected character');
    i += m[0].length;
    return { start, end: i, value: JSON.parse(m[0]) };
  };
  const root = value();
  ws();
  if (i < text.length) fail('unexpected text after the end');
  return root;
}

function parseOrThrow(text: string, file: string): JNode {
  try {
    const root = parseJsonc(text);
    if (!root.members) throw new JsonSyntaxError('the top level is not an object');
    return root;
  } catch (e) {
    if (e instanceof JsonSyntaxError) throw new Error(`Cannot read ${file} (${e.message}); it was not changed`);
    throw e;
  }
}

const lineStart = (t: string, pos: number) => t.lastIndexOf('\n', pos - 1) + 1;
const indentAt = (t: string, pos: number) => /^[ \t]*/.exec(t.slice(lineStart(t, pos), pos))?.[0] ?? '';

function indentUnit(text: string, root: JNode): string {
  const first = root.members?.[0];
  const ind = first ? indentAt(text, first.keyStart) : '';
  return ind && ind.length <= 8 ? ind : '  ';
}

function serialize(value: unknown, baseIndent: string, unit: string, eol: string): string {
  return JSON.stringify(value, null, unit).replace(/\n/g, eol + baseIndent);
}

function insertMember(text: string, obj: JNode, key: string, value: unknown, unit: string, eol: string): string {
  const objIndent = indentAt(text, obj.start);
  const first = obj.members?.[0];
  const memberIndent = first ? indentAt(text, first.keyStart) || objIndent + unit : objIndent + unit;
  const member = `${JSON.stringify(key)}: ${serialize(value, memberIndent, unit, eol)}`;
  const open = obj.start + 1;
  const close = obj.end - 1;
  if (!first) {
    if (!text.slice(open, close).trim()) {
      return `${text.slice(0, open)}${eol}${memberIndent}${member}${eol}${objIndent}${text.slice(close)}`;
    }
    return `${text.slice(0, open)}${eol}${memberIndent}${member}${text.slice(open)}`;
  }
  return `${text.slice(0, open)}${eol}${memberIndent}${member},${text.slice(open)}`;
}

function jsonSet(old: string, keys: string[], name: string, entry: Entry, file: string, clientId: string): string {
  const bom = old.charCodeAt(0) === 0xfeff ? '\uFEFF' : '';
  const text = stripBom(old);
  const eol = eolOf(text);
  if (!text.trim()) {
    const doc = nest(keys, { [name]: entry }) as Entry;
    const full = clientId === 'opencode' ? { $schema: 'https://opencode.ai/config.json', ...doc } : doc;
    return `${JSON.stringify(full, null, 2).replace(/\n/g, eol)}${eol}`;
  }
  const root = parseOrThrow(text, file);
  const unit = indentUnit(text, root);
  let node = root;
  for (let k = 0; k < keys.length; k++) {
    const key = keys[k] as string;
    const m = node.members?.find((x) => x.key === key);
    if (!m) {
      return bom + insertMember(text, node, key, nest(keys.slice(k + 1), { [name]: entry }), unit, eol);
    }
    if (!m.node.members) throw new Error(`Cannot update ${file}: "${keys.slice(0, k + 1).join('.')}" is not an object`);
    node = m.node;
  }
  const existing = node.members?.find((x) => x.key === name);
  let next: string;
  if (existing) {
    const ind = indentAt(text, existing.keyStart);
    next = text.slice(0, existing.node.start) + serialize(entry, ind, unit, eol) + text.slice(existing.node.end);
  } else {
    next = insertMember(text, node, name, entry, unit, eol);
  }
  parseJsonc(next); // sanity: the edit must still parse
  return bom + next;
}

function jsonRemove(old: string, keys: string[], name: string, file: string): string | null {
  const bom = old.charCodeAt(0) === 0xfeff ? '\uFEFF' : '';
  const text = stripBom(old);
  let node = parseOrThrow(text, file);
  for (const key of keys) {
    const m = node.members?.find((x) => x.key === key);
    if (!m?.node.members) return null;
    node = m.node;
  }
  const members = node.members ?? [];
  const idx = members.findIndex((x) => x.key === name);
  const m = members[idx];
  if (!m) return null;
  let start: number;
  let end: number;
  if (m.comma >= 0) {
    const ls = lineStart(text, m.keyStart);
    start = /^[ \t]*$/.test(text.slice(ls, m.keyStart)) ? ls : m.keyStart;
    end = m.comma + 1;
    const nl = text.indexOf('\n', end);
    if (nl >= 0 && /^[ \t\r]*$/.test(text.slice(end, nl)) && start === ls) end = nl + 1;
  } else if (idx > 0) {
    start = (members[idx - 1] as JMember).comma;
    end = m.node.end;
  } else {
    start = node.start + 1;
    end = node.end - 1;
  }
  const next = text.slice(0, start) + text.slice(end);
  parseJsonc(next);
  return bom + next;
}

// ---------------------------------------------------------------------------------------------------------
// TOML (Codex): a minimal editor that only replaces, inserts or removes the `[mcp_servers.<name>]` table and
// its sub-tables (`.env`, `.http_headers`); every other line stays byte-identical.

const tomlKey = (k: string) => (/^[A-Za-z0-9_-]+$/.test(k) ? k : JSON.stringify(k));
const tomlStr = (v: string) => JSON.stringify(v);

function codexBlock(server: McpServerSpec, transport: McpTransport, eol: string): string {
  const head = `mcp_servers.${tomlKey(server.name)}`;
  const lines: string[] = [`[${head}]`];
  const sub = (table: string, map: Record<string, string>) => {
    lines.push('', `[${head}.${table}]`);
    for (const [k, v] of Object.entries(map)) lines.push(`${tomlKey(k)} = ${tomlStr(v)}`);
  };
  if (transport === 'stdio') {
    const l = server.stdio;
    if (!l) throw new Error('No stdio launch given for the MCP server');
    lines.push(`command = ${tomlStr(l.command)}`, `args = [${l.args.map(tomlStr).join(', ')}]`);
    if (l.env && Object.keys(l.env).length) sub('env', l.env);
  } else {
    const h = server.http;
    if (!h) throw new Error('No HTTP address given for the MCP server');
    lines.push(`url = ${tomlStr(h.url)}`);
    const a = auth(h);
    if (a) sub('http_headers', a);
  }
  return lines.join(eol);
}

/** Split a dotted TOML key (`a."b.c".d`) into its parts; null when it is not a plain dotted key. */
function tomlKeyPath(src: string): string[] | null {
  const parts: string[] = [];
  let i = 0;
  const s = src.trim();
  while (i < s.length) {
    while (s[i] === ' ' || s[i] === '\t') i++;
    const ch = s[i];
    if (ch === '"') {
      const m = /^"(?:[^"\\]|\\.)*"/.exec(s.slice(i));
      if (!m) return null;
      try {
        parts.push(JSON.parse(m[0]) as string);
      } catch {
        return null;
      }
      i += m[0].length;
    } else if (ch === "'") {
      const close = s.indexOf("'", i + 1);
      if (close < 0) return null;
      parts.push(s.slice(i + 1, close));
      i = close + 1;
    } else {
      const m = /^[A-Za-z0-9_-]+/.exec(s.slice(i));
      if (!m) return null;
      parts.push(m[0]);
      i += m[0].length;
    }
    while (s[i] === ' ' || s[i] === '\t') i++;
    if (i < s.length) {
      if (s[i] !== '.') return null;
      i++;
    }
  }
  return parts;
}

interface TomlLine {
  text: string;
  /** Table header path, for `[a.b]` (array tables `[[a]]` get their path too). */
  header?: string[];
  /** First key path of a `key = value` line. */
  key?: string[];
  blank: boolean;
}

/** Net count of opening brackets/braces on a line, outside strings and comments. */
function bracketDelta(body: string): number {
  let d = 0;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === '#') break;
    if (ch === '"' || ch === "'") {
      const str = (ch === '"' ? /^"(?:[^"\\]|\\.)*"/ : /^'[^']*'/).exec(body.slice(i));
      if (!str) break;
      i += str[0].length - 1;
    } else if (ch === '[' || ch === '{') d++;
    else if (ch === ']' || ch === '}') d--;
  }
  return d;
}

function tomlLines(text: string): TomlLine[] {
  const raw = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const out: TomlLine[] = [];
  let inMulti: string | null = null;
  let depth = 0; // inside a multi-line array / inline table value
  for (const line of raw) {
    const body = line.replace(/\r?\n$/, '');
    const trimmed = body.trim();
    const entry: TomlLine = { text: line, blank: trimmed === '' || trimmed.startsWith('#') };
    out.push(entry);
    if (inMulti) {
      entry.blank = false;
      if (body.split(inMulti).length % 2 === 0) inMulti = null;
      continue;
    }
    if (depth > 0) {
      entry.blank = false;
      depth = Math.max(0, depth + bracketDelta(body));
      continue;
    }
    const header = /^\s*\[\[?\s*([^\]]*?)\s*\]\]?\s*(?:#.*)?$/.exec(body);
    if (header && !trimmed.startsWith('#')) {
      entry.header = tomlKeyPath(header[1] ?? '') ?? ['\u0000unparsed'];
    } else if (!entry.blank) {
      const eq = /^\s*((?:"(?:[^"\\]|\\.)*"|'[^']*'|[^=#"'])+?)\s*=/.exec(body);
      if (eq) entry.key = tomlKeyPath(eq[1] ?? '') ?? undefined;
      const multi = ['"""', "'''"].find((q) => body.split(q).length % 2 === 0);
      if (multi) inMulti = multi;
      else if (eq) depth = Math.max(0, bracketDelta(body.slice(eq[0].length)));
    }
  }
  return out;
}

const startsWith = (a: string[], b: string[]) => b.every((x, i) => a[i] === x);

/** Line ranges [from, to) of the `[mcp_servers.<name>]` table and its sub-tables. */
function tomlRanges(text: string, name: string, file?: string): [number, number][] {
  const lines = tomlLines(text);
  const own = ['mcp_servers', name];
  const ranges: [number, number][] = [];
  let table: string[] = [];
  let from = -1;
  let lastContent = -1;
  const close = () => {
    if (from >= 0) ranges.push([from, lastContent + 1]);
    from = -1;
  };
  lines.forEach((l, idx) => {
    if (l.header) {
      table = l.header;
      if (startsWith(table, own)) {
        if (from < 0) from = idx;
      } else close();
      lastContent = idx;
      return;
    }
    if (!l.blank) lastContent = idx;
    if (file && l.key) {
      const full = [...table, ...l.key];
      // `[mcp_servers]` + `name = {...}`, dotted keys, or an inline `mcp_servers = {...}`: not handled safely.
      if ((startsWith(full, own) && !startsWith(table, own)) || (table.length === 0 && full[0] === 'mcp_servers')) {
        throw new Error(`Cannot update ${file}: mcp_servers is written in a form this editor does not change`);
      }
    }
  });
  close();
  return ranges;
}

function tomlSet(old: string, name: string, block: string, file: string): string {
  const eol = eolOf(old);
  const ranges = tomlRanges(old, name, file);
  const lines = tomlLines(old).map((l) => l.text);
  if (!ranges.length) {
    if (!old.trim()) return `${block}${eol}`;
    let base = old.endsWith('\n') ? old : old + eol;
    if (!/\n\s*\n$/.test(base)) base += eol;
    return `${base}${block}${eol}`;
  }
  for (let r = ranges.length - 1; r >= 0; r--) {
    const [from, to] = ranges[r] as [number, number];
    const last = lines[to - 1] ?? '';
    const ending = last.endsWith('\n') ? (last.endsWith('\r\n') ? '\r\n' : '\n') : '';
    lines.splice(from, to - from, ...(r === 0 ? [block + ending] : []));
  }
  return lines.join('');
}

function tomlRemove(old: string, name: string, file: string): string | null {
  const ranges = tomlRanges(old, name, file);
  if (!ranges.length) return null;
  const lines = tomlLines(old);
  const texts = lines.map((l) => l.text);
  const isBlankLine = (t: string | undefined) => t !== undefined && t.trim() === '';
  for (let r = ranges.length - 1; r >= 0; r--) {
    const [from, to] = ranges[r] as [number, number];
    let start = from;
    let cut = to - from;
    // Drop one separating blank line too, so add-then-remove gives back the same file.
    if (isBlankLine(texts[to]) && (from === 0 || isBlankLine(texts[from - 1]))) cut++;
    else if (to >= texts.length && from > 0 && isBlankLine(texts[from - 1])) {
      start--;
      cut++;
    }
    texts.splice(start, cut);
  }
  return texts.join('');
}

// ---------------------------------------------------------------------------------------------------------
// YAML (Goose, Continue), through `yaml`'s Document API so comments and the other keys are kept.

function yamlDoc(text: string, file: string): YAML.Document {
  const doc = YAML.parseDocument(text);
  if (doc.errors.length) throw new Error(`Cannot read ${file} (YAML error); it was not changed`);
  if (doc.contents !== null && !YAML.isMap(doc.contents)) {
    throw new Error(`Cannot update ${file}: the top level is not a map`);
  }
  return doc;
}

function continueIndex(doc: YAML.Document, name: string): number {
  const seq = doc.get('mcpServers');
  if (!YAML.isSeq(seq)) return -1;
  return seq.items.findIndex((it) => YAML.isMap(it) && it.get('name') === name);
}

function yamlSet(s: Spec, old: string, name: string, entry: Entry, file: string): string {
  const doc = old.trim() ? yamlDoc(old, file) : new YAML.Document({});
  if (s.id === 'continue') {
    if (!old.trim()) {
      doc.set('name', 'Local Config');
      doc.set('version', '1.0.0');
      doc.set('schema', 'v1');
    }
    const seq = doc.get('mcpServers');
    if (YAML.isSeq(seq)) {
      const idx = continueIndex(doc, name);
      if (idx >= 0) seq.set(idx, doc.createNode(entry));
      else seq.add(doc.createNode(entry));
    } else if (seq === undefined || seq === null) {
      doc.set('mcpServers', doc.createNode([entry]));
    } else {
      throw new Error(`Cannot update ${file}: mcpServers is not a list`);
    }
  } else {
    const ext = doc.get('extensions');
    if (ext !== undefined && ext !== null && !YAML.isMap(ext)) {
      throw new Error(`Cannot update ${file}: extensions is not a map`);
    }
    doc.setIn(['extensions', name], doc.createNode(entry));
  }
  return doc.toString();
}

function yamlRemove(s: Spec, old: string, name: string, file: string): string | null {
  const doc = yamlDoc(old, file);
  if (s.id === 'continue') {
    const idx = continueIndex(doc, name);
    if (idx < 0) return null;
    (doc.get('mcpServers') as YAML.YAMLSeq).delete(idx);
  } else if (!doc.hasIn(['extensions', name]) || !doc.deleteIn(['extensions', name])) {
    return null;
  }
  return doc.toString();
}
