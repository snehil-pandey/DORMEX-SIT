/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Replaceable Durable File & Document Object Storage Service.
 *
 * Storage Providers:
 * 1. S3-Compatible External Object Storage (AWS S3, Cloudflare R2, DigitalOcean Spaces,
 *    Backblaze B2, MinIO) via zero-dependency AWS Signature V4 (`OBJECT_STORAGE_*`).
 * 2. MongoDB GridFS Durable Storage (`dormex_files` bucket + `dormex_stored_files` metadata)
 *    when MongoDB Atlas is connected — enforces strict `tenants/<tenantId>/...` prefix isolation.
 * 3. Isolated Dev/Test Confined Storage (ONLY when customLocalDir is provided or non-prod local test;
 *    strictly refused in production).
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { GridFSBucket } from 'mongodb';
import { DomainRuleError, sanitizeImportedSvg } from './engine';
import { MONGO_COLLECTIONS, MongoStorageAdapter } from './mongoAdapter';

export interface StoredFileMetadata {
  id: string;
  tenantId: string;
  uploadedByUserId: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  sha256Hex: string;
  storageProvider: 's3_compatible' | 'mongodb_gridfs' | 'local_dev';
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
  const safe = base.replace(/\.\.+/g, '_').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120);
  if (!safe || safe === '.' || safe === '..') {
    throw new DomainRuleError('INVALID_FILENAME', 'Filename is empty or invalid after sanitization.', 400);
  }
  return safe;
}

function assertContentMatchesMimeAndExtension(
  cleanName: string,
  cleanMime: string,
  buffer: Buffer
): void {
  const ext = path.extname(cleanName).toLowerCase();
  if (FORBIDDEN_EXTENSIONS.has(ext)) {
    throw new DomainRuleError(
      'FORBIDDEN_FILE_EXTENSION',
      `File extension '${ext}' is prohibited for security reasons.`,
      400
    );
  }
  const allowedExts = ALLOWED_EXTENSIONS_BY_MIME[cleanMime] || [];
  if (!ext || !allowedExts.includes(ext)) {
    throw new DomainRuleError(
      'MIME_EXTENSION_MISMATCH',
      `Filename extension '${ext || '(none)'}' does not match declared MIME type '${cleanMime}'.`,
      400
    );
  }

  if (cleanMime === 'application/pdf') {
    if (buffer.length < 5 || buffer.subarray(0, 5).toString('ascii') !== '%PDF-') {
      throw new DomainRuleError('MALFORMED_FILE_MAGIC_BYTES', 'Payload does not match PDF file signature.', 400);
    }
  } else if (cleanMime === 'image/png') {
    const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    if (buffer.length < 8 || !buffer.subarray(0, 8).equals(pngSig)) {
      throw new DomainRuleError('MALFORMED_FILE_MAGIC_BYTES', 'Payload does not match PNG file signature.', 400);
    }
  } else if (cleanMime === 'image/jpeg') {
    if (buffer.length < 3 || buffer[0] !== 0xff || buffer[1] !== 0xd8 || buffer[2] !== 0xff) {
      throw new DomainRuleError('MALFORMED_FILE_MAGIC_BYTES', 'Payload does not match JPEG file signature.', 400);
    }
  } else if (cleanMime === 'image/webp') {
    if (
      buffer.length < 12 ||
      buffer.subarray(0, 4).toString('ascii') !== 'RIFF' ||
      buffer.subarray(8, 12).toString('ascii') !== 'WEBP'
    ) {
      throw new DomainRuleError('MALFORMED_FILE_MAGIC_BYTES', 'Payload does not match WEBP file signature.', 400);
    }
  } else if (cleanMime === 'image/svg+xml') {
    const text = buffer.toString('utf-8').trim();
    if (!/<svg[\s>]/i.test(text)) {
      throw new DomainRuleError('MALFORMED_FILE_MAGIC_BYTES', 'SVG upload must contain a valid <svg> root element.', 400);
    }
  } else if (cleanMime === 'text/plain') {
    if (buffer.includes(0x00)) {
      throw new DomainRuleError('MALFORMED_FILE_MAGIC_BYTES', 'Binary NUL bytes are not permitted in plain-text uploads.', 400);
    }
  }
}

function sha256Hex(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac('sha256', key).update(data).digest();
}

function signS3Request(params: {
  method: 'PUT' | 'GET' | 'DELETE';
  endpointUrl: string;
  bucket: string;
  objectKey: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  payloadHash: string;
  contentType?: string;
}): { url: string; headers: Record<string, string> } {
  const endpoint = new URL(params.endpointUrl);
  const cleanBucket = encodeURIComponent(params.bucket);
  const cleanKey = params.objectKey
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  const canonicalUri = `/${cleanBucket}/${cleanKey}`;
  const fullUrl = `${endpoint.origin}${canonicalUri}`;

  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const service = 's3';

  const headerMap: Record<string, string> = {
    host: endpoint.host,
    'x-amz-content-sha256': params.payloadHash,
    'x-amz-date': amzDate,
  };
  if (params.contentType) {
    headerMap['content-type'] = params.contentType;
  }

  const sortedKeys = Object.keys(headerMap).sort();
  const canonicalHeaders = sortedKeys.map((k) => `${k}:${headerMap[k].trim()}\n`).join('');
  const signedHeaders = sortedKeys.join(';');

  const canonicalRequest = [
    params.method,
    canonicalUri,
    '',
    canonicalHeaders,
    signedHeaders,
    params.payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${params.region}/${service}/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = hmacSha256(`AWS4${params.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, params.region);
  const kService = hmacSha256(kRegion, service);
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');

  const authorization = `AWS4-HMAC-SHA256 Credential=${params.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  return {
    url: fullUrl,
    headers: {
      ...headerMap,
      Authorization: authorization,
    },
  };
}

export class ObjectStorageService {
  private readonly localBaseDir: string;
  private readonly localIndexPath: string;
  private readonly fetchImpl: typeof fetch;
  private mongoAdapter: MongoStorageAdapter | null = null;

  constructor(options?: {
    customLocalDir?: string;
    mongoAdapter?: MongoStorageAdapter | null;
    fetchImpl?: typeof fetch;
  }) {
    this.localBaseDir = path.resolve(
      options?.customLocalDir || path.join(process.cwd(), '.data', 'uploads')
    );
    this.localIndexPath = path.join(this.localBaseDir, '_metadata_index.json');
    this.mongoAdapter = options?.mongoAdapter ?? null;
    this.fetchImpl = options?.fetchImpl ?? fetch;
  }

  public attachMongoAdapter(adapter: MongoStorageAdapter | null): void {
    this.mongoAdapter = adapter;
  }

  private getS3Config(): {
    endpoint: string;
    bucket: string;
    region: string;
    accessKeyId: string;
    secretAccessKey: string;
  } | null {
    const endpoint = (process.env.OBJECT_STORAGE_ENDPOINT || '').trim();
    const bucket = (process.env.OBJECT_STORAGE_BUCKET || '').trim();
    const accessKeyId = (process.env.OBJECT_STORAGE_ACCESS_KEY_ID || '').trim();
    const secretAccessKey = (process.env.OBJECT_STORAGE_SECRET_ACCESS_KEY || '').trim();
    const region = (process.env.OBJECT_STORAGE_REGION || 'auto').trim() || 'auto';
    if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
      return null;
    }
    return { endpoint, bucket, region, accessKeyId, secretAccessKey };
  }

  public getActiveProviderType(): 's3_compatible' | 'mongodb_gridfs' | 'local_dev' {
    if (this.getS3Config()) return 's3_compatible';
    if (this.mongoAdapter && this.mongoAdapter.isConnected()) return 'mongodb_gridfs';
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

    const cleanTenant = params.tenantId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const id = `file_${crypto.randomBytes(12).toString('hex')}`;
    const storageKey = `tenants/${cleanTenant}/${id}_${cleanName}`;
    const digest = sha256Hex(buffer);
    const createdAt = new Date().toISOString();
    const provider = this.getActiveProviderType();
    const isDeployed =
      (process.env.NODE_ENV || 'development').trim().toLowerCase() === 'production' ||
      (process.env.APP_ENV || '').trim().toLowerCase() === 'staging';

    if (provider === 'local_dev' && isDeployed) {
      throw new DomainRuleError(
        'EPHEMERAL_STORAGE_FORBIDDEN_IN_PROD',
        'Local instance filesystem storage is disabled in production and staging environments. Configure OBJECT_STORAGE_* or MongoDB Atlas.',
        503
      );
    }

    const metadata: StoredFileMetadata = {
      id,
      tenantId: params.tenantId,
      uploadedByUserId: params.uploadedByUserId,
      originalName: cleanName,
      mimeType: cleanMime,
      sizeBytes: buffer.length,
      sha256Hex: digest,
      storageProvider: provider,
      storageKey,
      createdAt,
    };

    const s3 = this.getS3Config();
    if (provider === 's3_compatible' && s3) {
      const signed = signS3Request({
        method: 'PUT',
        endpointUrl: s3.endpoint,
        bucket: s3.bucket,
        objectKey: storageKey,
        region: s3.region,
        accessKeyId: s3.accessKeyId,
        secretAccessKey: s3.secretAccessKey,
        payloadHash: digest,
        contentType: cleanMime,
      });
      const res = await this.fetchImpl(signed.url, {
        method: 'PUT',
        headers: signed.headers,
        body: new Uint8Array(buffer),
      });
      if (!res.ok) {
        throw new DomainRuleError(
          'OBJECT_STORAGE_UPLOAD_FAILED',
          `External object storage rejected upload (HTTP ${res.status}).`,
          502
        );
      }

      try {
        if (this.mongoAdapter && this.mongoAdapter.isConnected()) {
          await this.mongoAdapter
            .getDb()!
            .collection(MONGO_COLLECTIONS.STORED_FILES)
            .insertOne(metadata as never);
        } else {
          const items = this.loadLocalIndex();
          items.unshift(metadata);
          this.saveLocalIndex(items);
        }
      } catch (metaErr) {
        const delSigned = signS3Request({
          method: 'DELETE',
          endpointUrl: s3.endpoint,
          bucket: s3.bucket,
          objectKey: storageKey,
          region: s3.region,
          accessKeyId: s3.accessKeyId,
          secretAccessKey: s3.secretAccessKey,
          payloadHash: sha256Hex(''),
        });
        await this.fetchImpl(delSigned.url, { method: 'DELETE', headers: delSigned.headers }).catch(() => {});
        throw metaErr;
      }
      return metadata;
    }

    if (provider === 'mongodb_gridfs' && this.mongoAdapter?.isConnected()) {
      const db = this.mongoAdapter.getDb()!;
      const bucket = new GridFSBucket(db, { bucketName: 'dormex_files' });
      const uploadStream = bucket.openUploadStream(storageKey, {
        metadata: {
          fileId: metadata.id,
          tenantId: metadata.tenantId,
          contentType: cleanMime,
          sha256Hex: metadata.sha256Hex,
        },
      });
      const uploadStreamId = uploadStream.id;
      await new Promise<void>((resolve, reject) => {
        uploadStream.on('error', reject);
        uploadStream.on('finish', () => resolve());
        uploadStream.end(buffer);
      });
      try {
        await db.collection(MONGO_COLLECTIONS.STORED_FILES).insertOne(metadata as never);
      } catch (metaErr) {
        // Compensate orphaned GridFS chunks when metadata write fails
        await bucket.delete(uploadStreamId).catch(() => {});
        throw metaErr;
      }
      return metadata;
    }

    // Local development/test confined storage
    const targetPath = this.resolveConfinedLocalPath(storageKey);
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(targetPath, buffer);
    const items = this.loadLocalIndex();
    items.unshift(metadata);
    this.saveLocalIndex(items);
    return metadata;
  }

  public async listFilesForTenant(tenantId: string): Promise<StoredFileMetadata[]> {
    if (this.mongoAdapter && this.mongoAdapter.isConnected()) {
      const docs = await this.mongoAdapter
        .getDb()!
        .collection(MONGO_COLLECTIONS.STORED_FILES)
        .find({ tenantId })
        .sort({ createdAt: -1 })
        .toArray();
      return docs.map((d) => ({
        id: String(d.id),
        tenantId: String(d.tenantId),
        uploadedByUserId: String(d.uploadedByUserId),
        originalName: String(d.originalName),
        mimeType: String(d.mimeType),
        sizeBytes: Number(d.sizeBytes),
        sha256Hex: String(d.sha256Hex),
        storageProvider: d.storageProvider as StoredFileMetadata['storageProvider'],
        storageKey: String(d.storageKey),
        createdAt: String(d.createdAt),
      }));
    }

    return this.loadLocalIndex().filter((item) => item.tenantId === tenantId);
  }

  public async retrieveFileForTenant(tenantId: string, fileId: string): Promise<StoredFileDownload> {
    let metadata: StoredFileMetadata | null = null;
    const cleanTenant = tenantId.replace(/[^a-zA-Z0-9_-]/g, '_');

    if (this.mongoAdapter && this.mongoAdapter.isConnected()) {
      const doc = await this.mongoAdapter
        .getDb()!
        .collection(MONGO_COLLECTIONS.STORED_FILES)
        .findOne({ id: fileId });
      if (doc) {
        if (String(doc.tenantId) !== tenantId || !String(doc.storageKey).startsWith(`tenants/${cleanTenant}/`)) {
          throw new DomainRuleError(
            'TENANT_FILE_ISOLATION_VIOLATION',
            'Requested file does not belong to your authenticated institution.',
            403
          );
        }
        metadata = {
          id: String(doc.id),
          tenantId: String(doc.tenantId),
          uploadedByUserId: String(doc.uploadedByUserId),
          originalName: String(doc.originalName),
          mimeType: String(doc.mimeType),
          sizeBytes: Number(doc.sizeBytes),
          sha256Hex: String(doc.sha256Hex),
          storageProvider: doc.storageProvider as StoredFileMetadata['storageProvider'],
          storageKey: String(doc.storageKey),
          createdAt: String(doc.createdAt),
        };
      }
    } else {
      const found = this.loadLocalIndex().find((item) => item.id === fileId);
      if (found) {
        if (found.tenantId !== tenantId || !found.storageKey.startsWith(`tenants/${cleanTenant}/`)) {
          throw new DomainRuleError(
            'TENANT_FILE_ISOLATION_VIOLATION',
            'Requested file does not belong to your authenticated institution.',
            403
          );
        }
        metadata = found;
      }
    }

    if (!metadata) {
      throw new DomainRuleError('FILE_NOT_FOUND', 'Requested file was not found.', 404);
    }

    let buffer: Buffer;
    if (metadata.storageProvider === 's3_compatible') {
      const s3 = this.getS3Config();
      if (!s3) {
        throw new DomainRuleError(
          'OBJECT_STORAGE_NOT_CONFIGURED',
          'External object storage credentials are not configured.',
          503
        );
      }
      const signed = signS3Request({
        method: 'GET',
        endpointUrl: s3.endpoint,
        bucket: s3.bucket,
        objectKey: metadata.storageKey,
        region: s3.region,
        accessKeyId: s3.accessKeyId,
        secretAccessKey: s3.secretAccessKey,
        payloadHash: sha256Hex(''),
      });
      const res = await this.fetchImpl(signed.url, { method: 'GET', headers: signed.headers });
      if (!res.ok) {
        throw new DomainRuleError(
          'OBJECT_STORAGE_DOWNLOAD_FAILED',
          `External object storage failed to retrieve file (HTTP ${res.status}).`,
          502
        );
      }
      buffer = Buffer.from(await res.arrayBuffer());
    } else if (metadata.storageProvider === 'mongodb_gridfs') {
      if (!this.mongoAdapter || !this.mongoAdapter.isConnected()) {
        throw new DomainRuleError('FILE_CONTENT_MISSING', 'MongoDB Atlas is not connected to retrieve file.', 503);
      }
      const db = this.mongoAdapter.getDb()!;
      const bucket = new GridFSBucket(db, { bucketName: 'dormex_files' });
      const chunks: Buffer[] = [];
      await new Promise<void>((resolve, reject) => {
        const downloadStream = bucket.openDownloadStreamByName(metadata!.storageKey);
        downloadStream.on('data', (chunk: Buffer) => chunks.push(chunk));
        downloadStream.on('error', reject);
        downloadStream.on('end', () => resolve());
      });
      buffer = Buffer.concat(chunks);
    } else {
      const targetPath = this.resolveConfinedLocalPath(metadata.storageKey);
      if (!fs.existsSync(targetPath)) {
        throw new DomainRuleError('FILE_CONTENT_MISSING', 'Stored file payload is missing.', 404);
      }
      buffer = fs.readFileSync(targetPath);
    }

    const actualDigest = sha256Hex(buffer);
    if (actualDigest !== metadata.sha256Hex) {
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

    if (meta.storageProvider === 's3_compatible') {
      const s3 = this.getS3Config();
      if (!s3) {
        throw new DomainRuleError(
          'OBJECT_STORAGE_NOT_CONFIGURED',
          'External object storage credentials are not configured.',
          503
        );
      }
      const delSigned = signS3Request({
        method: 'DELETE',
        endpointUrl: s3.endpoint,
        bucket: s3.bucket,
        objectKey: meta.storageKey,
        region: s3.region,
        accessKeyId: s3.accessKeyId,
        secretAccessKey: s3.secretAccessKey,
        payloadHash: sha256Hex(''),
      });
      await this.fetchImpl(delSigned.url, { method: 'DELETE', headers: delSigned.headers });
    } else if (meta.storageProvider === 'mongodb_gridfs' && this.mongoAdapter?.isConnected()) {
      const db = this.mongoAdapter.getDb()!;
      const bucket = new GridFSBucket(db, { bucketName: 'dormex_files' });
      const files = await db
        .collection('dormex_files.files')
        .find({ filename: meta.storageKey })
        .toArray();
      for (const gf of files) {
        await bucket.delete(gf._id);
      }
    } else {
      const targetPath = this.resolveConfinedLocalPath(meta.storageKey);
      if (fs.existsSync(targetPath)) {
        fs.unlinkSync(targetPath);
      }
    }

    if (this.mongoAdapter && this.mongoAdapter.isConnected()) {
      await this.mongoAdapter
        .getDb()!
        .collection(MONGO_COLLECTIONS.STORED_FILES)
        .deleteOne({ id: meta.id, tenantId: params.tenantId });
    } else {
      const items = this.loadLocalIndex().filter(
        (item) => !(item.id === meta.id && item.tenantId === params.tenantId)
      );
      this.saveLocalIndex(items);
    }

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
