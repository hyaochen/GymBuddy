-- T-GB-027f: per-viewer alias shown instead of the other DM person's real name.
-- Rollback: ALTER TABLE "user_profiles" DROP COLUMN "dmPeerAlias";
ALTER TABLE "user_profiles" ADD COLUMN "dmPeerAlias" TEXT;
