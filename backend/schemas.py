"""Request and response models for the Markword API."""

from pydantic import BaseModel, Field, field_validator, model_validator
from typing import Literal

from backend.themes import THEMES
from backend.export_styles import EXPORT_STYLES


MAX_TEXT_LENGTH = 5_000_000


class AnalyzeRequest(BaseModel):
    text: str = Field(default="", max_length=MAX_TEXT_LENGTH)


class AnalyzeResponse(BaseModel):
    total_chars: int
    chars_no_spaces: int
    cjk_count: int
    cjk_punct_count: int
    english_words: int
    digit_count: int
    line_count: int


class ExportRequest(BaseModel):
    markdown: str | None = Field(default=None, min_length=1, max_length=MAX_TEXT_LENGTH)
    html: str | None = Field(default=None, min_length=1, max_length=MAX_TEXT_LENGTH)
    theme: str = "Light"
    style: str = Field(default="Classic", description="HTML/PDF layout; Word supports only Classic")
    page_size: Literal['A4', 'Letter'] | None = None
    margin_mm: float | None = Field(default=None, ge=10, le=40, allow_inf_nan=False)
    font_size: float | None = Field(default=None, ge=12, le=24, allow_inf_nan=False)

    @field_validator("markdown", "html")
    @classmethod
    def source_must_not_be_blank(cls, value: str | None) -> str | None:
        if value is not None and not value.strip():
            raise ValueError("document content must not be blank")
        return value

    @model_validator(mode="after")
    def exactly_one_source(self):
        if (self.markdown is None) == (self.html is None):
            raise ValueError("provide exactly one of markdown or html")
        return self

    @field_validator("theme")
    @classmethod
    def theme_must_exist(cls, value: str) -> str:
        if value not in THEMES:
            allowed = ", ".join(THEMES)
            raise ValueError(f"unknown theme; expected one of: {allowed}")
        return value

    @field_validator("style")
    @classmethod
    def style_must_exist(cls, value: str) -> str:
        if value not in EXPORT_STYLES:
            allowed = ", ".join(EXPORT_STYLES)
            raise ValueError(f"unknown style; expected one of: {allowed}")
        return value


class WordExportRequest(ExportRequest):
    style: Literal['Classic'] = 'Classic'


class ThemeResponse(BaseModel):
    name: str
    body_bg: str
    body_color: str
    mermaid_theme: str
    css: str


class ThemesResponse(BaseModel):
    themes: list[ThemeResponse]
    default_theme: str = "Light"
