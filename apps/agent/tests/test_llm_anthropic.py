"""ChatClaude adapter: request shape for Claude Sonnet 5.5 and response parsing (no network)."""

from datetime import date
from typing import Any

import pytest
from anthropic.types.beta import BetaMessage
from langchain_core.messages import AIMessage, HumanMessage
from langgraph.checkpoint.memory import InMemorySaver
from langgraph.types import Command

from copilot.graph import build_copilot
from copilot.llm import chat_model
from copilot.llm_anthropic import (
    RAW_KEY,
    REFUSAL_TEXT,
    ChatClaude,
    ModelRefusedError,
    strict_schema,
)
from copilot.tools import make_tools
from copilot.watch import Extraction, llm_extractor

from .conftest import FakeApi, settings

THINKING = {"type": "thinking", "thinking": "", "signature": "sig-abc"}


def message(content: list[dict[str, Any]], stop: str = "end_turn", **extra: Any) -> BetaMessage:
    return BetaMessage.model_validate(
        {
            "id": "msg_1",
            "type": "message",
            "role": "assistant",
            "model": "claude-sonnet-5-5",
            "content": content,
            "stop_reason": stop,
            "stop_sequence": None,
            "usage": {"input_tokens": 100, "output_tokens": 20},
            **extra,
        }
    )


class FakeClient:
    """Stands in for anthropic.Anthropic: records each request, answers from a script."""

    def __init__(self, script: list[BetaMessage]) -> None:
        self.script = script
        self.requests: list[dict[str, Any]] = []
        self.beta = self
        self.messages = self

    def create(self, **params: Any) -> BetaMessage:
        self.requests.append(params)
        return self.script.pop(0)


def claude(
    script: list[BetaMessage], model: str = "claude-sonnet-5-5"
) -> tuple[ChatClaude, FakeClient]:
    client = FakeClient(script)
    return ChatClaude(model=model, client=client), client


def test_request_shape_for_sonnet_5_5() -> None:
    model, client = claude([message([{"type": "text", "text": "Bonjour"}])])
    model.invoke([HumanMessage("Salut")])
    req = client.requests[0]
    assert req["model"] == "claude-sonnet-5-5"
    assert req["thinking"] == {
        "type": "adaptive",
        "block_binding": {"prefix_mismatch_behavior": "drop_block"},
    }
    assert req["output_config"] == {"effort": "medium"}
    assert req["fallbacks"] == "default"
    assert set(req["betas"]) == {
        "server-side-fallback-2026-07-01",
        "thinking-binding-controls-2026-08-01",
    }
    # Rejected on current models: never sent.
    for forbidden in ("temperature", "top_p", "top_k"):
        assert forbidden not in req


def test_haiku_has_no_server_fallback() -> None:
    model, client = claude([message([{"type": "text", "text": "ok"}])], "claude-haiku-5-5")
    model.invoke([HumanMessage("x")])
    assert "fallbacks" not in client.requests[0]
    assert client.requests[0]["betas"] == ["thinking-binding-controls-2026-08-01"]


def test_tool_loop_replays_thinking_blocks_unchanged() -> None:
    api = FakeApi({("GET", "/settings/current"): {"statut": "micro_bnc"}})
    model, client = claude(
        [
            message(
                [THINKING, {"type": "tool_use", "id": "tu_1", "name": "get_settings", "input": {}}],
                stop="tool_use",
            ),
            message([{"type": "text", "text": "Tu es en micro-BNC."}]),
        ]
    )
    graph = build_copilot(
        model, make_tools(api.client(), 2026), InMemorySaver(), 2026, date(2026, 11, 30)
    )
    config: Any = {"configurable": {"thread_id": "t"}}
    out = graph.invoke({"messages": [HumanMessage("Quel est mon statut ?")]}, config)

    assert out["messages"][-1].content == "Tu es en micro-BNC."
    first, second = client.requests
    # One tool call at a time (each write gets its own confirmation), never a forced choice.
    assert first["tool_choice"] == {"type": "auto", "disable_parallel_tool_use": True}
    assert "get_settings" in {t["name"] for t in first["tools"]}
    assert "Aujourd'hui" in first["system"] or "2026-11-30" in first["system"]
    # Append-only history: the assistant turn comes back exactly as received.
    assistant = second["messages"][1]
    assert assistant["role"] == "assistant"
    assert assistant["content"][0] == THINKING
    assert assistant["content"][1]["type"] == "tool_use"
    tool_result = second["messages"][2]["content"][0]
    assert tool_result["type"] == "tool_result" and tool_result["tool_use_id"] == "tu_1"


def test_write_tool_still_waits_for_approval() -> None:
    api = FakeApi({("POST", "/transactions"): {"id": 1}})
    call = {
        "type": "tool_use",
        "id": "tu_1",
        "name": "add_transaction",
        "input": {
            "date": "2026-11-10",
            "label": "ACME",
            "amount_ttc": 1000,
            "kind": "encaissement",
        },
    }
    model, _ = claude(
        [message([THINKING, call], stop="tool_use"), message([{"type": "text", "text": "Fait."}])]
    )
    graph = build_copilot(model, make_tools(api.client(), 2026), InMemorySaver(), 2026)
    config: Any = {"configurable": {"thread_id": "w"}}
    graph.invoke({"messages": [HumanMessage("ACME m'a payé 1000 €")]}, config)
    assert graph.get_state(config).interrupts, "the write must pause for approval"
    assert api.writes() == []
    graph.invoke(Command(resume={"approved": True}), config)
    assert [w[:2] for w in api.writes()] == [("POST", "/transactions")]


def test_refusal_becomes_a_plain_answer_without_tool_calls() -> None:
    model, _ = claude(
        [
            message(
                [],
                stop="refusal",
                stop_details={"type": "refusal", "category": "general_harms", "explanation": None},
            )
        ]
    )
    out = model.invoke([HumanMessage("…")])
    assert isinstance(out, AIMessage)
    assert out.content == REFUSAL_TEXT
    assert out.tool_calls == []
    assert out.response_metadata["refusal"] == "refusal (general_harms)"


def test_truncated_tool_call_is_not_run() -> None:
    partial = {"type": "tool_use", "id": "tu_1", "name": "simulate", "input": {}}
    model, _ = claude(
        [message([{"type": "text", "text": "Je calcule"}, partial], stop="max_tokens")]
    )
    out = model.invoke([HumanMessage("x")])
    assert isinstance(out, AIMessage)
    assert out.tool_calls == []
    assert all(b["type"] != "tool_use" for b in out.additional_kwargs[RAW_KEY])


def test_usage_is_reported() -> None:
    model, _ = claude([message([{"type": "text", "text": "ok"}])])
    out = model.invoke([HumanMessage("x")])
    assert isinstance(out, AIMessage)
    assert out.usage_metadata is not None
    assert out.usage_metadata["total_tokens"] == 120


def test_structured_output_uses_json_schema_not_a_forced_tool() -> None:
    answer = '{"found": true, "value_as_written": 25.6, "quote": "25,6 %", "confident": true}'
    model, client = claude([message([{"type": "text", "text": answer}])], "claude-haiku-5-5")
    extract = llm_extractor(model)
    result = extract(
        "micro.cotisations", {"unit": "rate", "value": 0.256, "note": "taux"}, ["25,6 %"]
    )
    assert result == Extraction(found=True, value_as_written=25.6, quote="25,6 %", confident=True)
    req = client.requests[0]
    assert "tools" not in req and "tool_choice" not in req
    assert req["output_config"]["format"]["type"] == "json_schema"


def test_structured_output_refusal_raises() -> None:
    model, _ = claude([message([], stop="refusal")], "claude-haiku-5-5")
    with pytest.raises(ModelRefusedError):
        llm_extractor(model)("k", {"unit": "rate", "value": 0.1}, ["x"])


def test_strict_schema_requires_every_field() -> None:
    schema = strict_schema(Extraction)
    assert schema["additionalProperties"] is False
    assert set(schema["required"]) == {"found", "value_as_written", "quote", "confident"}
    assert "default" not in str(schema)


def test_provider_selection() -> None:
    both = settings(ANTHROPIC_API_KEY="sk-ant-x", OPENAI_API_KEY="sk-x")
    assert both.provider == "anthropic" and both.embeddings_enabled
    only_claude = settings(ANTHROPIC_API_KEY="sk-ant-x")
    assert only_claude.ai_enabled and not only_claude.embeddings_enabled
    forced = settings(ANTHROPIC_API_KEY="sk-ant-x", OPENAI_API_KEY="sk-x", LLM_PROVIDER="openai")
    assert forced.provider == "openai"
    assert settings().provider is None and not settings().ai_enabled
    model = chat_model(only_claude)
    assert isinstance(model, ChatClaude) and model.model == "claude-sonnet-5-5"
    fast = chat_model(only_claude, fast=True)
    assert (
        isinstance(fast, ChatClaude) and fast.model == "claude-haiku-5-5" and fast.effort == "low"
    )
