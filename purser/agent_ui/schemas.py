"""Typed request messages shared by REST, MCP and the live channels."""

from datetime import date, datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, JsonValue, StringConstraints, field_validator

type Mode = Literal["question", "change"]
type RequestStatus = Literal["queued", "claimed", "answered", "expired", "cleared"]
type Outcome = Literal["answered", "could_not"]
type AnchorKind = Literal["transaction", "account", "budget_line", "schedule_item", "chart", "page"]
type ChartKind = Literal["balance_history", "forecast", "net_worth", "spending", "budget"]
type EntityKind = Literal[
    "transaction", "account", "budget", "schedule", "rule", "category", "holding"
]
type EntryKind = Literal["question", "reply", "activity", "answer", "system"]
type PersonText = Annotated[str, StringConstraints(min_length=1, max_length=4000)]
type ActivityText = Annotated[str, StringConstraints(min_length=1, max_length=300)]
type AnswerText = Annotated[str, StringConstraints(min_length=1, max_length=8000)]
type SuggestionText = Annotated[str, StringConstraints(max_length=300)]

ANCHOR_KINDS = ("transaction", "account", "budget_line", "schedule_item", "chart", "page")


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid")


def instance_path(route: str) -> str:
    if (
        not route.startswith("/")
        or route.startswith("//")
        or any(marker in route for marker in ("\\", "?", "#"))
        or any(ord(char) < 32 for char in route)
    ):
        raise ValueError("use a path in the Purser UI")
    return route


class View(Input):
    route: str
    filters: dict[str, JsonValue] | None = None

    _local = field_validator("route")(instance_path)


class AnchorBase(Input):
    label: str | None = None


class TransactionAnchor(AnchorBase):
    kind: Literal["transaction"]
    transaction_id: UUID
    account_id: UUID | None = None
    filters: dict[str, JsonValue] | None = None


class AccountAnchor(AnchorBase):
    kind: Literal["account"]
    account_id: UUID
    field: str | None = None


class BudgetAnchor(AnchorBase):
    kind: Literal["budget_line"]
    budget_id: UUID
    category: str
    period: Annotated[str, StringConstraints(pattern=r"^[0-9]{4}(-(0[1-9]|1[0-2]))?$")]

    @field_validator("period")
    @classmethod
    def _year(cls, value: str) -> str:
        if value.startswith("0000"):
            raise ValueError("use a calendar year or month")
        return value


class ScheduleAnchor(AnchorBase):
    kind: Literal["schedule_item"]
    schedule_id: UUID
    occurrence_date: date | None = None


class ChartDates(Input):
    start: date
    end: date


class ChartAnchor(AnchorBase):
    kind: Literal["chart"]
    chart: ChartKind
    account_id: UUID | None = None
    category: str | None = None
    budget_id: UUID | None = None
    range: str | ChartDates
    series: list[str] | None = None


class PageAnchor(AnchorBase):
    kind: Literal["page"]
    route: str
    title: str
    filters: dict[str, JsonValue] | None = None

    _local = field_validator("route")(instance_path)


type Anchor = Annotated[
    TransactionAnchor | AccountAnchor | BudgetAnchor | ScheduleAnchor | ChartAnchor | PageAnchor,
    Field(discriminator="kind"),
]


class CreateIn(Input):
    mode: Mode
    text: PersonText
    anchors: list[Anchor] = Field(min_length=1, max_length=20)
    view: View | None = None


class ReplyIn(Input):
    text: PersonText
    mode: Mode | None = None


class SeenIn(Input):
    answer_id: UUID


class ClaimIn(Input):
    claim_id: UUID


class ReleaseIn(ClaimIn):
    reason: SuggestionText | None = None


class ActivityIn(ClaimIn):
    text: ActivityText


class Ref(Input):
    kind: EntityKind
    id: UUID


class Change(Ref):
    note: str = Field(max_length=200)


class AnswerIn(ClaimIn):
    text: AnswerText
    changes: list[Change] | None = Field(default=None, max_length=200)
    refs: list[Ref] | None = Field(default=None, max_length=50)
    suggested_change: SuggestionText | None = None
    outcome: Outcome = "answered"


class ReportedChange(Change):
    label: str | None
    not_found: bool
    answer_id: UUID


class ResolvedRef(Ref):
    label: str


class CompactItem(BaseModel):
    id: UUID
    mode: Mode
    status: RequestStatus
    kinds: list[AnchorKind]
    created_at: datetime
    queued_at: datetime
    text_preview: str | None
    follow_up: bool


class PanelItem(CompactItem):
    transaction_ids: list[UUID]
    answered_at: datetime | None
    seen_at: datetime | None


class Entry(BaseModel):
    id: UUID
    seq: int
    at: datetime
    kind: EntryKind
    author_name: str | None
    text: str | None
    refs: list[ResolvedRef]
    suggested_change: str | None
    mode: Mode | None
    outcome: Outcome | None


class RequestOut(CompactItem):
    anchors: list[Anchor]
    view: View | None
    asker_name: str | None
    prompt: str | None
    prompt_version: str
    claim_id: UUID | None
    claimed_by: UUID | None
    claimed_at: datetime | None
    lease_until: datetime | None
    answered_at: datetime | None
    outcome: Outcome | None
    seen_at: datetime | None
    entries: list[Entry]


class Agent(BaseModel):
    state: Literal["never", "connected", "disconnected"]
    name: str
    icon_url: str | None
    last_heard_at: datetime | None
    token_name: str | None


class Summary(BaseModel):
    queued: int
    claimed: int
    answered_unseen: int
    agent: Agent


class StatusOut(BaseModel):
    id: UUID
    status: RequestStatus


class AgentActivityOut(StatusOut):
    lease_until: datetime


class AnswerOut(StatusOut):
    dropped_refs: list[Ref]


class ClearOut(BaseModel):
    cleared: int


class EntityKey(BaseModel):
    kind: str
    id: UUID


class Undo(BaseModel):
    tool: str
    arguments: dict[str, JsonValue]


class Record(BaseModel):
    audit_id: UUID
    seq: int | None
    at: datetime
    entity_type: str
    entity_id: UUID | None
    action: str
    before: dict[str, JsonValue] | None
    after: dict[str, JsonValue] | None
    undo: Undo | None


class ChangesOut(BaseModel):
    reported: list[ReportedChange]
    record: list[Record]
    unreported: list[EntityKey]
    overlap: bool


class PanelChangesOut(ChangesOut):
    answer_record_counts: dict[UUID, int]
    active_record_count: int
