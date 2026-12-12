-- AlterTable: call records live in direct_messages so burning the chat removes them too.
ALTER TABLE "direct_messages" ADD COLUMN     "kind" TEXT NOT NULL DEFAULT 'text',
ADD COLUMN     "callType" TEXT,
ADD COLUMN     "callDurationSec" INTEGER,
ADD COLUMN     "callResult" TEXT;
