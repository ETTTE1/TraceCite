from jinja2 import PackageLoader, StrictUndefined
from jinja2.sandbox import ImmutableSandboxedEnvironment


# 引文审读只接收原文，外部工具由检索阶段调用。
CITATION_TOOLS: tuple = ()
CITATION_TEMPLATES = ("citation_system", "citation_batch")
LIBRARY_TEMPLATES = ("credentials_instructions", "credentials_candidates", "review_chat", "review_responses")
_FILES = {
    name: f"{name}.txt.jinja"
    for name in (*CITATION_TEMPLATES, *LIBRARY_TEMPLATES, "evaluation")
}
_ENV = ImmutableSandboxedEnvironment(
    loader=PackageLoader("scholar_agent", "prompts"),
    undefined=StrictUndefined,
    autoescape=False,
    trim_blocks=True,
)


def render_prompt(name: str, **values: str | bool) -> str:
    # 模板名来自固定清单，论文原文和外部资料仅作为变量传入一次。
    return _ENV.get_template(_FILES[name]).render(**values)


def prompt_files(*names: str) -> tuple[str, ...]:
    return ("prompts/__init__.py", *(f"prompts/{_FILES[name]}" for name in names))
