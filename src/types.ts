export type ProtectionMode = 'soft' | 'strict';

export type CrawlerScope = 'all' | 'training-only';

export type CiGuardMode = 'block' | 'warn' | 'off';

export type DetectedEcosystem =
  | 'node'
  | 'rust'
  | 'python'
  | 'composer'
  | 'go'
  | 'ruby'
  | 'docs-web';

export interface WebTarget {
  framework: string;
  robotsPath: string;
  wellKnownDir: string;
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
  claudeMd: boolean;
  robotsTxt: boolean;
  tdmRep: boolean;
  edgeConfigs: boolean;
  githubAction: boolean;
  readmeBadge: boolean;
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
}

export interface ApplyOptions {
  rootDir: string;
  mode: ProtectionMode;
  author?: string;
  year?: string;
  crawlerScope?: CrawlerScope;
  claudeCodeBlock?: boolean;
  robotsBlock?: boolean;
  tdmRep?: boolean;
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
  missingShieldLayers: string[];
}
