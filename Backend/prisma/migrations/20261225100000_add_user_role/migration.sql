-- Phase 7: admins manage shows. Everyone starts as USER; `npm run admin:grant` makes an admin.
CREATE TYPE "UserRole" AS ENUM ('USER', 'ADMIN');

ALTER TABLE "users" ADD COLUMN "role" "UserRole" NOT NULL DEFAULT 'USER';
