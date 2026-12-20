export type ProtectionMode = 'soft' | 'strict';

export type CrawlerScope = 'all' | 'training-only';

export type CiGuardMode = 'block' | 'warn' | 'off';

export type IpBlockFormat =
  | 'nginx'
  | 'cloudflare'
  | 'caddy'
  | 'apache'
  | 'iptables'
  | 'plain'
  | 'json';

export type DetectedEcosystem =
  | 'node'
  | 'rust'
  | 'python'
  | 'composer'
  | 'go'
  | 'ruby'
  | 'huggingface'
  | 'docs-web';

export interface WebTarget {
  framework: string;
  robotsPath: string;
  wellKnownDir: string;
  staticRootDir: string;
}

export interface ContributorInfo {
  name: string;
  email: string;
  commits: number;
}

export interface LicenseAudit {
  detectedLicenseId: string | null;
  licenseFilePath: string | null;
  isGplFamily: boolean;
  isOsiApproved: boolean;
  isAlreadyMitnc: boolean;
  detectedCopyrightHolder: string | null;
  detectedCopyrightYear: string | null;
}

export interface RelicenseRisk {
  code:
    | 'MULTI_CONTRIBUTOR_NO_CLA'
    | 'GPL_INCOMPATIBLE'
    | 'NON_OSI_SOURCE_AVAILABLE'
    | 'EXISTING_NON_MIT_LICENSE';
  severity: 'high' | 'medium' | 'info';
  title: string;
  message: string;
}

export interface ActiveProtectionLayers {
  mitncLicense: boolean;
  claudeSettings: boolean;
  claudeIgnore: boolean;
  claudeMd: boolean;
  robotsTxt: boolean;
  tdmRep: boolean;
  llmsTxt: boolean;
  contributingMd: boolean;
  edgeConfigs: boolean;
  githubAction: boolean;
  readmeBadge: boolean;
  customConfig: boolean;
}

export interface NoClaudeConfig {
  mode?: ProtectionMode;
  crawlerScope?: CrawlerScope;
  ciGuard?: CiGuardMode;
  claudeIgnore?: boolean;
  contributing?: boolean;
  llmsTxt?: boolean;
  edgeSnippets?: boolean;
  readmeBadge?: boolean;
  /** Additional regex patterns (case-insensitive) to flag in check-pr & GitHub Action */
  extraPatterns?: string[];
  /** When true, check-pr flags PRs that introduce .mcp.json or .claude/settings.local.json */
  blockMcpConfig?: boolean;
}

export interface RepoAuditReport {
  rootDir: string;
  repoName: string;
  isGitRepo: boolean;
  ecosystems: DetectedEcosystem[];
  webTargets: WebTarget[];
  license: LicenseAudit;
  contributors: ContributorInfo[];
  hasMultipleHumanContributors: boolean;
  relicenseRisks: RelicenseRisk[];
  activeLayers: ActiveProtectionLayers;
  config: NoClaudeConfig | null;
}

export interface ApplyOptions {
  rootDir: string;
  mode: ProtectionMode;
  author?: string;
  year?: string;
  crawlerScope?: CrawlerScope;
  claudeCodeBlock?: boolean;
  claudeIgnore?: boolean;
  robotsBlock?: boolean;
  tdmRep?: boolean;
  llmsTxt?: boolean;
  contributing?: boolean;
  edgeSnippets?: boolean;
  ciGuard?: CiGuardMode;
  readmeBadge?: boolean;
  forceRelicense?: boolean;
  dryRun?: boolean;
}

export interface FileChange {
  relativePath: string;
  action: 'created' | 'updated' | 'unchanged' | 'deleted';
  summary: string;
}

export interface ApplyResult {
  modeApplied: ProtectionMode;
  downgradedFromStrict: boolean;
  downgradeReason?: string;
  audit: RepoAuditReport;
  changes: FileChange[];
  warnings: string[];
}

export interface CommitCheckIssue {
  sha: string;
  subject: string;
  author: string;
  matchedIndicator: string;
}

export interface CheckPrResult {
  passed: boolean;
  commitIssues: CommitCheckIssue[];
  bodyIssues: string[];
  fileIssues: string[];
  missingShieldLayers: string[];
}
