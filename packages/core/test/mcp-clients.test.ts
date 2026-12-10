import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import YAML from 'yaml';
import {
  detectMcpClients,
  installMcp,
  MCP_CLIENTS,
  mcpInstalled,
  mcpSnippet,
  uninstallMcp,
} from '../src/mcp-clients.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rawi-mcp-clients-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
let n = 0;
/** A fresh fake home on this OS, with no environment overrides. */
function home() {
  const h = path.join(root, `h${n++}`);
  fs.mkdirSync(h);
  return { home: h, env: {} as NodeJS.ProcessEnv, platform: process.platform };
}

const TOKEN = 'tok_secret_123';
const server = {
  name: 'rawi-studio',
  stdio: { command: 'node', args: ['/opt/rawi/packages/cli/src/cli.ts', 'mcp'], env: { RAWI_DATA_DIR: '/data' } },
  http: { url: 'http://127.0.0.1:3917/mcp', token: TOKEN },
};
const fileClients = MCP_CLIENTS.filter((c) => !['command', 'ui'].includes(c.format));

function readJson(file: string): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

describe('client table', () => {
  it('has unique ids and a docs link for every client', () => {
    const ids = MCP_CLIENTS.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const c of MCP_CLIENTS) {
      expect(c.docsUrl).toMatch(/^https:\/\//);
      expect(c.transports.length).toBeGreaterThan(0);
    }
  });

  it('computes config paths for every OS', () => {
    const p = (id: string, platform: NodeJS.Platform, h: string, env: NodeJS.ProcessEnv = {}) =>
      MCP_CLIENTS.find((c) => c.id === id)?.configPath(platform, h, env);
    const winEnv = { APPDATA: 'C:\\Users\\u\\AppData\\Roaming', USERPROFILE: 'C:\\Users\\u' };
    expect(p('claude-desktop', 'darwin', '/Users/u')).toBe(
      '/Users/u/Library/Application Support/Claude/claude_desktop_config.json',
    );
    expect(p('claude-desktop', 'win32', 'C:\\Users\\u', winEnv)).toBe(
      'C:\\Users\\u\\AppData\\Roaming\\Claude\\claude_desktop_config.json',
    );
    expect(p('claude-desktop', 'linux', '/home/u')).toBe('/home/u/.config/Claude/claude_desktop_config.json');
    expect(p('vscode', 'win32', 'C:\\Users\\u', winEnv)).toBe('C:\\Users\\u\\AppData\\Roaming\\Code\\User\\mcp.json');
    expect(p('vscode', 'linux', '/home/u', { XDG_CONFIG_HOME: '/x' })).toBe('/x/Code/User/mcp.json');
    expect(p('cline', 'darwin', '/Users/u')).toBe(
      '/Users/u/Library/Application Support/Code/User/globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json',
    );
    expect(p('cursor', 'win32', 'C:\\Users\\u', winEnv)).toBe('C:\\Users\\u\\.cursor\\mcp.json');
    expect(p('codex', 'linux', '/home/u')).toBe('/home/u/.codex/config.toml');
    expect(p('codex', 'linux', '/home/u', { CODEX_HOME: '/c' })).toBe('/c/config.toml');
    expect(p('zed', 'darwin', '/Users/u')).toBe('/Users/u/.config/zed/settings.json');
    expect(p('zed', 'win32', 'C:\\Users\\u', winEnv)).toBe('C:\\Users\\u\\AppData\\Roaming\\Zed\\settings.json');
    expect(p('goose', 'win32', 'C:\\Users\\u', winEnv)).toBe(
      'C:\\Users\\u\\AppData\\Roaming\\Block\\goose\\config\\config.yaml',
    );
    expect(p('goose', 'linux', '/home/u')).toBe('/home/u/.config/goose/config.yaml');
    expect(p('devin', 'win32', 'C:\\Users\\u', winEnv)).toBe('C:\\Users\\u\\AppData\\Roaming\\devin\\mcp_config.json');
    expect(p('lmstudio', 'win32', 'C:\\Users\\u', winEnv)).toBe('C:\\Users\\u\\.lmstudio\\mcp.json');
    expect(p('copilot', 'darwin', '/Users/u', { COPILOT_HOME: '/cp' })).toBe('/cp/mcp-config.json');
    // Windows home falls back to USERPROFILE when no home is given.
    expect(MCP_CLIENTS.find((c) => c.id === 'kiro')?.configPath('win32', undefined, winEnv)).toBe(
      'C:\\Users\\u\\.kiro\\settings\\mcp.json',
    );
    expect(p('claude-code', 'darwin', '/Users/u')).toBeNull();
    expect(p('jetbrains', 'darwin', '/Users/u')).toBeNull();
    expect(p('chatgpt', 'darwin', '/Users/u')).toBeNull();
  });
});

describe('mcpSnippet', () => {
  it('gives a snippet for every client and transport', () => {
    for (const c of MCP_CLIENTS) {
      for (const t of ['stdio', 'http'] as const) {
        const s = mcpSnippet(c.id, server, t, { home: '/h', platform: 'linux', env: {} });
        expect(s.text.length).toBeGreaterThan(0);
        if (!c.transports.includes(t)) {
          expect(s.kind).toBe('text');
          expect(s.text).not.toContain(TOKEN);
          continue;
        }
        if (s.kind === 'json') expect(() => JSON.parse(s.text)).not.toThrow();
        if (s.kind === 'yaml') expect(() => YAML.parse(s.text)).not.toThrow();
        if (c.id === 'chatgpt') {
          expect(s.kind).toBe('text');
          expect(s.text).not.toContain(TOKEN);
          continue;
        }
        if (t === 'stdio') expect(s.text).toContain('/opt/rawi/packages/cli/src/cli.ts');
        else {
          expect(s.text).toContain('http://127.0.0.1:3917/mcp');
          expect(s.text).toContain(`Bearer ${TOKEN}`);
        }
      }
    }
  });

  it('builds the Claude Code commands', () => {
    const stdio = mcpSnippet('claude-code', server, 'stdio', { platform: 'darwin' });
    expect(stdio.kind).toBe('command');
    expect(stdio.text).toBe(
      'claude mcp add --env RAWI_DATA_DIR=/data --transport stdio --scope user rawi-studio -- node /opt/rawi/packages/cli/src/cli.ts mcp',
    );
    const http = mcpSnippet('claude-code', server, 'http', { platform: 'darwin' });
    expect(http.text).toBe(
      `claude mcp add --transport http --scope user rawi-studio http://127.0.0.1:3917/mcp --header "Authorization: Bearer ${TOKEN}"`,
    );
    const spaced = mcpSnippet(
      'claude-code',
      { name: 'rawi-studio', stdio: { command: 'node', args: ['/Users/a b/cli.ts', 'mcp'] } },
      'stdio',
      { platform: 'darwin' },
    );
    expect(spaced.text).toContain('"/Users/a b/cli.ts"');
  });

  it('uses each client’s own field names', () => {
    const o = { home: '/h', platform: 'linux' as const, env: {} };
    const j = (id: string, t: 'stdio' | 'http') => JSON.parse(mcpSnippet(id, server, t, o).text);
    expect(j('vscode', 'http').servers['rawi-studio']).toEqual({
      type: 'http',
      url: 'http://127.0.0.1:3917/mcp',
      headers: { Authorization: `Bearer ${TOKEN}` },
    });
    expect(j('gemini', 'http').mcpServers['rawi-studio'].httpUrl).toBe('http://127.0.0.1:3917/mcp');
    expect(j('windsurf', 'http').mcpServers['rawi-studio'].serverUrl).toBe('http://127.0.0.1:3917/mcp');
    expect(j('cline', 'http').mcpServers['rawi-studio'].type).toBe('streamableHttp');
    expect(j('zed', 'stdio').context_servers['rawi-studio'].command).toBe('node');
    expect(j('opencode', 'stdio').mcp.servers['rawi-studio']).toEqual({
      type: 'local',
      command: ['node', '/opt/rawi/packages/cli/src/cli.ts', 'mcp'],
      environment: { RAWI_DATA_DIR: '/data' },
    });
    const goose = YAML.parse(mcpSnippet('goose', server, 'http', o).text);
    expect(goose.extensions['rawi-studio']).toMatchObject({
      type: 'streamable_http',
      uri: 'http://127.0.0.1:3917/mcp',
    });
    const cont = YAML.parse(mcpSnippet('continue', server, 'http', o).text);
    expect(cont.mcpServers[0]).toMatchObject({
      name: 'rawi-studio',
      type: 'streamable-http',
      requestOptions: { headers: { Authorization: `Bearer ${TOKEN}` } },
    });
    const codex = mcpSnippet('codex', server, 'stdio', o);
    expect(codex.kind).toBe('toml');
    expect(codex.text).toBe(
      [
        '[mcp_servers.rawi-studio]',
        'command = "node"',
        'args = ["/opt/rawi/packages/cli/src/cli.ts", "mcp"]',
        '',
        '[mcp_servers.rawi-studio.env]',
        'RAWI_DATA_DIR = "/data"',
      ].join('\n'),
    );
    expect(codex.path).toBe('/h/.codex/config.toml');
  });

  it('leaves the header out when there is no token', () => {
    const s = mcpSnippet('cursor', { name: 'r', http: { url: 'http://127.0.0.1:1/mcp' } }, 'http');
    expect(JSON.parse(s.text).mcpServers.r).toEqual({ url: 'http://127.0.0.1:1/mcp' });
  });

  it('defaults to a transport the client supports', () => {
    expect(mcpSnippet('claude-desktop', server).kind).toBe('json');
    expect(mcpSnippet('chatgpt', { name: 'r', http: server.http }).kind).toBe('text');
  });

  it('throws for unknown clients', () => {
    expect(() => mcpSnippet('nope', server)).toThrow(/Unknown MCP client/);
  });
});

describe('install / uninstall (JSON)', () => {
  it('installs into every file-based client from scratch and finds it again', () => {
    for (const c of fileClients) {
      const o = home();
      for (const t of c.transports) {
        const file = installMcp(c.id, server, t, o);
        expect(file).toBe(c.configPath(o.platform, o.home, o.env));
        expect(fs.existsSync(file)).toBe(true);
        expect(mcpInstalled(c.id, 'rawi-studio', o)).toBe(true);
      }
      expect(uninstallMcp(c.id, 'rawi-studio', o)).toBe(true);
      expect(mcpInstalled(c.id, 'rawi-studio', o)).toBe(false);
      expect(uninstallMcp(c.id, 'rawi-studio', o)).toBe(false);
    }
  });

  it('keeps other servers and settings, writes a .bak and replaces on re-install', () => {
    const o = home();
    const file = MCP_CLIENTS.find((c) => c.id === 'cursor')?.configPath(o.platform, o.home, o.env) as string;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const before = `{
    "theme": "dark",
    "mcpServers": {
        "other": { "command": "x", "args": [] }
    },
    "nested": { "a": [1, 2, { "b": null }] }
}
`;
    fs.writeFileSync(file, before);
    installMcp('cursor', server, 'stdio', o);
    expect(fs.readFileSync(`${file}.bak`, 'utf8')).toBe(before);
    let cfg = readJson(file) as { theme: string; nested: unknown; mcpServers: Record<string, Record<string, unknown>> };
    expect(cfg.theme).toBe('dark');
    expect(cfg.nested).toEqual({ a: [1, 2, { b: null }] });
    expect(cfg.mcpServers.other).toEqual({ command: 'x', args: [] });
    expect(cfg.mcpServers['rawi-studio']).toMatchObject({ type: 'stdio', command: 'node' });
    // The file's own 4-space indent is used.
    expect(fs.readFileSync(file, 'utf8')).toContain('\n        "rawi-studio": {\n            "type": "stdio"');

    installMcp('cursor', server, 'http', o);
    cfg = readJson(file) as typeof cfg;
    expect(cfg.mcpServers['rawi-studio']).toEqual({
      url: 'http://127.0.0.1:3917/mcp',
      headers: { Authorization: `Bearer ${TOKEN}` },
    });
    expect(Object.keys(cfg.mcpServers)).toEqual(['rawi-studio', 'other']);

    expect(uninstallMcp('cursor', 'rawi-studio', o)).toBe(true);
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
  });

  it('adds the container key when it is missing', () => {
    const o = home();
    const file = MCP_CLIENTS.find((c) => c.id === 'gemini')?.configPath(o.platform, o.home, o.env) as string;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{"selectedAuthType": "oauth-personal"}');
    installMcp('gemini', server, 'http', o);
    expect(readJson(file)).toEqual({
      selectedAuthType: 'oauth-personal',
      mcpServers: {
        'rawi-studio': { httpUrl: 'http://127.0.0.1:3917/mcp', headers: { Authorization: `Bearer ${TOKEN}` } },
      },
    });
  });

  it('edits JSONC (comments, trailing commas) and keeps the comments', () => {
    const o = home();
    const file = MCP_CLIENTS.find((c) => c.id === 'vscode')?.configPath(o.platform, o.home, o.env) as string;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const before = `// VS Code user MCP servers
{
  /* inputs for secrets */
  "inputs": [],
  "servers": {
    // a comment about other
    "other": {
      "type": "http",
      "url": "https://example.com/mcp", // trailing comment
    },
  },
}
`;
    fs.writeFileSync(file, before);
    installMcp('vscode', server, 'stdio', o);
    const after = fs.readFileSync(file, 'utf8');
    expect(after).toContain('// VS Code user MCP servers');
    expect(after).toContain('/* inputs for secrets */');
    expect(after).toContain('// a comment about other');
    expect(after).toContain('"url": "https://example.com/mcp", // trailing comment');
    expect(mcpInstalled('vscode', 'rawi-studio', o)).toBe(true);
    expect(mcpInstalled('vscode', 'other', o)).toBe(true);
    expect(uninstallMcp('vscode', 'rawi-studio', o)).toBe(true);
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
  });

  it('edits Zed settings with comments and a nested opencode key', () => {
    const o = home();
    const zed = MCP_CLIENTS.find((c) => c.id === 'zed')?.configPath(o.platform, o.home, o.env) as string;
    fs.mkdirSync(path.dirname(zed), { recursive: true });
    fs.writeFileSync(zed, '// Zed settings\n{\n  "theme": "One Dark", // mine\n  "context_servers": {}\n}\n');
    installMcp('zed', server, 'http', o);
    const text = fs.readFileSync(zed, 'utf8');
    expect(text).toContain('"theme": "One Dark", // mine');
    expect(text).toContain('"context_servers": {\n    "rawi-studio": {\n      "url"');
    expect(uninstallMcp('zed', 'rawi-studio', o)).toBe(true);
    expect(fs.readFileSync(zed, 'utf8')).toBe(
      '// Zed settings\n{\n  "theme": "One Dark", // mine\n  "context_servers": {}\n}\n',
    );

    const oc = MCP_CLIENTS.find((c) => c.id === 'opencode')?.configPath(o.platform, o.home, o.env) as string;
    fs.mkdirSync(path.dirname(oc), { recursive: true });
    fs.writeFileSync(oc, '{\n  "model": "x",\n  "mcp": { "servers": { "a": { "type": "remote", "url": "u" } } }\n}\n');
    installMcp('opencode', server, 'stdio', o);
    const cfg = readJson(oc) as { model: string; mcp: { servers: Record<string, unknown> } };
    expect(cfg.model).toBe('x');
    expect(Object.keys(cfg.mcp.servers).sort()).toEqual(['a', 'rawi-studio']);
  });

  it('refuses to overwrite a file it cannot parse, and keeps the token out of the error', () => {
    const o = home();
    const file = MCP_CLIENTS.find((c) => c.id === 'claude-desktop')?.configPath(o.platform, o.home, o.env) as string;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const broken = '{ "mcpServers": { "x": { "command": "a" } ';
    fs.writeFileSync(file, broken);
    let err: Error | undefined;
    try {
      installMcp('claude-desktop', server, 'stdio', o);
    } catch (e) {
      err = e as Error;
    }
    expect(err?.message).toMatch(/Cannot read .* it was not changed/);
    expect(err?.message).not.toContain(TOKEN);
    expect(fs.readFileSync(file, 'utf8')).toBe(broken);
    expect(fs.existsSync(`${file}.bak`)).toBe(false);
    expect(mcpInstalled('claude-desktop', 'x', o)).toBe(false);
    // A top level that is not an object is refused too.
    fs.writeFileSync(file, '[]');
    expect(() => installMcp('claude-desktop', server, 'stdio', o)).toThrow(/not changed/);
  });

  it('refuses transports a client lacks and command/ui clients', () => {
    const o = home();
    expect(() => installMcp('claude-desktop', server, 'http', o)).toThrow(/cannot use a local HTTP/);
    expect(() => installMcp('claude-code', server, 'stdio', o)).toThrow(/command/);
    expect(() => installMcp('chatgpt', server, 'http', o)).toThrow();
    expect(() => uninstallMcp('jetbrains', 'rawi-studio', o)).toThrow();
  });

  it('reads Claude Code’s ~/.claude.json to tell whether the server is there', () => {
    const o = home();
    expect(mcpInstalled('claude-code', 'rawi-studio', o)).toBe(false);
    fs.writeFileSync(
      path.join(o.home, '.claude.json'),
      JSON.stringify({ mcpServers: { 'rawi-studio': { type: 'stdio' } } }),
    );
    expect(mcpInstalled('claude-code', 'rawi-studio', o)).toBe(true);
    expect(mcpInstalled('claude-code', 'other', o)).toBe(false);
  });
});

describe('Codex TOML', () => {
  const codexFile = (o: ReturnType<typeof home>) =>
    MCP_CLIENTS.find((c) => c.id === 'codex')?.configPath(o.platform, o.home, o.env) as string;

  it('round-trips and leaves the other tables byte-identical', () => {
    const o = home();
    const file = codexFile(o);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const head = `model = "gpt-5.2-codex"   # keep this comment
approval_policy = "on-request"
notes = """
[mcp_servers.rawi-studio]
not a table
"""

[mcp_servers.other]
command = "npx"
args = [
  "-y",
  ["nested"],
  "pkg",
]

[mcp_servers.other.env]
TOKEN = "abc"
`;
    const tail = `
# profile below
[profiles.fast]
model = "o4-mini"
`;
    fs.writeFileSync(file, head + tail);
    installMcp('codex', server, 'stdio', o);
    const once = fs.readFileSync(file, 'utf8');
    expect(once.startsWith(head + tail)).toBe(true);
    expect(once).toContain('[mcp_servers.rawi-studio]\ncommand = "node"');
    expect(fs.readFileSync(`${file}.bak`, 'utf8')).toBe(head + tail);
    expect(mcpInstalled('codex', 'rawi-studio', o)).toBe(true);

    // Re-install with HTTP replaces the table (and drops the env sub-table) in place.
    installMcp('codex', server, 'http', o);
    const twice = fs.readFileSync(file, 'utf8');
    expect(twice.startsWith(head + tail)).toBe(true);
    expect(twice.slice((head + tail).length)).toBe(
      `\n[mcp_servers.rawi-studio]\nurl = "http://127.0.0.1:3917/mcp"\n\n[mcp_servers.rawi-studio.http_headers]\nAuthorization = "Bearer ${TOKEN}"\n`,
    );
    expect(twice.match(/\[mcp_servers\.rawi-studio\]/g)?.length).toBe(2); // one is inside the """ string

    expect(uninstallMcp('codex', 'rawi-studio', o)).toBe(true);
    expect(fs.readFileSync(file, 'utf8')).toBe(head + tail);
    expect(mcpInstalled('codex', 'rawi-studio', o)).toBe(false);
  });

  it('replaces a table in the middle of the file without touching its neighbours', () => {
    const o = home();
    const file = codexFile(o);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const before = `[mcp_servers.a]
command = "a"

[mcp_servers."rawi-studio"]
command = "old"
args = []

[mcp_servers."rawi-studio".env]
X = "1"
# comment that belongs to b
[mcp_servers.b]
command = "b"
`;
    fs.writeFileSync(file, before);
    installMcp('codex', { name: 'rawi-studio', stdio: { command: 'node', args: ['c.ts', 'mcp'] } }, 'stdio', o);
    expect(fs.readFileSync(file, 'utf8')).toBe(`[mcp_servers.a]
command = "a"

[mcp_servers.rawi-studio]
command = "node"
args = ["c.ts", "mcp"]
# comment that belongs to b
[mcp_servers.b]
command = "b"
`);
  });

  it('refuses inline forms it cannot edit safely', () => {
    const o = home();
    const file = codexFile(o);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const before = 'mcp_servers = { other = { command = "x" } }\n';
    fs.writeFileSync(file, before);
    expect(() => installMcp('codex', server, 'stdio', o)).toThrow(/does not change/);
    fs.writeFileSync(file, '[mcp_servers]\nrawi-studio = { command = "x" }\n');
    expect(() => installMcp('codex', server, 'stdio', o)).toThrow(/does not change/);
  });

  it('keeps CRLF line endings', () => {
    const o = home();
    const file = codexFile(o);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'model = "x"\r\n');
    installMcp('codex', server, 'stdio', o);
    const text = fs.readFileSync(file, 'utf8');
    expect(text.replace(/\r\n/g, '')).not.toContain('\n');
    expect(uninstallMcp('codex', 'rawi-studio', o)).toBe(true);
    expect(fs.readFileSync(file, 'utf8')).toBe('model = "x"\r\n');
  });
});

describe('YAML (Goose, Continue)', () => {
  it('adds a Goose extension and keeps the rest of config.yaml', () => {
    const o = home();
    const file = MCP_CLIENTS.find((c) => c.id === 'goose')?.configPath(o.platform, o.home, o.env) as string;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      '# goose config\nGOOSE_PROVIDER: anthropic\nextensions:\n  developer:\n    enabled: true\n    type: builtin\n    name: developer\n',
    );
    installMcp('goose', server, 'stdio', o);
    const text = fs.readFileSync(file, 'utf8');
    expect(text).toContain('# goose config');
    const cfg = YAML.parse(text);
    expect(cfg.GOOSE_PROVIDER).toBe('anthropic');
    expect(cfg.extensions.developer).toEqual({ enabled: true, type: 'builtin', name: 'developer' });
    expect(cfg.extensions['rawi-studio']).toMatchObject({
      type: 'stdio',
      cmd: 'node',
      envs: { RAWI_DATA_DIR: '/data' },
    });
    expect(uninstallMcp('goose', 'rawi-studio', o)).toBe(true);
    expect(YAML.parse(fs.readFileSync(file, 'utf8')).extensions).toEqual({
      developer: { enabled: true, type: 'builtin', name: 'developer' },
    });
  });

  it('adds and replaces a Continue mcpServers item', () => {
    const o = home();
    const file = MCP_CLIENTS.find((c) => c.id === 'continue')?.configPath(o.platform, o.home, o.env) as string;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'name: Mine\nversion: 0.0.1\nschema: v1\nmcpServers:\n  - name: other\n    command: x\n');
    installMcp('continue', server, 'stdio', o);
    installMcp('continue', server, 'http', o);
    const cfg = YAML.parse(fs.readFileSync(file, 'utf8'));
    expect(cfg.name).toBe('Mine');
    expect(cfg.mcpServers).toHaveLength(2);
    expect(cfg.mcpServers[1]).toMatchObject({ name: 'rawi-studio', type: 'streamable-http' });
    expect(uninstallMcp('continue', 'rawi-studio', o)).toBe(true);
    expect(YAML.parse(fs.readFileSync(file, 'utf8')).mcpServers).toEqual([{ name: 'other', command: 'x' }]);
  });

  it('creates a valid Continue config.yaml and refuses broken YAML', () => {
    const o = home();
    const file = installMcp('continue', server, 'stdio', o);
    expect(YAML.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({ name: 'Local Config', schema: 'v1' });
    fs.writeFileSync(file, 'a: [unclosed\n');
    expect(() => installMcp('continue', server, 'stdio', o)).toThrow(/not changed/);
    expect(fs.readFileSync(file, 'utf8')).toBe('a: [unclosed\n');
  });
});

describe('detectMcpClients', () => {
  it('lists clients whose config folder exists', () => {
    const o = home();
    expect(detectMcpClients(o).filter((id) => id !== 'chatgpt')).toEqual([]);
    fs.mkdirSync(path.join(o.home, '.cursor'));
    fs.mkdirSync(path.join(o.home, '.codex'));
    fs.writeFileSync(path.join(o.home, '.claude.json'), '{}');
    expect(detectMcpClients(o).filter((id) => id !== 'chatgpt')).toEqual(['claude-code', 'cursor', 'codex']);
  });
});
