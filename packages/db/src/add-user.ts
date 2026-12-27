import { db } from "./local-db.js";
import { userRole, users } from "./schema.js";
import { hashToken, newToken } from "./token.js";

// Adds a person who can use the API: npm run db:user -w @storeops/db -- Tina manager
const [name, roleText] = process.argv.slice(2);
const role = userRole.enumValues.find((value) => value === roleText);
if (!name || !role) throw new Error(`Give a name and a role: ${userRole.enumValues.join(", ")}`);

const token = newToken();
await db.insert(users).values({ name, role, tokenHash: hashToken(token) });

console.log(`Added ${name} as ${role}. This token is shown only once, so copy it now:`);
console.log(token);

await db.$client.end();
