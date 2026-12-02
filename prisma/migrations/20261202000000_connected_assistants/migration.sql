-- AI assistants each user signed in to Caishen, and what each may do.
CREATE TABLE "ConnectedAssistant" (
    "id" TEXT NOT NULL,
    "clerkUserId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "access" TEXT NOT NULL DEFAULT 'change',
    "connectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ConnectedAssistant_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ConnectedAssistant_clerkUserId_clientId_key" ON "ConnectedAssistant"("clerkUserId", "clientId");

ALTER TABLE "ConnectedAssistant" ADD CONSTRAINT "ConnectedAssistant_clerkUserId_fkey" FOREIGN KEY ("clerkUserId") REFERENCES "User"("clerkUserId") ON DELETE CASCADE ON UPDATE CASCADE;
