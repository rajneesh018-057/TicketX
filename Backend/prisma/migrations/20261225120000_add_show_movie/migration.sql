-- Phase 7: shows that are movies can be linked to TMDB (The Movie Database):
-- its id, the portrait poster (image_url keeps the wide picture) and an overview.
ALTER TABLE "shows" ADD COLUMN "tmdb_id" INTEGER;
ALTER TABLE "shows" ADD COLUMN "poster_url" TEXT;
ALTER TABLE "shows" ADD COLUMN "description" TEXT;
