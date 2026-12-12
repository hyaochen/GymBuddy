-- CreateTable: per-user clear point for direct messages (burn only clears your own view)
CREATE TABLE "dm_clears" (
    "userId" TEXT NOT NULL,
    "clearedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "dm_clears_pkey" PRIMARY KEY ("userId")
);

-- AddForeignKey
ALTER TABLE "dm_clears" ADD CONSTRAINT "dm_clears_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
