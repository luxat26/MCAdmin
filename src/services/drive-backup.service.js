// =============================================================================
//  Layer 2 Service: Google Drive Backup Integration (ADR-001, ADR-004)
// =============================================================================

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { OAuth2Client } from 'google-auth-library';
import { config } from '../config.js';
import { nowLocal } from '../validate.js';
import { tx, kvGet, kvSet } from '../db.js';
import { insertServiceLog } from '../db/repos/service-log.repo.js';

const CONFIG_KEY = 'drive_backup_config';
const STATUS_KEY = 'drive_backup_status';
const DEFAULT_FOLDER_NAME = 'MCAdmin Zálohy';
const DRIVE_FILES_API = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,size';
const BACKUP_FILES = [
  { name: 'database.sqlite', mimeType: 'application/x-sqlite3' },
  { name: 'registrace.csv', mimeType: 'text/csv; charset=utf-8' },
  { name: 'registrace.json', mimeType: 'application/json; charset=utf-8' }
];

/**
 * Parses a Google Drive folder ID from a raw ID string or Google Drive URL.
 * Returns `''` for empty input, the extracted ID if valid, or `null` if non-empty invalid.
 * @param {unknown} input
 * @returns {string|null}
 */
export function parseDriveFolderId(input) {
  const raw = String(input ?? '').trim();
  if (!raw) return '';
  if (/^[A-Za-z0-9_-]{10,}$/.test(raw)) return raw;
  const folderMatch = raw.match(/drive\.google\.com\/drive\/(?:u\/\d+\/)?folders\/([A-Za-z0-9_-]+)/i);
  if (folderMatch) return folderMatch[1];
  const idMatch = raw.match(/[?&]id=([A-Za-z0-9_-]+)/i);
  if (idMatch) return idMatch[1];
  return null;
}

/**
 * Returns public Google Drive backup configuration and upload status (never exposing refreshToken).
 * @returns {object}
 */
export function getDriveBackupPublicStatus() {
  const cfg = kvGet(CONFIG_KEY, {}) || {};
  const st = kvGet(STATUS_KEY, {}) || {};
  const folderId = cfg.folderId || '';
  return {
    configured: Boolean(config.googleClientId && config.googleClientSecret),
    connected: Boolean(cfg.refreshToken),
    email: cfg.email || '',
    folderId,
    folderName: cfg.folderName || DEFAULT_FOLDER_NAME,
    folderUrl: folderId ? `https://drive.google.com/drive/folders/${folderId}` : '',
    autoUpload: cfg.autoUpload !== false,
    connectedAt: cfg.connectedAt || null,
    lastUploadAt: st.lastUploadAt || null,
    lastUploadOk: st.lastUploadOk ?? null,
    lastUploadError: st.lastUploadError || null,
    lastBackupName: st.lastBackupName || null,
    lastSubfolderUrl: st.lastSubfolderUrl || null
  };
}

/**
 * Persists Google Drive OAuth credentials after authorization while preserving existing refreshToken if omitted.
 * @param {{ email?: string, refreshToken?: string }} [options={}]
 * @returns {object} Public Drive backup status
 */
export function saveDriveBackupTokens({ email = '', refreshToken = '' } = {}) {
  const prev = kvGet(CONFIG_KEY, {}) || {};
  const cleanEmail = String(email ?? '').trim() || prev.email || '';
  const cleanToken = String(refreshToken ?? '').trim() || prev.refreshToken || '';
  tx(() => {
    kvSet(CONFIG_KEY, {
      ...prev,
      email: cleanEmail,
      refreshToken: cleanToken,
      connectedAt: nowLocal(),
      autoUpload: prev.autoUpload !== false
    });
  });
  return getDriveBackupPublicStatus();
}

/**
 * Updates Google Drive folder target and automatic upload preference.
 * @param {{ folderInput?: string, autoUpload?: boolean }} [options={}]
 * @returns {object} Public Drive backup status
 */
export function updateDriveBackupSettings({ folderInput, autoUpload } = {}) {
  const prev = kvGet(CONFIG_KEY, {}) || {};
  const next = { ...prev };

  if (folderInput !== undefined) {
    const trimmed = String(folderInput ?? '').trim();
    if (!trimmed) {
      next.folderId = '';
      next.folderName = DEFAULT_FOLDER_NAME;
    } else {
      const parsed = parseDriveFolderId(trimmed);
      if (!parsed) {
        throw new Error('Neplatný odkaz nebo ID složky Google Disku.');
      }
      next.folderId = parsed;
      if (parsed !== prev.folderId) {
        next.folderName = DEFAULT_FOLDER_NAME;
      }
    }
  }

  if (autoUpload !== undefined) {
    next.autoUpload = Boolean(autoUpload);
  }

  tx(() => {
    kvSet(CONFIG_KEY, next);
  });
  return getDriveBackupPublicStatus();
}

/**
 * Clears Google Drive OAuth tokens and account metadata from drive_backup_config.
 * @returns {object} Public Drive backup status
 */
export function disconnectDriveBackup() {
  const prev = kvGet(CONFIG_KEY, {}) || {};
  tx(() => {
    kvSet(CONFIG_KEY, {
      ...prev,
      refreshToken: '',
      email: '',
      connectedAt: null
    });
  });
  return getDriveBackupPublicStatus();
}

/**
 * Reads an error message from a Google Drive API response.
 * @param {Response} res
 * @returns {Promise<string>}
 */
async function readDriveError(res) {
  const text = await res.text();
  try {
    const parsed = JSON.parse(text);
    return parsed?.error?.message || parsed?.error_description || text || res.statusText;
  } catch {
    return text || res.statusText;
  }
}

/**
 * Ensures the root backup folder exists on Google Drive and saves its ID if newly discovered/created.
 * @param {string} accessToken
 * @param {object} cfg
 * @returns {Promise<string>} Root folder ID
 */
async function ensureRootDriveFolder(accessToken, cfg) {
  if (cfg.folderId) return cfg.folderId;

  const query = encodeURIComponent(
    `mimeType='application/vnd.google-apps.folder' and name='${DEFAULT_FOLDER_NAME}' and trashed=false`
  );
  const searchRes = await fetch(`${DRIVE_FILES_API}?q=${query}&fields=files(id,name)&pageSize=5`, {
    headers: { Authorization: `Bearer ${accessToken}` }
  });
  if (!searchRes.ok) {
    throw new Error(`Vyhledání složky na Google Disku selhalo (${searchRes.status}): ${await readDriveError(searchRes)}`);
  }
  const searchData = await searchRes.json();
  let folderId = searchData?.files?.[0]?.id || '';
  let folderName = searchData?.files?.[0]?.name || DEFAULT_FOLDER_NAME;

  if (!folderId) {
    const createRes = await fetch(`${DRIVE_FILES_API}?fields=id,name`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        name: DEFAULT_FOLDER_NAME,
        mimeType: 'application/vnd.google-apps.folder'
      })
    });
    if (!createRes.ok) {
      throw new Error(`Vytvoření složky na Google Disku selhalo (${createRes.status}): ${await readDriveError(createRes)}`);
    }
    const created = await createRes.json();
    folderId = created.id;
    folderName = created.name || DEFAULT_FOLDER_NAME;
  }

  tx(() => {
    const latest = kvGet(CONFIG_KEY, {}) || {};
    kvSet(CONFIG_KEY, { ...latest, folderId, folderName });
  });
  return folderId;
}

/**
 * Uploads a single binary/text file into a Drive folder using multipart/related.
 * @param {{ accessToken: string, parentId: string, fileName: string, mimeType: string, filePath: string }} opts
 * @returns {Promise<object>}
 */
async function uploadMultipartFile({ accessToken, parentId, fileName, mimeType, filePath }) {
  const boundary = `mcadmin_drive_${crypto.randomBytes(12).toString('hex')}`;
  const metadata = JSON.stringify({ name: fileName, parents: [parentId] });
  const head = Buffer.from(
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n` +
      `--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`,
    'utf8'
  );
  const bodyBuf = fs.readFileSync(filePath);
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
  const payload = Buffer.concat([head, bodyBuf, tail]);

  const res = await fetch(DRIVE_UPLOAD_API, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': `multipart/related; boundary=${boundary}`,
      'Content-Length': String(payload.length)
    },
    body: payload
  });
  if (!res.ok) {
    throw new Error(`Nahrání souboru ${fileName} selhalo (${res.status}): ${await readDriveError(res)}`);
  }
  return res.json();
}

/**
 * Uploads the specified local backup directory (database.sqlite, registrace.csv, registrace.json)
 * into a dated subfolder on Google Drive and records the upload status.
 * @param {string} backupName
 * @returns {Promise<object>}
 */
export async function uploadBackupToDrive(backupName) {
  const cfg = kvGet(CONFIG_KEY, {}) || {};
  if (!cfg.refreshToken) {
    return { ok: false, skipped: true, reason: 'Google Disk není připojen.' };
  }

  const cleanName = String(backupName ?? '').trim();
  try {
    if (!cleanName || path.basename(cleanName) !== cleanName || cleanName.includes('..')) {
      throw new Error('Neplatný název zálohy.');
    }
    if (!config.googleClientId || !config.googleClientSecret) {
      throw new Error('Google OAuth klient není nakonfigurován.');
    }

    const dir = path.join(config.backupDir, cleanName);
    const filesToUpload = BACKUP_FILES.map((item) => {
      const filePath = path.join(dir, item.name);
      if (!fs.existsSync(filePath)) {
        throw new Error(`Soubor zálohy chybí: ${cleanName}/${item.name}`);
      }
      return { ...item, filePath };
    });

    const oauth = new OAuth2Client(config.googleClientId, config.googleClientSecret);
    oauth.setCredentials({ refresh_token: cfg.refreshToken });
    const tokenResp = await oauth.getAccessToken();
    const accessToken = typeof tokenResp === 'string' ? tokenResp : tokenResp?.token;
    if (!accessToken) {
      throw new Error('Nepodařilo se získat přístupový token Google Disku.');
    }

    const rootFolderId = await ensureRootDriveFolder(accessToken, cfg);
    const subRes = await fetch(`${DRIVE_FILES_API}?fields=id,name,webViewLink`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        name: cleanName,
        mimeType: 'application/vnd.google-apps.folder',
        parents: [rootFolderId]
      })
    });
    if (!subRes.ok) {
      throw new Error(`Vytvoření podsložky zálohy selhalo (${subRes.status}): ${await readDriveError(subRes)}`);
    }
    const subfolder = await subRes.json();
    const subfolderUrl = subfolder.webViewLink || `https://drive.google.com/drive/folders/${subfolder.id}`;

    const uploaded = [];
    for (const file of filesToUpload) {
      const resFile = await uploadMultipartFile({
        accessToken,
        parentId: subfolder.id,
        fileName: file.name,
        mimeType: file.mimeType,
        filePath: file.filePath
      });
      uploaded.push({ id: resFile.id, name: resFile.name || file.name });
    }

    const uploadedAt = nowLocal();
    tx(() => {
      kvSet(STATUS_KEY, {
        lastUploadAt: uploadedAt,
        lastUploadOk: true,
        lastUploadError: null,
        lastBackupName: cleanName,
        lastSubfolderUrl: subfolderUrl
      });
    });

    return {
      ok: true,
      backupName: cleanName,
      folderId: rootFolderId,
      subfolderId: subfolder.id,
      subfolderUrl,
      files: uploaded
    };
  } catch (err) {
    const msg = err?.message || String(err);
    insertServiceLog({
      level: 'error',
      source: 'system',
      message: 'Nahrání zálohy na Google Disk selhalo: ' + msg,
      details: err?.stack || String(err)
    });
    tx(() => {
      const prevSt = kvGet(STATUS_KEY, {}) || {};
      kvSet(STATUS_KEY, {
        ...prevSt,
        lastUploadAt: nowLocal(),
        lastUploadOk: false,
        lastUploadError: msg,
        lastBackupName: cleanName || prevSt.lastBackupName || null
      });
    });
    throw err;
  }
}
