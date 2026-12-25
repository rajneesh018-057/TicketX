/**
 * Puts a photo on a show, or removes it.
 *
 *   npm run shows:photo -- <show id> <path to a .jpg, .png or .webp>
 *   npm run shows:photo -- <show id> --remove
 *
 * Uploads to Supabase Storage (SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY) and
 * saves the URL on the show in DATABASE_URL, both from .env: with the
 * Supabase URLs it changes the live site. The previous photo is deleted.
 */
const fs = require('fs');
const { prisma } = require('../src/db/prisma');
const { uploadShowImage, deleteShowImage } = require('../src/storage/showImages');

async function main() {
  const [idArg, fileArg] = process.argv.slice(2);
  const showId = Number(idArg);
  if (!Number.isInteger(showId) || showId < 1 || !fileArg) {
    console.error('Usage: npm run shows:photo -- <show id> <image file>   (or --remove instead of a file)');
    process.exitCode = 1;
    return;
  }
  const show = await prisma.show.findUnique({ where: { id: showId }, select: { id: true, title: true, imageUrl: true } });
  if (!show) {
    console.error(`No show with id ${showId}.`);
    process.exitCode = 1;
    return;
  }

  let imageUrl = null;
  if (fileArg !== '--remove') {
    const bytes = fs.readFileSync(fileArg);
    imageUrl = (await uploadShowImage(bytes)).url;
  }
  await prisma.show.update({ where: { id: showId }, data: { imageUrl } });
  if (show.imageUrl) await deleteShowImage(show.imageUrl);
  console.log(imageUrl ? `"${show.title}" now has the photo ${imageUrl}` : `Removed the photo from "${show.title}".`);
}

main()
  .catch((err) => {
    console.error(`Error: ${err.message}`);
    process.exitCode = 2;
  })
  .finally(() => prisma.$disconnect());
