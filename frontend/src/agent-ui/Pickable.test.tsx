/// <reference types="vite/client" />
import { render } from "@testing-library/react";
import { expect, it } from "vitest";
import openapi from "../../openapi.json?raw";
import { Pickable } from "./Pickable";
import type { Anchor } from "./types";

it("registers every picked kind in the OpenAPI anchor enumeration", () => {
  const anchors = {
    transaction: { kind: "transaction", transaction_id: "row" },
    account: { kind: "account", account_id: "account" },
    budget_line: { kind: "budget_line", budget_id: "budget", category: "expenses.food", period: "2026" },
    schedule_item: { kind: "schedule_item", schedule_id: "schedule" },
    chart: { kind: "chart", chart: "net_worth", range: "1y", series: ["net worth"] },
    page: { kind: "page", route: "/", title: "Overview" },
  } satisfies Record<Anchor["kind"], Anchor>;
  const { container } = render(
    <>
      {Object.values(anchors).map((anchor) => (
        <Pickable key={anchor.kind} anchor={anchor} label={anchor.kind}><div /></Pickable>
      ))}
    </>,
  );
  const picked = [...container.querySelectorAll("[data-agent-pickable]")]
    .map((node) => node.getAttribute("data-agent-pickable"));
  expect(picked.sort()).toEqual(JSON.parse(openapi).components.schemas.AnchorKind.enum.toSorted());
});
