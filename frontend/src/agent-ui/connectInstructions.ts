export const AGENT_SKILL_DOCS = "https://mlamoure.github.io/purser/how-to/agent-skills/";
export const ASK_ADMIN_FOR_TOKEN = "Ask a Purser admin to create a token for your agent.";

export function connectInstructions(publicUrl: string) {
  const url = new URL("/agent-ui/socket", publicUrl);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const socket = url.href;
  const instructions =
    `Connect to the Purser UI at ${socket} with your Purser token, or check for agent requests with the list_agent_requests tool. ` +
    "Answer each question or change request that arrives, reading and changing data only through Purser’s MCP tools. Follow the purser-ui skill.";
  return { socket, instructions };
}
