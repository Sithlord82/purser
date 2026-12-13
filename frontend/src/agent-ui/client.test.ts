import { expect, it } from "vitest";
import { apiMock, fail, mockApi, ok } from "../test/api";
import { agentUiClient } from "./client";

it("reads the signed-in presentation and uses only Purser's stored icon URL", async () => {
  mockApi({
    "GET /config/agent-ui": ok({
      agent_ui_enabled: true, agent_ui_expire_days: 14, agent_ui_name: "Helper",
      agent_ui_icon: "terminal", public_url: "https://purser.example.com",
    }),
    "GET /agent-requests/summary": ok({
      queued: 2, claimed: 1, answered_unseen: 3,
      agent: { state: "connected", name: "Helper", icon_url: "https://example.com/external.svg",
        last_heard_at: null, token_name: null },
    }),
  });
  expect(await agentUiClient.getSettings()).toEqual({
    enabled: true, expireDays: 14, customName: "Helper", icon: "terminal", publicUrl: "https://purser.example.com",
  });
  expect(await agentUiClient.getSummary()).toMatchObject({
    queued: 2, claimed: 1, answeredUnseen: 3, agent: { name: "Helper", iconUrl: null },
  });
});

it("creates and clears through the session routes and reports a rejected icon save", async () => {
  mockApi({
    "POST /agent-requests": ok({ id: "request" }, 201),
    "POST /agent-requests/clear": ok({ cleared: 1 }),
    "PUT /config": fail(422, "No Material icon is named 'missing_robot'"),
  });
  const body = {
    mode: "question" as const, text: "What changed?",
    anchors: [{ kind: "page" as const, route: "/", title: "Overview" }],
    view: { route: "/", filters: {} },
  };
  expect(await agentUiClient.send(body)).toEqual({ id: "request" });
  expect(apiMock.POST).toHaveBeenCalledWith("/agent-requests", { body });
  await agentUiClient.clear();
  expect(apiMock.POST).toHaveBeenCalledWith("/agent-requests/clear");
  await expect(agentUiClient.save({ icon: "missing_robot" })).rejects.toThrow("No Material icon is named 'missing_robot'");
  expect(apiMock.PUT).toHaveBeenCalledWith("/config", { body: expect.objectContaining({ agent_ui_icon: "missing_robot" }) });
});
