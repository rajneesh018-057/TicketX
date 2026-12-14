const { badRequest } = require('./errors');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function positiveInt(value, name) {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw badRequest(`${name} must be a positive integer`);
  return n;
}

function uuid(value, name) {
  if (typeof value !== 'string' || !UUID_RE.test(value)) throw badRequest(`${name} must be a UUID`);
  return value.toLowerCase();
}

function seatIdList(value, max) {
  if (!Array.isArray(value) || value.length === 0) throw badRequest('seatIds must be a non-empty array');
  if (value.length > max) throw badRequest(`You can book at most ${max} seats at once`);
  const ids = value.map((v) => positiveInt(v, 'seatIds[]'));
  if (new Set(ids).size !== ids.length) throw badRequest('seatIds must not contain duplicates');
  return ids.sort((a, b) => a - b);
}

module.exports = { positiveInt, uuid, seatIdList };
