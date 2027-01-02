import type { SendEmail } from "./send-outbox.js";

// Stands in for a real email service: it prints the email and sends nothing.
// A real one must accept the key, so that it recognises an email it has already sent
export const pretendEmail: SendEmail = async ({ key, to, body }) => {
  console.log(`Pretend email to ${to} (${key}):\n  ${body}`);
};
