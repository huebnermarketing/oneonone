-- AlterTable
ALTER TABLE "MeetingRecording" ADD COLUMN     "evaluatedAt" TIMESTAMP(3),
ADD COLUMN     "evaluation" JSONB;
