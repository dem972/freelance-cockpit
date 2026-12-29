"""Claude as a LangChain chat model, on the official `anthropic` SDK.

The copilot graph (LangGraph: tool node, interrupts, Postgres checkpoints) only needs a
`BaseChatModel` with `bind_tools`; this adapter provides it without the LangChain wrapper so the
request stays under our control. Choices that matter on Claude Sonnet 5.5:

- Assistant turns are replayed **unchanged** (thinking, fallback and tool_use blocks), from the
  raw blocks kept in `additional_kwargs["anthropic_content"]`. Thinking blocks are tied to the
  conversation; the system prompt carries today's date, so a thread that crosses midnight edits
  the prefix: `block_binding.prefix_mismatch_behavior = "drop_block"` drops the stale blocks
  instead of failing with a 400.
- No `temperature` and no forced `tool_choice` (both rejected); one tool call at a time is
  `tool_choice={"type": "auto", "disable_parallel_tool_use": True}`.
- `with_structured_output` uses `output_config.format` (JSON schema) instead of a forced tool.
- Refusals (`stop_reason == "refusal"`) become a plain French answer without tool calls; on Sonnet
  and Opus the server-side fallback retries the declines it can (`fallbacks: "default"`).
"""

import json
from collections.abc import Callable, Sequence
from typing import Any, Literal, cast

import anthropic
from langchain_core.callbacks import CallbackManagerForLLMRun
from langchain_core.language_models import BaseChatModel, LanguageModelInput
from langchain_core.messages import (
    AIMessage,
    BaseMessage,
    HumanMessage,
    SystemMessage,
    ToolMessage,
)
from langchain_core.messages.ai import UsageMetadata
from langchain_core.messages.tool import ToolCall
from langchain_core.outputs import ChatGeneration, ChatResult
from langchain_core.runnables import Runnable, RunnableLambda
from langchain_core.tools import BaseTool
from langchain_core.utils.function_calling import convert_to_openai_tool
from pydantic import BaseModel, ConfigDict, Field, SecretStr

Effort = Literal["low", "medium", "high", "xhigh", "max"]

FALLBACK_BETA = "server-side-fallback-2026-07-01"
BINDING_BETA = "thinking-binding-controls-2026-08-01"
RAW_KEY = "anthropic_content"

REFUSAL_TEXT = (
    "Je ne peux pas répondre à cette demande. Reformule-la, ou demande-moi une simulation, "
    "un point sur ta trésorerie ou tes échéances."
)
TRUNCATED_NOTE = "\n\n(Réponse coupée : elle dépassait la longueur maximale.)"


class ModelRefusedError(RuntimeError):
    """The model declined a structured-output request (stop_reason == "refusal")."""


class ChatClaude(BaseChatModel):
    model: str
    api_key: SecretStr | None = None
    effort: Effort = "medium"
    max_tokens: int = 16_000
    timeout: float = 120.0
    max_retries: int = 2
    #: Injected in tests; built from `api_key` otherwise.
    client: Any = Field(default=None, exclude=True)

    model_config = ConfigDict(arbitrary_types_allowed=True)

    @property
    def _llm_type(self) -> str:
        return "anthropic-sdk"

    @property
    def _identifying_params(self) -> dict[str, Any]:
        return {"model": self.model, "effort": self.effort}

    # --- LangChain interface -----------------------------------------------------------

    def bind_tools(
        self,
        tools: Sequence[dict[str, Any] | type | Callable[..., Any] | BaseTool],
        *,
        tool_choice: str | None = None,
        parallel_tool_calls: bool | None = None,
        **kwargs: Any,
    ) -> Runnable[LanguageModelInput, AIMessage]:
        choice: dict[str, Any] = {"type": "auto"}
        if parallel_tool_calls is False:
            choice["disable_parallel_tool_use"] = True
        # tool_choice "any"/a tool name is rejected by current models: steer with the prompt.
        return self.bind(tools=[to_anthropic_tool(t) for t in tools], tool_choice=choice, **kwargs)

    def with_structured_output(  # type: ignore[override]
        self, schema: type[BaseModel], **_: Any
    ) -> Runnable[LanguageModelInput, BaseModel]:
        def parse(value: LanguageModelInput) -> BaseModel:
            messages = self._convert_input(value).to_messages()
            system, turns = to_anthropic_messages(messages)
            fmt = {"type": "json_schema", "schema": strict_schema(schema)}
            response = self._create(system, turns, output_format=fmt)
            if response.stop_reason == "refusal":
                raise ModelRefusedError(_refusal_detail(response))
            text = "".join(b.text for b in response.content if b.type == "text")
            return schema.model_validate(json.loads(text))

        return RunnableLambda(parse)

    def _generate(
        self,
        messages: list[BaseMessage],
        stop: list[str] | None = None,
        run_manager: CallbackManagerForLLMRun | None = None,
        **kwargs: Any,
    ) -> ChatResult:
        system, turns = to_anthropic_messages(messages)
        response = self._create(
            system,
            turns,
            tools=kwargs.get("tools"),
            tool_choice=kwargs.get("tool_choice"),
            stop=stop,
        )
        return ChatResult(generations=[ChatGeneration(message=to_ai_message(response))])

    # --- request -----------------------------------------------------------------------

    def _client(self) -> Any:
        if self.client is None:
            key = self.api_key.get_secret_value() if self.api_key is not None else None
            self.client = anthropic.Anthropic(
                api_key=key, timeout=self.timeout, max_retries=self.max_retries
            )
        return self.client

    def _create(
        self,
        system: str,
        turns: list[dict[str, Any]],
        tools: list[dict[str, Any]] | None = None,
        tool_choice: dict[str, Any] | None = None,
        stop: list[str] | None = None,
        output_format: dict[str, Any] | None = None,
    ) -> Any:
        betas = [BINDING_BETA]
        params: dict[str, Any] = {
            "model": self.model,
            "max_tokens": self.max_tokens,
            "messages": turns,
            # Adaptive thinking (the default on current models), stale blocks dropped, not 400.
            "thinking": {
                "type": "adaptive",
                "block_binding": {"prefix_mismatch_behavior": "drop_block"},
            },
            "output_config": {"effort": self.effort},
        }
        if system:
            params["system"] = system
        if tools:
            params["tools"] = tools
            params["tool_choice"] = tool_choice or {"type": "auto"}
        if stop:
            params["stop_sequences"] = stop
        if output_format is not None:
            params["output_config"]["format"] = output_format
        if supports_server_fallback(self.model):
            betas.append(FALLBACK_BETA)
            params["fallbacks"] = "default"
        params["betas"] = betas
        return self._client().beta.messages.create(**params)


# --- conversions (pure, tested) ---------------------------------------------------------


def supports_server_fallback(model: str) -> bool:
    """Server-side refusal fallback exists for Sonnet, Opus and Fable models, not for Haiku."""
    return model.startswith(("claude-sonnet-", "claude-opus-", "claude-fable-"))


def to_anthropic_tool(
    tool: dict[str, Any] | type | Callable[..., Any] | BaseTool,
) -> dict[str, Any]:
    fn = convert_to_openai_tool(tool)["function"]
    return {
        "name": fn["name"],
        "description": fn.get("description", ""),
        "input_schema": fn.get("parameters") or {"type": "object", "properties": {}},
    }


def _text(content: str | list[str | dict[str, Any]]) -> str:
    if isinstance(content, str):
        return content
    return "".join(
        c if isinstance(c, str) else str(c.get("text", ""))
        for c in content
        if isinstance(c, str) or c.get("type") == "text"
    )


def _assistant_blocks(m: AIMessage) -> list[dict[str, Any]]:
    raw = m.additional_kwargs.get(RAW_KEY)
    if isinstance(raw, list):
        # Replayed exactly as received: thinking/fallback blocks must not be edited.
        return cast(list[dict[str, Any]], raw)
    # Written elsewhere (another provider, tests, older checkpoints): rebuild text + tool_use.
    blocks: list[dict[str, Any]] = []
    text = _text(m.content)
    if text:
        blocks.append({"type": "text", "text": text})
    for call in m.tool_calls:
        blocks.append(
            {"type": "tool_use", "id": call["id"], "name": call["name"], "input": call["args"]}
        )
    return blocks


def to_anthropic_messages(messages: Sequence[BaseMessage]) -> tuple[str, list[dict[str, Any]]]:
    """System prompt + Messages API turns. Consecutive same-role turns are merged."""
    system: list[str] = []
    turns: list[dict[str, Any]] = []

    def push(role: str, blocks: list[dict[str, Any]]) -> None:
        if not blocks:
            return
        if turns and turns[-1]["role"] == role:
            turns[-1]["content"].extend(blocks)
        else:
            turns.append({"role": role, "content": list(blocks)})

    for m in messages:
        if isinstance(m, SystemMessage):
            system.append(_text(m.content))
        elif isinstance(m, HumanMessage):
            push("user", [{"type": "text", "text": _text(m.content)}])
        elif isinstance(m, AIMessage):
            push("assistant", _assistant_blocks(m))
        elif isinstance(m, ToolMessage):
            result: dict[str, Any] = {
                "type": "tool_result",
                "tool_use_id": m.tool_call_id,
                "content": _text(m.content),
            }
            if m.status == "error":
                result["is_error"] = True
            push("user", [result])
    return "\n\n".join(system), turns


def _refusal_detail(response: Any) -> str:
    details = getattr(response, "stop_details", None)
    category = getattr(details, "category", None)
    return f"refusal ({category})" if category else "refusal"


def to_ai_message(response: Any) -> AIMessage:
    raw = [block.to_dict() for block in response.content]
    meta: dict[str, Any] = {
        "model": response.model,
        "stop_reason": response.stop_reason,
        "request_id": getattr(response, "_request_id", None),
    }
    usage = UsageMetadata(
        input_tokens=response.usage.input_tokens,
        output_tokens=response.usage.output_tokens,
        total_tokens=response.usage.input_tokens + response.usage.output_tokens,
    )
    if response.stop_reason == "refusal":
        meta["refusal"] = _refusal_detail(response)
        # Nothing of a declined turn is replayed: the next turn starts clean.
        return AIMessage(content=REFUSAL_TEXT, response_metadata=meta, usage_metadata=usage)

    text = "".join(b.text for b in response.content if b.type == "text")
    calls: list[ToolCall] = []
    if response.stop_reason == "max_tokens":
        # A tool call cut mid-way cannot run; keep only the text.
        raw = [b for b in raw if b.get("type") != "tool_use"]
        text += TRUNCATED_NOTE
    else:
        calls = [
            ToolCall(name=b.name, args=dict(b.input), id=b.id, type="tool_call")
            for b in response.content
            if b.type == "tool_use"
        ]
    return AIMessage(
        content=text,
        tool_calls=calls,
        additional_kwargs={RAW_KEY: raw},
        response_metadata=meta,
        usage_metadata=usage,
    )


def strict_schema(model: type[BaseModel]) -> dict[str, Any]:
    """Pydantic JSON schema → structured-outputs schema (every field required, no extras)."""

    def fix(node: Any) -> Any:
        if isinstance(node, dict):
            node = {k: fix(v) for k, v in node.items() if k not in ("default", "title")}
            if node.get("type") == "object" and "properties" in node:
                node["additionalProperties"] = False
                node["required"] = list(node["properties"])
            return node
        if isinstance(node, list):
            return [fix(v) for v in node]
        return node

    return cast(dict[str, Any], fix(model.model_json_schema()))
