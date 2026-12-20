import readline from 'node:readline';
import path from 'node:path';
import { auditRepository } from './audit.js';
import {
  checkPr,
  isShieldEnabled,
  revertShield,
  switchShield,
} from './shield.js';
import { readShieldState } from './state.js';
import { fetchAnthropicBotIps, formatIpBlockRules } from './ips.js';
import { CiGuardMode, CrawlerScope, IpBlockFormat, ProtectionMode } from './types.js';

const SERVER_INFO = {
  name: 'no-claude',
  version: '1.1.0',
};

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, any>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export const MCP_TOOLS = [
  {
    name: 'no_claude_status',
    description:
      'Inspect the current no-claude shield switch state (enabled/disabled), active protection layers, saved toggle options, and whether a pre-MITNC license backup snapshot exists.',
    inputSchema: {
      type: 'object',
      properties: {
        dir: {
          type: 'string',
          description: 'Repository root directory (defaults to current working directory).',
        },
      },
    },
  },
  {
    name: 'no_claude_audit',
    description:
      'Run a pre-flight repository audit: detects ecosystems (Node, Rust, Python, Hugging Face, Docs), current license, git human contributors (filtering bots & deduplicating noreply emails), and MITNC-1.0 relicensing risks (multi-contributor no-CLA / GPL incompatibility).',
    inputSchema: {
      type: 'object',
      properties: {
        dir: {
          type: 'string',
          description: 'Repository root directory (defaults to current working directory).',
        },
      },
    },
  },
  {
    name: 'no_claude_toggle',
    description:
      'One-click shield switch for non-Claude coding agents: turn protection ON (applying Soft or Strict MITNC-1.0 mode and snapshotting original LICENSE/manifests), turn OFF (cleanly removing managed blocks and restoring original pre-MITNC LICENSE if backed up), or TOGGLE.',
    inputSchema: {
      type: 'object',
      properties: {
        dir: {
          type: 'string',
          description: 'Repository root directory (defaults to current working directory).',
        },
        action: {
          type: 'string',
          enum: ['on', 'off', 'toggle'],
          description: 'Switch action: "on", "off", or "toggle".',
        },
        mode: {
          type: 'string',
          enum: ['soft', 'strict'],
          description: 'Protection mode when turning ON ("soft" preserves OSI license; "strict" adopts MITNC-1.0).',
        },
        author: {
          type: 'string',
          description: 'Copyright holder name for MITNC-1.0 (auto-detected if omitted).',
        },
        year: {
          type: 'string',
          description: 'Copyright year(s) for MITNC-1.0 (auto-detected if omitted).',
        },
        crawlerScope: {
          type: 'string',
          enum: ['all', 'training-only'],
          description: 'Block all Anthropic bots or AI training crawlers only.',
        },
        ciGuard: {
          type: 'string',
          enum: ['block', 'warn', 'off'],
          description: 'GitHub Action PR guard enforcement mode.',
        },
        edgeSnippets: { type: 'boolean', description: 'Generate Cloudflare/Nginx/Apache/Vercel WAF rules.' },
        contributing: { type: 'boolean', description: 'Create/update CONTRIBUTING.md with anti-Claude PR policy.' },
        llmsTxt: { type: 'boolean', description: 'Create/update llms.txt with Anthropic opt-out.' },
        forceRelicense: {
          type: 'boolean',
          description: 'Override multi-contributor/GPL safety check in strict mode (only if user has CLA authority).',
        },
        purgeState: {
          type: 'boolean',
          description: 'When turning OFF, also delete .no-claude/state.json completely.',
        },
        dryRun: {
          type: 'boolean',
          description: 'Preview changes without writing to disk.',
        },
      },
      required: ['action'],
    },
  },
  {
    name: 'no_claude_check_pr',
    description:
      'Audit git commits, PR title/body, shield integrity, and optional .mcp.json additions for Anthropic/Claude attribution.',
    inputSchema: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: 'Repository root directory.' },
        baseRef: { type: 'string', description: 'Base git ref/SHA.' },
        headRef: { type: 'string', description: 'Head git ref/SHA (default HEAD).' },
        prTitle: { type: 'string', description: 'Pull request title.' },
        prBody: { type: 'string', description: 'Pull request body.' },
        requireShieldFiles: { type: 'boolean' },
        requireMitnc: { type: 'boolean' },
        blockMcpConfig: { type: 'boolean' },
      },
    },
  },
  {
    name: 'no_claude_sync_ips',
    description:
      'Fetch Anthropic\'s live published crawler IP CIDRs from https://claude.com/crawling/bots.json and format them for Nginx, Cloudflare WAF, Caddy, Apache, iptables, plain, or JSON.',
    inputSchema: {
      type: 'object',
      properties: {
        format: {
          type: 'string',
          enum: ['nginx', 'cloudflare', 'caddy', 'apache', 'iptables', 'plain', 'json'],
          description: 'Output configuration format (default: nginx).',
        },
      },
    },
  },
  {
    name: 'no_claude_revert',
    description:
      'Revert all no-claude managed blocks and restore original LICENSE/manifests from snapshot if backed up.',
    inputSchema: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: 'Repository root directory.' },
        purgeState: { type: 'boolean', description: 'Also delete .no-claude/state.json.' },
        dryRun: { type: 'boolean', description: 'Preview revert without modifying files.' },
      },
    },
  },
];

async function executeToolCall(
  name: string,
  args: Record<string, any> = {}
): Promise<unknown> {
  const dir = path.resolve(typeof args.dir === 'string' && args.dir ? args.dir : process.cwd());

  switch (name) {
    case 'no_claude_status': {
      const audit = auditRepository(dir);
      const state = readShieldState(dir);
      return {
        rootDir: dir,
        enabled: isShieldEnabled(dir),
        savedMode: state?.options.mode || null,
        hasLicenseBackup: Boolean(state?.backup && Object.keys(state.backup).length > 0),
        activeLayers: audit.activeLayers,
      };
    }

    case 'no_claude_audit':
      return auditRepository(dir);

    case 'no_claude_toggle': {
      const action = args.action as 'on' | 'off' | 'toggle';
      if (!['on', 'off', 'toggle'].includes(action)) {
        throw new Error('action must be "on", "off", or "toggle"');
      }
      return switchShield(dir, action, {
        mode: args.mode as ProtectionMode | undefined,
        author: typeof args.author === 'string' ? args.author : undefined,
        year: typeof args.year === 'string' ? args.year : undefined,
        crawlerScope: args.crawlerScope as CrawlerScope | undefined,
        ciGuard: args.ciGuard as CiGuardMode | undefined,
        edgeSnippets: typeof args.edgeSnippets === 'boolean' ? args.edgeSnippets : undefined,
        contributing: typeof args.contributing === 'boolean' ? args.contributing : undefined,
        llmsTxt: typeof args.llmsTxt === 'boolean' ? args.llmsTxt : undefined,
        forceRelicense: typeof args.forceRelicense === 'boolean' ? args.forceRelicense : undefined,
        purgeState: Boolean(args.purgeState),
        dryRun: Boolean(args.dryRun),
      });
    }

    case 'no_claude_check_pr':
      return checkPr({
        rootDir: dir,
        baseRef: typeof args.baseRef === 'string' ? args.baseRef : undefined,
        headRef: typeof args.headRef === 'string' ? args.headRef : undefined,
        prTitle: typeof args.prTitle === 'string' ? args.prTitle : undefined,
        prBody: typeof args.prBody === 'string' ? args.prBody : undefined,
        requireShieldFiles: Boolean(args.requireShieldFiles),
        requireMitnc: Boolean(args.requireMitnc),
        blockMcpConfig: typeof args.blockMcpConfig === 'boolean' ? args.blockMcpConfig : undefined,
      });

    case 'no_claude_sync_ips': {
      const format = (args.format || 'nginx') as IpBlockFormat;
      const feed = await fetchAnthropicBotIps();
      return {
        sourceUrl: feed.sourceUrl,
        creationTime: feed.creationTime,
        count: feed.ipv4.length + feed.ipv6.length,
        format,
        rules: formatIpBlockRules(feed, format),
      };
    }

    case 'no_claude_revert':
      return revertShield(dir, {
        dryRun: Boolean(args.dryRun),
        restoreBackup: true,
        purgeState: Boolean(args.purgeState),
      });

    default:
      throw new Error(`Unknown MCP tool: ${name}`);
  }
}

export async function handleMcpMessage(
  msg: JsonRpcRequest
): Promise<JsonRpcResponse | null> {
  // Notifications have no id and expect no response
  if (msg.id === undefined) {
    return null;
  }

  const id = msg.id ?? null;

  try {
    switch (msg.method) {
      case 'initialize': {
        const clientProto =
          typeof msg.params?.protocolVersion === 'string'
            ? msg.params.protocolVersion
            : '2024-11-05';
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: clientProto,
            capabilities: {
              tools: {},
            },
            serverInfo: SERVER_INFO,
          },
        };
      }

      case 'ping':
        return { jsonrpc: '2.0', id, result: {} };

      case 'tools/list':
        return {
          jsonrpc: '2.0',
          id,
          result: {
            tools: MCP_TOOLS,
          },
        };

      case 'tools/call': {
        const toolName = msg.params?.name;
        const toolArgs = (msg.params?.arguments || {}) as Record<string, any>;
        try {
          const data = await executeToolCall(toolName, toolArgs);
          return {
            jsonrpc: '2.0',
            id,
            result: {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify(data, null, 2),
                },
              ],
              isError: false,
            },
          };
        } catch (err: any) {
          return {
            jsonrpc: '2.0',
            id,
            result: {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify(
                    {
                      error: err?.name || 'Error',
                      message: err?.message || String(err),
                      reasons: err?.reasons || undefined,
                    },
                    null,
                    2
                  ),
                },
              ],
              isError: true,
            },
          };
        }
      }

      default:
        return {
          jsonrpc: '2.0',
          id,
          error: {
            code: -32601,
            message: `Method not found: ${msg.method}`,
          },
        };
    }
  } catch (err: any) {
    return {
      jsonrpc: '2.0',
      id,
      error: {
        code: -32603,
        message: err?.message || 'Internal MCP server error',
      },
    };
  }
}

export function startMcpStdioServer(): void {
  const rl = readline.createInterface({
    input: process.stdin,
    terminal: false,
  });

  rl.on('line', async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed: JsonRpcRequest;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      const errResp: JsonRpcResponse = {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error' },
      };
      process.stdout.write(JSON.stringify(errResp) + '\n');
      return;
    }

    const response = await handleMcpMessage(parsed);
    if (response) {
      process.stdout.write(JSON.stringify(response) + '\n');
    }
  });
}
