import "dotenv/config";
import { defineConfig } from "prisma/config";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/postgres-migrations" },
  datasource: {
    shadowDatabaseUrl: process.env.RSVP_PARITY_SHADOW_URL,
    url: (process.env.DATABASE_URL ?? "").trim(),
  },
});
