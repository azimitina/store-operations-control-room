import Anthropic from "@anthropic-ai/sdk";
import { createDb, problems, proposals } from "@storeops/db";
import { and, desc, eq, inArray, notExists } from "drizzle-orm";
import { solveProblem } from "./solve-problem.js";

process.loadEnvFile("../../.env");

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is missing from .env");

// The agent's own database role: it can read and propose, nothing else
const db = createDb(url, "storeops_agent");

// The newest store that went offline and has no proposal waiting or applied
const [offline] = await db
  .select({ problemId: problems.id })
  .from(problems)
  .where(
    and(
      eq(problems.type, "store_offline"),
      eq(problems.status, "open"),
      notExists(
        db
          .select()
          .from(proposals)
          .where(
            and(eq(proposals.problemId, problems.id), inArray(proposals.status, ["proposed", "approved", "applied"])),
          ),
      ),
    ),
  )
  .orderBy(desc(problems.createdAt))
  .limit(1);
if (!offline) throw new Error("No offline store needs a proposal. Run db:simulate first");

await solveProblem(db, new Anthropic(), offline.problemId);

await db.$client.end();
