/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Local Development File Storage Service (Isolated Dev/Test Only).
 *
 * - Strictly refuses writes in NODE_ENV=production (Firebase Cloud Storage requires Blaze billing,
 *   and external S3-compatible object storage configuration was removed to keep configuration minimal).
 * - Preserves MIME/magic-byte validation, SVG sanitization, SHA-256 checksums, tenant path confinement,
 *   and role/uploader authorization checks for local development and tests.
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { DomainRuleError, sanitizeImportedSvg } from './engine';

export interface StoredFileMetadata {
  id: string;
  tenantId: string;
  uploadedByUserId: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  sha256Hex: string;
  storageProvider: 'local_dev';
  storageKey: string;
  createdAt: string;
}

export interface StoredFileDownload {
  metadata: StoredFileMetadata;
  buffer: Buffer;
}

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MiB
const MAX_BASE64_CHAR_LENGTH = Math.ceil(MAX_UPLOAD_BYTES * 1.4);

const ALLOWED_MIME_TYPES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/svg+xml',
  'text/plain',
]);

const ALLOWED_EXTENSIONS_BY_MIME: Record<string, string[]> = {
  'application/pdf': ['.pdf'],
  'image/png': ['.png'],
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/webp': ['.webp'],
  'image/svg+xml': ['.svg'],
  'text/plain': ['.txt', '.log', '.csv', '.md'],
};

const FORBIDDEN_EXTENSIONS = new Set([
  '.html',
  '.htm',
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.jsx',
  '.tsx',
  '.php',
  '.sh',
  '.bash',
  '.bat',
  '.cmd',
  '.exe',
  '.dll',
  '.vbs',
  '.ps1',
  '.jsp',
  '.asp',
  '.aspx',
]);

function sanitizeFilename(raw: string): string {
  const input = String(raw || 'document.bin');
  if (input.includes('\0')) {
    throw new DomainRuleError(
      'INVALID_FILENAME',
      'Filename contains forbidden NUL byte characters.',
      400
    );
  }
  const normalizedSeparators = input.replace(/\\/g, '/');
  const base = path.posix.basename(normalizedSeparators).trim();
  if (!base || base === '.' || base === '..') {
    throw new DomainRuleError(
      'INVALID_FILENAME',
      'Filename must reference a valid file name.',
      400
    );
  }
  const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120);
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    throw new DomainRuleError('INVALID_FILENAME', 'Filename is invalid after sanitization.', 400);
  }
  const lower = cleaned.toLowerCase();
  for (const ext of FORBIDDEN_EXTENSIONS) {
    if (lower.endsWith(ext)) {
      throw new DomainRuleError(
        'FORBIDDEN_FILE_EXTENSION',
        `Executable or active-content extension '${ext}' is strictly prohibited.`,
        400
      );
    }
  }
  return cleaned;
}

function assertContentMatchesMimeAndExtension(
  filename: string,
  mimeType: string,
  buffer: Buffer
): void {
  const ext = path.posix.extname(filename).toLowerCase();
  const allowedExts = ALLOWED_EXTENSIONS_BY_MIME[mimeType];
  if (allowedExts && ext && !allowedExts.includes(ext)) {
    throw new DomainRuleError(
      'FILE_EXTENSION_MIME_MISMATCH',
      `File extension '${ext}' does not match declared MIME type '${mimeType}'.`,
      400
    );
  }

  if (mimeType === 'application/pdf') {
    if (!buffer.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
      throw new DomainRuleError(
        'MALFORMED_FILE_MAGIC_BYTES',
        'File payload does not have a valid PDF header signature.',
        400
      );
    }
    return;
  }

  if (mimeType === 'image/png') {
    const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    if (buffer.length < 8 || !buffer.subarray(0, 8).equals(pngSig)) {
      throw new DomainRuleError(
        'MALFORMED_FILE_MAGIC_BYTES',
        'File payload does not have a valid PNG header signature.',
        400
      );
    }
    return;
  }

  if (mimeType === 'image/jpeg') {
    if (buffer.length < 3 || buffer[0] !== 0xff || buffer[1] !== 0xd8 || buffer[2] !== 0xff) {
      throw new DomainRuleError(
        'MALFORMED_FILE_MAGIC_BYTES',
        'File payload does not have a valid JPEG header signature.',
        400
      );
    }
    return;
  }

  if (mimeType === 'image/webp') {
    if (
      buffer.length < 12 ||
      !buffer.subarray(0, 4).equals(Buffer.from('RIFF')) ||
      !buffer.subarray(8, 12).equals(Buffer.from('WEBP'))
    ) {
      throw new DomainRuleError(
        'MALFORMED_FILE_MAGIC_BYTES',
        'File payload does not have a valid WEBP header signature.',
        400
      );
    }
    return;
  }

  if (mimeType === 'image/svg+xml') {
    const head = buffer.toString('utf-8', 0, Math.min(buffer.length, 4096)).trim();
    if (!/^<\?xml[\s\S]*<svg[\s>]|^<!--[\s\S]*<svg[\s>]|^<svg[\s>]/i.test(head)) {
      throw new DomainRuleError(
        'MALFORMED_FILE_MAGIC_BYTES',
        'SVG payload must begin with a valid XML/SVG root element.',
        400
      );
    }
    return;
  }

  if (mimeType === 'text/plain') {
    if (buffer.includes(0)) {
      throw new DomainRuleError(
        'MALFORMED_FILE_MAGIC_BYTES',
        'Plain-text payload cannot contain binary NUL bytes.',
        400
      );
    }
  }
}

function sha256Hex(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export class ObjectStorageService {
  private readonly localBaseDir: string;
  private readonly localIndexPath: string;

  constructor(options?: { customLocalDir?: string }) {
    this.localBaseDir = path.resolve(
      options?.customLocalDir || path.join(process.cwd(), '.data', 'uploads')
    );
    this.localIndexPath = path.join(this.localBaseDir, '_metadata_index.json');
  }

  public getActiveProviderType(): 'local_dev' {
    return 'local_dev';
  }

  private resolveConfinedLocalPath(relativeKey: string): string {
    const normalizedBase = path.resolve(this.localBaseDir);
    const resolved = path.resolve(normalizedBase, relativeKey);
    if (!resolved.startsWith(normalizedBase + path.sep)) {
      throw new DomainRuleError(
        'STORAGE_PATH_TRAVERSAL_BLOCKED',
        'Invalid storage key: path escapes storage boundary.',
        400
      );
    }
    return resolved;
  }

  private loadLocalIndex(): StoredFileMetadata[] {
    if (!fs.existsSync(this.localIndexPath)) return [];
    try {
      const parsed = JSON.parse(fs.readFileSync(this.localIndexPath, 'utf-8'));
      return Array.isArray(parsed) ? (parsed as StoredFileMetadata[]) : [];
    } catch {
      return [];
    }
  }

  private saveLocalIndex(items: StoredFileMetadata[]): void {
    fs.mkdirSync(this.localBaseDir, { recursive: true });
    const tmp = `${this.localIndexPath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(items, null, 2), 'utf-8');
    fs.renameSync(tmp, this.localIndexPath);
  }

  public async uploadFile(params: {
    tenantId: string;
    uploadedByUserId: string;
    originalName: string;
    mimeType: string;
    contentBase64: string;
  }): Promise<StoredFileMetadata> {
    const cleanMime = String(params.mimeType || '').trim().toLowerCase();
    if (!ALLOWED_MIME_TYPES.has(cleanMime)) {
      throw new DomainRuleError(
        'UNSUPPORTED_FILE_TYPE',
        `File type '${cleanMime}' is not allowed. Permitted types: PDF, PNG, JPEG, WEBP, SVG, plain text.`,
        400
      );
    }

    const rawBase64 = String(params.contentBase64 || '').trim().replace(/\s+/g, '');
    if (!rawBase64) {
      throw new DomainRuleError('EMPTY_FILE_UPLOAD', 'File contentBase64 is required.', 400);
    }
    if (rawBase64.length > MAX_BASE64_CHAR_LENGTH) {
      throw new DomainRuleError(
        'FILE_TOO_LARGE',
        `Encoded upload payload exceeds maximum allowed size (${MAX_UPLOAD_BYTES} bytes).`,
        413
      );
    }
    if (!/^[A-Za-z0-9+/=]+$/.test(rawBase64) || rawBase64.length % 4 === 1) {
      throw new DomainRuleError('MALFORMED_BASE64_PAYLOAD', 'Upload contentBase64 is not valid base64.', 400);
    }

    const cleanName = sanitizeFilename(params.originalName);
    let buffer = Buffer.from(rawBase64, 'base64');
    if (buffer.length === 0) {
      throw new DomainRuleError('EMPTY_FILE_UPLOAD', 'Decoded file payload is empty.', 400);
    }
    if (buffer.length > MAX_UPLOAD_BYTES) {
      throw new DomainRuleError(
        'FILE_TOO_LARGE',
        `Uploaded file exceeds maximum allowed size of ${MAX_UPLOAD_BYTES} bytes.`,
        413
      );
    }

    assertContentMatchesMimeAndExtension(cleanName, cleanMime, buffer);

    if (cleanMime === 'image/svg+xml') {
      const sanitized = sanitizeImportedSvg(buffer.toString('utf-8'));
      if (!sanitized.sanitizedSvg || !/<svg[\s>]/i.test(sanitized.sanitizedSvg)) {
        throw new DomainRuleError('MALFORMED_FILE_MAGIC_BYTES', 'Sanitized SVG payload has no valid <svg> element.', 400);
      }
      buffer = Buffer.from(sanitized.sanitizedSvg, 'utf-8');
    }

    if ((process.env.NODE_ENV || 'development').trim().toLowerCase() === 'production') {
      throw new DomainRuleError(
        'BINARY_UPLOADS_UNAVAILABLE_ON_SPARK',
        'Binary file uploads are disabled in production on the zero-billing Firebase Spark tier (Firebase Cloud Storage requires Blaze billing).',
        503
      );
    }

    const cleanTenant = params.tenantId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const id = `file_${crypto.randomBytes(12).toString('hex')}`;
    const storageKey = `tenants/${cleanTenant}/${id}_${cleanName}`;
    const digest = sha256Hex(buffer);
    const createdAt = new Date().toISOString();

    const metadata: StoredFileMetadata = {
      id,
      tenantId: params.tenantId,
      uploadedByUserId: params.uploadedByUserId,
      originalName: cleanName,
      mimeType: cleanMime,
      sizeBytes: buffer.length,
      sha256Hex: digest,
      storageProvider: 'local_dev',
      storageKey,
      createdAt,
    };

    const targetPath = this.resolveConfinedLocalPath(storageKey);
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(targetPath, buffer);
    const items = this.loadLocalIndex();
    items.unshift(metadata);
    this.saveLocalIndex(items);
    return metadata;
  }

  public async listFilesForTenant(tenantId: string): Promise<StoredFileMetadata[]> {
    return this.loadLocalIndex().filter((item) => item.tenantId === tenantId);
  }

  public async retrieveFileForTenant(tenantId: string, fileId: string): Promise<StoredFileDownload> {
    const cleanTenant = tenantId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const metadata = this.loadLocalIndex().find((item) => item.id === fileId) || null;
    if (metadata && (metadata.tenantId !== tenantId || !metadata.storageKey.startsWith(`tenants/${cleanTenant}/`))) {
      throw new DomainRuleError(
        'TENANT_FILE_ISOLATION_VIOLATION',
        'Requested file does not belong to your authenticated institution.',
        403
      );
    }
    if (!metadata) {
      throw new DomainRuleError('FILE_NOT_FOUND', 'Requested file was not found.', 404);
    }

    const targetPath = this.resolveConfinedLocalPath(metadata.storageKey);
    if (!fs.existsSync(targetPath)) {
      throw new DomainRuleError('FILE_CONTENT_MISSING', 'Stored file payload is missing.', 404);
    }
    const buffer = fs.readFileSync(targetPath);

    if (sha256Hex(buffer) !== metadata.sha256Hex) {
      throw new DomainRuleError(
        'FILE_INTEGRITY_MISMATCH',
        'Stored file checksum verification failed.',
        500
      );
    }

    return { metadata, buffer };
  }

  public async deleteFileForTenant(params: {
    tenantId: string;
    fileId: string;
    actorUserId: string;
    actorRole: string;
  }): Promise<StoredFileMetadata> {
    const cleanTenant = params.tenantId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const existing = await this.retrieveFileForTenant(params.tenantId, params.fileId);
    const meta = existing.metadata;
    const isAdminStaff =
      params.actorRole === 'CHIEF_WARDEN' || params.actorRole === 'HOSTEL_OFFICE';
    if (!isAdminStaff && meta.uploadedByUserId !== params.actorUserId) {
      throw new DomainRuleError(
        'FILE_DELETE_FORBIDDEN',
        'Only institutional administrators or the original uploader may delete this file.',
        403
      );
    }
    if (!meta.storageKey.startsWith(`tenants/${cleanTenant}/`)) {
      throw new DomainRuleError(
        'TENANT_FILE_ISOLATION_VIOLATION',
        'Requested file does not belong to your authenticated institution.',
        403
      );
    }

    const targetPath = this.resolveConfinedLocalPath(meta.storageKey);
    if (fs.existsSync(targetPath)) {
      fs.unlinkSync(targetPath);
    }

    const items = this.loadLocalIndex().filter(
      (item) => !(item.id === meta.id && item.tenantId === params.tenantId)
    );
    this.saveLocalIndex(items);

    return meta;
  }

  public async replaceFileForTenant(params: {
    tenantId: string;
    fileId: string;
    actorUserId: string;
    actorRole: string;
    originalName: string;
    mimeType: string;
    contentBase64: string;
  }): Promise<{ previous: StoredFileMetadata; current: StoredFileMetadata }> {
    const existing = await this.retrieveFileForTenant(params.tenantId, params.fileId);
    const isAdminStaff =
      params.actorRole === 'CHIEF_WARDEN' || params.actorRole === 'HOSTEL_OFFICE';
    if (!isAdminStaff && existing.metadata.uploadedByUserId !== params.actorUserId) {
      throw new DomainRuleError(
        'FILE_REPLACE_FORBIDDEN',
        'Only institutional administrators or the original uploader may replace this file.',
        403
      );
    }

    const current = await this.uploadFile({
      tenantId: params.tenantId,
      uploadedByUserId: params.actorUserId,
      originalName: params.originalName,
      mimeType: params.mimeType,
      contentBase64: params.contentBase64,
    });

    await this.deleteFileForTenant({
      tenantId: params.tenantId,
      fileId: params.fileId,
      actorUserId: params.actorUserId,
      actorRole: params.actorRole,
    });

    return { previous: existing.metadata, current };
  }
}
