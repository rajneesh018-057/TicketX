/**
 * Show photos in Supabase Storage (phase 7).
 *
 * Photos go into a public bucket (config.storage.bucket, "show-images" by
 * default) in the same Supabase project as the database, and shows keep the
 * public URL. Render's disk is wiped on every deploy, so they can't live on
 * the server.
 *
 * Talks to Storage's REST API with the service role key, which never leaves
 * the server. The bucket is created the first time a photo is uploaded.
 *
 * Only JPEG, PNG and WebP are accepted, recognised by the file's first bytes,
 * not by its name or the Content-Type the browser sent. Each upload gets a new
 * random name, so a stored photo never changes and can be cached for a year.
 */
const crypto = require('crypto');
const config = require('../config');
const { AppError } = require('../utils/errors');

const TIMEOUT_MS = 20_000;

const TYPES = {
  'image/jpeg': { ext: 'jpg', magic: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  'image/png': { ext: 'png', magic: (b) => b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  'image/webp': { ext: 'webp', magic: (b) => b.length > 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP' },
};

const isConfigured = () => Boolean(config.storage.supabaseUrl && config.storage.serviceRoleKey);

function requireConfigured() {
  if (!isConfigured()) {
    throw new AppError(503, 'STORAGE_NOT_CONFIGURED', 'Photo uploads need SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY on the server');
  }
}

const base = () => config.storage.supabaseUrl.replace(/\/+$/, '') + '/storage/v1';
const publicPrefix = () => `${base()}/object/public/${config.storage.bucket}/`;
const publicUrl = (path) => publicPrefix() + path;

/** The stored path of a photo URL from our bucket, or null for any other URL. */
function pathOf(url) {
  if (!isConfigured() || typeof url !== 'string' || !url.startsWith(publicPrefix())) return null;
  const path = url.slice(publicPrefix().length);
  return /^shows\/[0-9a-f-]{36}\.(jpg|png|webp)$/.test(path) ? path : null;
}

/** The image type of these bytes, or null if they aren't a JPEG, PNG or WebP. */
function detectType(bytes) {
  return Object.keys(TYPES).find((type) => TYPES[type].magic(bytes)) ?? null;
}

async function storage(method, path, { body, headers = {} } = {}) {
  const key = config.storage.serviceRoleKey;
  let res;
  try {
    res = await fetch(base() + path, {
      method,
      headers: { authorization: `Bearer ${key}`, apikey: key, ...headers },
      body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    throw new AppError(502, 'STORAGE_UNAVAILABLE', `Photo storage could not be reached (${err.name}). Try again.`);
  }
  const data = await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, data };
}

const bucketMissing = (r) => r.status === 404 || /bucket not found/i.test(r.data?.message ?? r.data?.error ?? '');

async function createBucket() {
  const r = await storage('POST', '/bucket', {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      id: config.storage.bucket,
      name: config.storage.bucket,
      public: true,
      file_size_limit: config.storage.maxImageBytes,
      allowed_mime_types: Object.keys(TYPES),
    }),
  });
  // Another upload may have created it at the same moment.
  if (!r.ok && !/already exists/i.test(r.data?.message ?? r.data?.error ?? '')) throw storageError('creating the photo bucket', r);
  console.log(`[storage] created the public bucket "${config.storage.bucket}"`);
}

function storageError(what, r) {
  // Storage's messages describe the request; they never contain the key.
  console.error(`[storage] ${what} failed: ${r.status} ${JSON.stringify(r.data)?.slice(0, 200)}`);
  return new AppError(502, 'STORAGE_ERROR', 'The photo could not be stored. Try again.');
}

/**
 * Stores a photo. Returns { url, path }. Throws AppError 415 if the bytes
 * aren't a JPEG, PNG or WebP, 503 if storage isn't set up, 502 if it fails.
 */
async function uploadShowImage(bytes) {
  requireConfigured();
  const type = detectType(bytes);
  if (!type) throw new AppError(415, 'UNSUPPORTED_IMAGE', 'Upload a JPEG, PNG or WebP photo');
  if (bytes.length > config.storage.maxImageBytes) {
    throw new AppError(413, 'IMAGE_TOO_LARGE', `The photo is larger than ${config.storage.maxImageBytes / 1024 / 1024} MB`);
  }
  const path = `shows/${crypto.randomUUID()}.${TYPES[type].ext}`;
  const put = () =>
    storage('POST', `/object/${config.storage.bucket}/${path}`, {
      headers: { 'content-type': type, 'cache-control': 'max-age=31536000', 'x-upsert': 'false' },
      body: bytes,
    });
  let r = await put();
  if (!r.ok && bucketMissing(r)) {
    await createBucket();
    r = await put();
  }
  if (!r.ok) throw storageError('uploading a photo', r);
  return { url: publicUrl(path), path };
}

/** Deletes a photo of ours by its URL. Never throws: a leftover file costs only storage. */
async function deleteShowImage(url) {
  const path = pathOf(url);
  if (!path) return;
  try {
    const r = await storage('DELETE', `/object/${config.storage.bucket}`, {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prefixes: [path] }),
    });
    if (!r.ok) console.error(`[storage] deleting ${path} failed: ${r.status}`);
  } catch (err) {
    console.error(`[storage] deleting ${path} failed: ${err.message}`);
  }
}

module.exports = { isConfigured, uploadShowImage, deleteShowImage, pathOf, detectType };
