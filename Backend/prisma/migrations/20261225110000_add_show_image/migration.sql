-- Phase 7: a photo for each show, stored in Supabase Storage (public URL). Optional.
ALTER TABLE "shows" ADD COLUMN "image_url" TEXT;
