export type IntegritySeverity = 'ERROR' | 'WARNING';

export type IntegrityCategory =
  | 'HARDCODED_URL'
  | 'API_BOUNDARY'
  | 'ENVIRONMENT_CONFIG'
  | 'SECRET_EXPOSURE'
  | 'DEBUG_ARTIFACT'
  | 'CLIENT_SERVER_BOUNDARY'
  | 'PRODUCTION_BUNDLE'
  | 'ALLOWLIST_POLICY';

export type RemediationClassification =
  | 'BACKEND_API_URL'
  | 'PUBLIC_FRONTEND_CONFIG'
  | 'DATABASE_CONNECTION_STRING'
  | 'API_KEY'
  | 'AUTH_SECRET'
  | 'OAUTH_CREDENTIAL'
  | 'THIRD_PARTY_CREDENTIAL'
  | 'INTERNAL_SERVICE_ENDPOINT'
  | 'WEBSOCKET_ENDPOINT'
  | 'ENVIRONMENT_CONFIG'
  | 'AMBIGUOUS_MANUAL_REVIEW';

export interface IntegrityFinding {
  ruleId: string;
  severity: IntegritySeverity;
  category: IntegrityCategory;
  file: string;
  line: number;
  column: number;
  message: string;
  remediationHint: string;
  classification?: RemediationClassification;
  isSecret?: boolean;
  suggestedEnvVar?: string;
  redactedPreview?: string;
}

export interface AllowlistEntry {
  id: string;
  ruleId: string;
  file: string;
  reason: string;
  approvedOn: string;
  pattern?: string;
}

export interface ScannerReport {
  ok: boolean;
  scanner: string;
  scannedFilesCount: number;
  errorCount: number;
  warningCount: number;
  findings: IntegrityFinding[];
  metadata?: Record<string, unknown>;
}
