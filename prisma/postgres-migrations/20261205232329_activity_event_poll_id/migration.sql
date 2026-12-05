-- Poll activity attribution (#980). Additive only: a nullable column, an index
-- and a foreign key that clears itself when the poll is deleted. Older rows keep
-- a null pollId (no backfill) and guest feeds treat them as unattributable.
-- v2.2.0 images ignore the column, so an image-only rollback stays safe.

-- AlterTable
ALTER TABLE "ActivityEvent" ADD COLUMN     "pollId" TEXT;

-- CreateIndex
CREATE INDEX "ActivityEvent_pollId_idx" ON "ActivityEvent"("pollId");

-- AddForeignKey
ALTER TABLE "ActivityEvent" ADD CONSTRAINT "ActivityEvent_pollId_fkey" FOREIGN KEY ("pollId") REFERENCES "Poll"("id") ON DELETE SET NULL ON UPDATE CASCADE;
