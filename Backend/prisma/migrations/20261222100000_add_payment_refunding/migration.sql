-- A new enum value can't be used in the same transaction that adds it, so
-- the constraints that mention REFUNDING are in the next migration.
ALTER TYPE "PaymentStatus" ADD VALUE 'REFUNDING' BEFORE 'REFUNDED';
