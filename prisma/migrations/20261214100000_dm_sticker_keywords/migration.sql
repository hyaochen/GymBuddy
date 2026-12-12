-- AlterTable: search keywords for sticker typing suggestions (T-GB-028b). Additive, existing rows get an empty list.
ALTER TABLE "dm_stickers" ADD COLUMN "keywords" TEXT[] DEFAULT ARRAY[]::TEXT[];
