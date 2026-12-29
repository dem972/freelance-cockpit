"""Chat models (Anthropic or OpenAI) and embeddings (OpenAI), created only when a key is set."""

from typing import Protocol

from langchain_core.language_models import BaseChatModel
from langchain_openai import ChatOpenAI, OpenAIEmbeddings

from .config import Settings
from .llm_anthropic import ChatClaude

EMBEDDING_DIMENSIONS = 1536


class Embedder(Protocol):
    def embed_documents(self, texts: list[str]) -> list[list[float]]: ...
    def embed_query(self, text: str) -> list[float]: ...


class AiDisabledError(RuntimeError):
    def __init__(
        self,
        message: str = (
            "Aucune clé ANTHROPIC_API_KEY ou OPENAI_API_KEY n'est configurée : "
            "le copilot est désactivé."
        ),
    ) -> None:
        super().__init__(message)


def chat_model(settings: Settings, fast: bool = False) -> BaseChatModel:
    provider = settings.provider
    if provider == "anthropic" and settings.anthropic_api_key is not None:
        model = settings.anthropic_model_fast if fast else settings.anthropic_model
        return ChatClaude(
            model=model,
            api_key=settings.anthropic_api_key,
            # The fast model reads short excerpts (rates watch): keep thinking short there.
            effort="low" if fast else settings.anthropic_effort,
        )
    if provider == "openai" and settings.openai_api_key is not None:
        return ChatOpenAI(
            model=settings.openai_model_fast if fast else settings.openai_model,
            api_key=settings.openai_api_key,
            # Tool calling on current OpenAI models goes through the Responses API.
            use_responses_api=True,
            timeout=120,
            max_retries=2,
        )
    raise AiDisabledError()


def embedder(settings: Settings) -> Embedder:
    if settings.openai_api_key is None or not settings.embeddings_enabled:
        raise AiDisabledError(
            "OPENAI_API_KEY n'est pas configurée : la recherche dans les connaissances et la "
            "mémoire du copilot sont désactivées."
        )
    return OpenAIEmbeddings(
        model=settings.openai_embedding_model,
        api_key=settings.openai_api_key,
        dimensions=EMBEDDING_DIMENSIONS,
    )
