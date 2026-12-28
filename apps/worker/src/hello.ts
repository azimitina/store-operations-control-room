import Anthropic from "@anthropic-ai/sdk";

process.loadEnvFile("../../.env");

// Finds ANTHROPIC_API_KEY by itself, so the key never appears in the code
const client = new Anthropic();

const response = await client.messages.create({
  model: "claude-opus-5-6",
  max_tokens: 16000, // the most Claude may write in one answer
  messages: [
    {
      role: "user",
      content: "The store Madrid Centro is offline. Which customer orders are waiting there?",
    },
  ],
});

// An answer is a list of blocks. Today we only print the text
for (const block of response.content) {
  if (block.type === "text") console.log(block.text);
}

console.log("\nWhy Claude stopped:", response.stop_reason);
console.log("Tokens in:", response.usage.input_tokens, "Tokens out:", response.usage.output_tokens);