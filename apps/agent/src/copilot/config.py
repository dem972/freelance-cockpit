"""Settings from the environment (infra/.env). Secrets never have defaults."""

from functools import lru_cache
from typing import Literal

from pydantic import Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=None, extra="ignore")

    database_url: str = Field(alias="AGENT_DATABASE_URL")
    redis_url: str = Field(default="redis://redis:6379/0", alias="REDIS_URL")
    api_url: str = Field(default="http://api:3000/api", alias="API_URL")
    agent_api_token: SecretStr = Field(alias="AGENT_API_TOKEN")

    # Chat provider: "auto" picks Anthropic when ANTHROPIC_API_KEY is set, else OpenAI.
    llm_provider: Literal["auto", "anthropic", "openai"] = Field(
        default="auto", alias="LLM_PROVIDER"
    )

    anthropic_api_key: SecretStr | None = Field(default=None, alias="ANTHROPIC_API_KEY")
    # Model IDs from platform.claude.com (checked 2026-11-30).
    anthropic_model: str = Field(default="claude-sonnet-5-5", alias="ANTHROPIC_MODEL")
    anthropic_model_fast: str = Field(default="claude-haiku-5-5", alias="ANTHROPIC_MODEL_FAST")
    # Copilot = multi-step tool use: "medium" is the recommended starting point on Sonnet 5.5.
    anthropic_effort: Literal["low", "medium", "high", "xhigh", "max"] = Field(
        default="medium", alias="ANTHROPIC_EFFORT"
    )

    # OpenAI: chat (when selected) and embeddings (Anthropic has no embeddings API).
    openai_api_key: SecretStr | None = Field(default=None, alias="OPENAI_API_KEY")
    # Defaults from developers.openai.com/api/docs/models (checked 2026-10-13).
    openai_model: str = Field(default="gpt-6.1-sol", alias="OPENAI_MODEL")
    openai_model_fast: str = Field(default="gpt-6-luna", alias="OPENAI_MODEL_FAST")
    openai_embedding_model: str = Field(
        default="text-embedding-3-small", alias="OPENAI_EMBEDDING_MODEL"
    )

    auth_mode: Literal["access", "none"] = Field(alias="AUTH_MODE")
    cf_access_team_domain: str = Field(default="", alias="CF_ACCESS_TEAM_DOMAIN")
    cf_access_aud: str = Field(default="", alias="CF_ACCESS_AUD")
    allowed_emails: str = Field(default="", alias="ALLOWED_EMAILS")

    rates_watch_cron: str = Field(default="0 6 * * 1", alias="RATES_WATCH_CRON")
    timezone: str = Field(default="Europe/Paris", alias="TZ")

    @property
    def provider(self) -> Literal["anthropic", "openai"] | None:
        """The chat provider in use, or None when no key is configured for it."""
        anthropic, openai = _set(self.anthropic_api_key), _set(self.openai_api_key)
        if self.llm_provider == "anthropic":
            return "anthropic" if anthropic else None
        if self.llm_provider == "openai":
            return "openai" if openai else None
        return "anthropic" if anthropic else "openai" if openai else None

    @property
    def ai_enabled(self) -> bool:
        """A chat model is available (copilot, AI reports, AI reading in the rates watch)."""
        return self.provider is not None

    @property
    def embeddings_enabled(self) -> bool:
        """Embeddings (knowledge search, memory) need an OpenAI key, whatever the chat provider."""
        return _set(self.openai_api_key)


def _set(secret: SecretStr | None) -> bool:
    return secret is not None and secret.get_secret_value() != ""


@lru_cache
def get_settings() -> Settings:
    return Settings()  # type: ignore[call-arg]
