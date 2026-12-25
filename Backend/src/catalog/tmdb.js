/**
 * Movie posters and details from TMDB, The Movie Database (phase 7).
 *
 * Admins search for a movie and pick it: the show gets its title, overview,
 * poster and backdrop. Images stay on TMDB's image server (image.tmdb.org),
 * which TMDB allows; only their URLs are saved.
 *
 * TMDB's API is free for non-commercial use with attribution: the TMDB logo
 * and the notice "This product uses the TMDB API but is not endorsed or
 * certified by TMDB." in the app's About page (Frontend/src/pages/AboutPage.tsx).
 *
 * The key (config.tmdb.apiKey) stays on the server. Either kind works: a v3
 * API key goes in the api_key parameter, a v4 read access token (a JWT,
 * "eyJ...") as a Bearer token.
 */
const config = require('../config');
const { AppError } = require('../utils/errors');

const TIMEOUT_MS = 10_000;
const IMAGE_BASE = 'https://image.tmdb.org/t/p/';
const POSTER_SIZE = 'w500';
const BACKDROP_SIZE = 'w1280';

const isConfigured = () => Boolean(config.tmdb.apiKey);

const posterUrl = (path) => (path ? `${IMAGE_BASE}${POSTER_SIZE}${path}` : null);
const backdropUrl = (path) => (path ? `${IMAGE_BASE}${BACKDROP_SIZE}${path}` : null);

/** True for an image URL from TMDB's image server, the only kind saved from TMDB. */
const isTmdbImageUrl = (url) => typeof url === 'string' && /^https:\/\/image\.tmdb\.org\/t\/p\/w\d+\/[A-Za-z0-9]+\.(jpg|png|svg)$/.test(url);

async function call(path, params = {}) {
  if (!isConfigured()) throw new AppError(503, 'CATALOG_NOT_CONFIGURED', 'Movie search needs TMDB_API_KEY on the server');
  const key = config.tmdb.apiKey;
  const bearer = key.startsWith('eyJ');
  const url = new URL(config.tmdb.apiUrl.replace(/\/+$/, '') + path);
  for (const [k, v] of Object.entries({ language: config.tmdb.language, ...params, ...(!bearer && { api_key: key }) })) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  }
  let res;
  try {
    res = await fetch(url, {
      headers: { accept: 'application/json', ...(bearer && { authorization: `Bearer ${key}` }) },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    // Never log the URL: it may carry the key.
    throw new AppError(502, 'CATALOG_UNAVAILABLE', `TMDB could not be reached (${err.name}). Try again.`);
  }
  const data = await res.json().catch(() => null);
  if (res.ok && data) return data;
  if (res.status === 404) throw new AppError(404, 'NOT_FOUND', 'No such movie on TMDB');
  // status_message describes the request (e.g. "Invalid API key"), never the key itself.
  console.error(`[tmdb] ${path} answered ${res.status}: ${data?.status_message ?? 'no message'}`);
  if (res.status === 401) throw new AppError(502, 'CATALOG_KEY_REJECTED', 'TMDB refused the API key: check TMDB_API_KEY on the server');
  throw new AppError(502, 'CATALOG_UNAVAILABLE', 'TMDB did not answer properly. Try again.');
}

const yearOf = (date) => (/^\d{4}/.test(date ?? '') ? Number(date.slice(0, 4)) : null);

function toMovie(m) {
  return {
    tmdbId: m.id,
    title: m.title,
    year: yearOf(m.release_date),
    overview: m.overview || null,
    posterUrl: posterUrl(m.poster_path),
    backdropUrl: backdropUrl(m.backdrop_path),
  };
}

/** Movies matching `query` (optionally released in `year`), most relevant first, at most 10. */
async function searchMovies(query, { year } = {}) {
  const data = await call('/search/movie', { query, primary_release_year: year, include_adult: false, page: 1 });
  return (data.results ?? []).filter((m) => !m.adult).slice(0, 10).map(toMovie);
}

/** One movie with its runtime and genres. */
async function getMovie(tmdbId) {
  const m = await call(`/movie/${encodeURIComponent(tmdbId)}`);
  if (m.adult) throw new AppError(404, 'NOT_FOUND', 'No such movie on TMDB');
  return { ...toMovie(m), runtimeMinutes: m.runtime || null, genres: (m.genres ?? []).map((g) => g.name) };
}

module.exports = { isConfigured, searchMovies, getMovie, isTmdbImageUrl };
