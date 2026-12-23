const { badRequest } = require('./errors');

function positiveInt(value, name) {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw badRequest(`${name} must be a positive integer`);
  return n;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const USERNAME_RE = /^[a-z0-9_]{3,12}$/;

function email(value) {
  if (typeof value !== 'string') throw badRequest('email is required');
  const v = value.trim().toLowerCase();
  if (v.length > 254 || !EMAIL_RE.test(v)) throw badRequest('email is not valid');
  return v;
}

function username(value) {
  if (typeof value !== 'string') throw badRequest('username is required');
  const v = value.trim().toLowerCase();
  if (!USERNAME_RE.test(v)) {
    throw badRequest('username must be 3-12 characters: letters, digits or underscore');
  }
  return v;
}

function password(value) {
  if (typeof value !== 'string') throw badRequest('password is required');
  if (value.length < 8 || value.length > 128) throw badRequest('password must be 8-128 characters');
  return value; // never trim or alter passwords
}

/** For login: accepts either an email or a username. */
function loginIdentifier(value) {
  if (typeof value !== 'string' || !value.trim()) throw badRequest('login (email or username) is required');
  const v = value.trim().toLowerCase();
  return v.includes('@') ? { email: v } : { username: v };
}

/** A non-empty list of distinct seat ids, at most `max` long, returned sorted. */
function seatIdList(value, max) {
  if (!Array.isArray(value) || value.length === 0) throw badRequest('seatIds must be a non-empty array');
  if (value.length > max) throw badRequest(`You can hold at most ${max} seats at once`);
  const ids = value.map((v) => positiveInt(v, 'seatIds[]'));
  if (new Set(ids).size !== ids.length) throw badRequest('seatIds must not contain duplicates');
  return ids.sort((a, b) => a - b);
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function uuid(value, name) {
  if (typeof value !== 'string' || !UUID_RE.test(value)) throw badRequest(`${name} must be a valid id`);
  return value.toLowerCase();
}

/** Optional value that must be one of `allowed`. */
function optionalEnum(value, allowed, name) {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !allowed.includes(value.toUpperCase())) {
    throw badRequest(`${name} must be one of: ${allowed.join(', ')}`);
  }
  return value.toUpperCase();
}

/** The Idempotency-Key header: 8-255 characters, letters, digits and - _ . : */
function idempotencyKey(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_.:-]{8,255}$/.test(value)) {
    throw badRequest('Send an Idempotency-Key header: 8-255 characters, letters, digits and - _ . :');
  }
  return value;
}

/** A provider id such as "order_..." or "pay_...". */
function providerId(value, prefix, name) {
  if (typeof value !== 'string' || !new RegExp(`^${prefix}_[A-Za-z0-9]{6,40}$`).test(value)) {
    throw badRequest(`${name} is not valid`);
  }
  return value;
}

/** A simulated gateway token such as "tok_success" (the gateway decides what it does). */
function testToken(value) {
  if (typeof value !== 'string' || !/^tok_[a-z_]{1,40}$/.test(value)) throw badRequest('token is not valid');
  return value;
}

module.exports = {
  positiveInt,
  email,
  username,
  password,
  loginIdentifier,
  seatIdList,
  uuid,
  optionalEnum,
  idempotencyKey,
  providerId,
  testToken,
};
