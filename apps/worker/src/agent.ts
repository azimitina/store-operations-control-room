import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { SYSTEM_PROMPT } from "./prompt.js";
import { type Run, ToolError } from "./run.js";
import { runTool, toolDefinitions } from "./tools.js";

// A run that goes on longer than this is stuck, so stop paying for it
const MAX_TURNS = 10;

export async function runAgent(
  client: Anthropic,
  run: Run,
  problem: string,
  signal?: AbortSignal,
): Promise<string> {
  // Claude remembers nothing between calls, so we send the whole conversation every time
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: problem }];

  for (let turn = 1; turn <= MAX_TURNS; turn++) {
    const response = await client.messages.create(
      {
        model: "claude-opus-5-6",
        max_tokens: 16000,
        system: SYSTEM_PROMPT,
        tools: toolDefinitions,
        messages,
      },
      // Stop rule 0: out of time. This cancels the request, and the error ends the run
      { signal },
    );
    console.log(`Turn ${turn}: ${response.stop_reason}, ${response.usage.input_tokens} tokens in, ${response.usage.output_tokens} out`);

    // Stop rule 1: Claude has finished
    if (response.stop_reason === "end_turn") {
      return response.content.map((block) => (block.type === "text" ? block.text : "")).join("");
    }

    // Stop rule 2: anything else that isn't a tool request, such as an answer that was cut off
    if (response.stop_reason !== "tool_use") {
      throw new Error(`The agent stopped early: ${response.stop_reason}`);
    }

    // Add Claude's request to the conversation, then the answers. Claude may ask for several tools at once
    messages.push({ role: "assistant", content: response.content });
    const results: Anthropic.ToolResultBlockParam[] = [];
    for (const block of response.content) {
      if (block.type === "tool_use") results.push(await answer(run, block));
    }
    messages.push({ role: "user", content: results });
  }

  // Stop rule 3: too many turns
  throw new Error(`The agent did not finish in ${MAX_TURNS} turns`);
}

async function answer(run: Run, request: Anthropic.ToolUseBlock): Promise<Anthropic.ToolResultBlockParam> {
  console.log("  Claude asks for:", request.name, JSON.stringify(request.input));
  try {
    const result = await runTool(run, request.name, request.input);
    return { type: "tool_result", tool_use_id: request.id, content: JSON.stringify(result) };
  } catch (error) {
    // A wrong input goes back to Claude, so it can correct itself. A broken database must stop the run
    if (!(error instanceof ToolError) && !(error instanceof z.ZodError)) throw error;
    console.log("  Refused:", error.message);
    return { type: "tool_result", tool_use_id: request.id, content: error.message, is_error: true };
  }
}
