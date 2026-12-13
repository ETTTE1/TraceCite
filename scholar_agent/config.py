from pathlib import Path
from typing import ClassVar, Literal
import sys
from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    openai_api_key: str = Field(default="", validation_alias="OPENAI_PROJECT_KEY", repr=False)
    openai_base_url: ClassVar[str] = "https://api.openai.com/v1"
    openai_model: str = Field(default="gpt-6-sol", validation_alias="GPT_AUDIT_MODEL")
    verification_model: str = "gpt-6.3-astra"
    report_model: str = "gpt-6.3-astra"
    audit_effort: Literal["low", "medium", "high"] = "medium"
    credential_effort: Literal["low", "medium", "high"] = "low"
    verification_effort: Literal["low", "medium", "high", "xhigh"] = "high"
    report_effort: Literal["low", "medium", "high", "xhigh"] = "high"

    def route(self, stage: str) -> tuple[str, str]:
        return {
            "audit": (self.openai_model, self.audit_effort),
            "credentials": (self.openai_model, self.credential_effort),
            "verification": (self.verification_model, self.verification_effort),
            "report": (self.report_model, self.report_effort),
        }[stage]

    def route_label(self, stage: str) -> str:
        return "/".join(self.route(stage))

    def routes(self) -> dict[str, str]:
        return {stage: self.route_label(stage) for stage in ("audit", "verification", "credentials", "report")}

    report_browser: str = "msedge" if sys.platform in {"darwin", "win32"} else "chromium"

    openalex_api_key: str = Field(default="")
    openalex_email: str = Field(default="")
    semantic_scholar_api_key: str = Field(default="")
    semantic_scholar_enabled: bool = Field(default=True)
    crossref_mailto: str = Field(default="")
    unpaywall_email: str = Field(default="")
    github_token: str = Field(default="")
    hf_token: str = Field(default="")
    tavily_api_key: str = Field(default="")

    cache_dir: Path = Field(default=Path(".cache"))
    output_dir: Path = Field(default=Path("outputs"))
    skills_dir: Path = Field(default=Path("skills"))
    request_timeout: float = Field(default=90.0, gt=0)
    fulltext_concurrency: int = Field(default=6, ge=1, le=12)
    analysis_subagents: int = Field(default=3, ge=1, le=6)
    llm_requests_per_minute: int = Field(default=18, ge=1)


def load_settings() -> Settings:
    settings = Settings()
    settings.cache_dir.mkdir(parents=True, exist_ok=True)
    settings.output_dir.mkdir(parents=True, exist_ok=True)
    return settings


def academic_source_status(settings: Settings) -> dict[str, str]:
    return {
        "OpenAlex": "configured" if settings.openalex_api_key else "anonymous",
        "Semantic Scholar": ("configured" if settings.semantic_scholar_api_key else "anonymous")
        if settings.semantic_scholar_enabled else "disabled",
        "arXiv": "available",
        "Crossref": "polite_pool" if settings.crossref_mailto else "public_pool",
        "Unpaywall": "configured" if settings.unpaywall_email else "missing_email",
    }
