ALTER TABLE "PrintJob" ADD COLUMN "resourceMode" TEXT NOT NULL DEFAULT 'GLOBAL';

CREATE TABLE "PrintPlate" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "printJobId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "position" INTEGER NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "totalDurationSeconds" INTEGER,
  "totalCost" DECIMAL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PrintPlate_printJobId_fkey" FOREIGN KEY ("printJobId") REFERENCES "PrintJob" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

ALTER TABLE "PrintComponentUsage" ADD COLUMN "plateId" TEXT REFERENCES "PrintPlate"("id") ON DELETE CASCADE;
ALTER TABLE "PrintFilamentUsage" ADD COLUMN "plateId" TEXT REFERENCES "PrintPlate"("id") ON DELETE CASCADE;

INSERT INTO "PrintPlate" ("id", "printJobId", "name", "position", "status", "createdAt", "updatedAt")
SELECT 'plate_' || "id", "id", 'Plate 1', 0,
  CASE
    WHEN "status" = 'DRAFT' THEN 'PENDING'
    WHEN "status" = 'PRINTING' THEN 'PRINTING'
    ELSE 'PRINTED'
  END,
  "createdAt", "updatedAt"
FROM "PrintJob";

CREATE UNIQUE INDEX "PrintPlate_printJobId_position_key" ON "PrintPlate"("printJobId", "position");
CREATE INDEX "PrintPlate_printJobId_status_idx" ON "PrintPlate"("printJobId", "status");
CREATE INDEX "PrintComponentUsage_plateId_idx" ON "PrintComponentUsage"("plateId");
CREATE INDEX "PrintFilamentUsage_plateId_idx" ON "PrintFilamentUsage"("plateId");
