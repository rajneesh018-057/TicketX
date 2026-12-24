-- Phase 6: a hold that ran out without being paid is released automatically
-- and marked EXPIRED (src/services/expiryService.js).
ALTER TYPE "BookingStatus" ADD VALUE 'EXPIRED';
