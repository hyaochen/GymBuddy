-- T-GB-027b: the PIN step is gone; a matching secret phrase unlocks directly.
-- codeHash is kept as is so a phrase that was already set keeps working.
-- Rollback (restores the old shape, PIN would have to be set again):
--   ALTER TABLE "dm_disguise" ADD COLUMN "pinHash" TEXT NOT NULL DEFAULT '', ADD COLUMN "failCount" INTEGER NOT NULL DEFAULT 0, ADD COLUMN "lockedUntil" TIMESTAMP(3);

-- Pending one-time challenges belonged to the PIN step.
DELETE FROM "dm_disguise_tokens" WHERE "kind" = 'challenge';

ALTER TABLE "dm_disguise" DROP COLUMN "pinHash",
DROP COLUMN "failCount",
DROP COLUMN "lockedUntil";
