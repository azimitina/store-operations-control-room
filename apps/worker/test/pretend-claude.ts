import Anthropic from "@anthropic-ai/sdk";

type Block = { type: "text"; text: string } | { type: "tool_use"; id: string; name: string; input: unknown };
export type Turn = { stop_reason: string; content: Block[] };

export const asksFor = (name: string, input: unknown): Turn => ({
  stop_reason: "tool_use",
  content: [{ type: "tool_use", id: "call_1", name, input }],
});

export const says = (text: string, stop_reason = "end_turn"): Turn => ({
  stop_reason,
  content: [{ type: "text", text }],
});

// The real Anthropic client, but its requests never leave this computer: each one gets the next turn of the script.
// When the script is finished, the last turn repeats
export function pretendClaude(script: Turn[]) {
  // What the program sent each time, so a test can look at what Claude was told
  const requests: Anthropic.MessageCreateParams[] = [];

  const client = new Anthropic({
    apiKey: "not-a-real-key",
    fetch: async (_url, init) => {
      const turn = script[requests.length] ?? script.at(-1);
      requests.push(JSON.parse(String(init?.body)));
      return Response.json({
        id: "msg_test",
        type: "message",
        role: "assistant",
        model: "pretend",
        usage: { input_tokens: 0, output_tokens: 0 },
        ...turn,
      });
    },
  });
  return { client, requests };
}

// A Claude that never answers. It only counts the requests that our program cancelled
export function neverAnswers() {
  let cancelled = 0;
  const client = new Anthropic({
    apiKey: "not-a-real-key",
    fetch: (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          cancelled += 1;
          reject(new Error("cancelled"));
        });
      }),
  });
  return { client, cancelled: () => cancelled };
}
