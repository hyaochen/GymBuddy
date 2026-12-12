-- CreateTable: disguise settings for the private chat (hashes only)
CREATE TABLE "dm_disguise" (
    "userId" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "pinHash" TEXT NOT NULL,
    "failCount" INTEGER NOT NULL DEFAULT 0,
    "lockedUntil" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "dm_disguise_pkey" PRIMARY KEY ("userId")
);

-- CreateTable: challenge and unlock tokens (sha256 of the token only)
CREATE TABLE "dm_disguise_tokens" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "dm_disguise_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "dm_disguise_tokens_tokenHash_key" ON "dm_disguise_tokens"("tokenHash");

-- CreateIndex
CREATE INDEX "dm_disguise_tokens_userId_kind_expiresAt_idx" ON "dm_disguise_tokens"("userId", "kind", "expiresAt");

-- AddForeignKey
ALTER TABLE "dm_disguise" ADD CONSTRAINT "dm_disguise_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dm_disguise_tokens" ADD CONSTRAINT "dm_disguise_tokens_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
