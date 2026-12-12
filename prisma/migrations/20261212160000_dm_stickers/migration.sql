-- AlterTable: sticker reference on direct messages (kind = 'sticker')
ALTER TABLE "direct_messages" ADD COLUMN "stickerId" TEXT;

-- CreateTable
CREATE TABLE "dm_sticker_packs" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "dm_sticker_packs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dm_stickers" (
    "id" TEXT NOT NULL,
    "packId" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "data" BYTEA NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "animated" BOOLEAN NOT NULL DEFAULT false,
    "sha256" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "dm_stickers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dm_sticker_usage" (
    "userId" TEXT NOT NULL,
    "stickerId" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "lastUsedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "dm_sticker_usage_pkey" PRIMARY KEY ("userId","stickerId")
);

-- CreateIndex
CREATE UNIQUE INDEX "dm_stickers_sha256_key" ON "dm_stickers"("sha256");

-- CreateIndex
CREATE INDEX "dm_stickers_packId_sortOrder_idx" ON "dm_stickers"("packId", "sortOrder");

-- CreateIndex
CREATE INDEX "dm_sticker_usage_userId_lastUsedAt_idx" ON "dm_sticker_usage"("userId", "lastUsedAt");

-- CreateIndex
CREATE INDEX "direct_messages_stickerId_idx" ON "direct_messages"("stickerId");

-- AddForeignKey
ALTER TABLE "dm_stickers" ADD CONSTRAINT "dm_stickers_packId_fkey" FOREIGN KEY ("packId") REFERENCES "dm_sticker_packs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dm_sticker_usage" ADD CONSTRAINT "dm_sticker_usage_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dm_sticker_usage" ADD CONSTRAINT "dm_sticker_usage_stickerId_fkey" FOREIGN KEY ("stickerId") REFERENCES "dm_stickers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "direct_messages" ADD CONSTRAINT "direct_messages_stickerId_fkey" FOREIGN KEY ("stickerId") REFERENCES "dm_stickers"("id") ON DELETE SET NULL ON UPDATE CASCADE;
