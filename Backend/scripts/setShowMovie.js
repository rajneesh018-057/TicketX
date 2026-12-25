/**
 * Links a show to a movie on TMDB: poster, wide backdrop and overview.
 *
 *   npm run shows:movie -- <show id> "<movie title>" [--year 2014] [--pick 2]
 *   npm run shows:movie -- <show id> --remove
 *
 * Lists what TMDB found and uses the first match (or the --pick'th). The show's
 * title is left as it is (it may say "Re-release" or "IMAX"). Uses .env:
 * TMDB_API_KEY, and DATABASE_URL, which with the Supabase URLs is the live site.
 */
const { prisma } = require('../src/db/prisma');
const tmdb = require('../src/catalog/tmdb');
const { deleteShowImage } = require('../src/storage/showImages');

const opt = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

async function main() {
  const args = process.argv.slice(2);
  const showId = Number(args[0]);
  const remove = args.includes('--remove');
  const query = args.slice(1).find((a, i, all) => !a.startsWith('--') && !['--year', '--pick'].includes(all[i - 1]));
  if (!Number.isInteger(showId) || showId < 1 || (!query && !remove)) {
    console.error('Usage: npm run shows:movie -- <show id> "<movie title>" [--year 2014] [--pick 2]   (or --remove)');
    process.exitCode = 1;
    return;
  }
  const show = await prisma.show.findUnique({ where: { id: showId }, select: { id: true, title: true, imageUrl: true } });
  if (!show) {
    console.error(`No show with id ${showId}.`);
    process.exitCode = 1;
    return;
  }

  if (remove) {
    await prisma.show.update({ where: { id: showId }, data: { tmdbId: null, posterUrl: null, description: null, imageUrl: tmdb.isTmdbImageUrl(show.imageUrl) ? null : show.imageUrl } });
    console.log(`Unlinked "${show.title}" from TMDB.`);
    return;
  }

  const year = opt('year') ? Number(opt('year')) : undefined;
  const movies = await tmdb.searchMovies(query, { year });
  if (!movies.length) {
    console.error(`TMDB found no movie for "${query}"${year ? ` in ${year}` : ''}.`);
    process.exitCode = 1;
    return;
  }
  movies.slice(0, 5).forEach((m, i) => console.log(`  ${i + 1}. ${m.title}${m.year ? ` (${m.year})` : ''}  [tmdb ${m.tmdbId}]${m.posterUrl ? '' : '  no poster'}`));
  const pick = Number(opt('pick') ?? 1);
  const movie = movies[pick - 1];
  if (!movie) {
    console.error(`--pick ${pick}: only ${movies.length} found.`);
    process.exitCode = 1;
    return;
  }
  await prisma.show.update({
    where: { id: showId },
    data: {
      tmdbId: movie.tmdbId,
      posterUrl: movie.posterUrl,
      description: movie.overview,
      // The backdrop becomes the wide picture; an uploaded photo stays if TMDB has none.
      imageUrl: movie.backdropUrl ?? show.imageUrl,
    },
  });
  if (movie.backdropUrl && show.imageUrl && show.imageUrl !== movie.backdropUrl) await deleteShowImage(show.imageUrl);
  console.log(`"${show.title}" now shows ${movie.title}${movie.year ? ` (${movie.year})` : ''}: poster, backdrop and overview from TMDB.`);
}

main()
  .catch((err) => {
    console.error(`Error: ${err.message}`);
    process.exitCode = 2;
  })
  .finally(() => prisma.$disconnect());
