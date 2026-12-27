import { createHash, randomBytes } from "node:crypto";

// A long random token that nobody can guess
export const newToken = () => randomBytes(32).toString("base64url");

// Easy to go from token to fingerprint, impossible to go back
export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
