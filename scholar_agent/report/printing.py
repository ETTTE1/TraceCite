import re
from io import BytesIO
from pathlib import Path
from threading import BoundedSemaphore

from playwright.sync_api import sync_playwright
from pypdf import PdfReader

from scholar_agent.config import Settings
from scholar_agent.models import InvestigationResult
from scholar_agent.report.assessment import assessment
from scholar_agent.report.exporter import render_html
from scholar_agent.verify import verify_export


_printers = BoundedSemaphore(2)


def check_pdf(data: bytes, result: InvestigationResult) -> int:
    pdf = PdfReader(BytesIO(data))
    if not pdf.pages:
        raise ValueError("未生成可阅读的报告页面")
    pages = []
    for number, page in enumerate(pdf.pages, 1):
        if abs(float(page.mediabox.width) - 595) > 2 or abs(float(page.mediabox.height) - 842) > 2:
            raise ValueError(f"第 {number} 页的尺寸与 A4 不符")
        content = re.sub(r"\s+", "", page.extract_text())
        if not content:
            raise ValueError(f"第 {number} 页未提取到文字")
        pages.append(content)
    text = "".join(pages)
    if not re.search(r"[\u4e00-\u9fff]{4}", text):
        raise ValueError("未找到可提取的中文内容，请检查中文字体")
    missing = [row.evidence_id for row in result.evidence_records if row.evidence_id not in text]
    if missing:
        raise ValueError("打印版缺少证据编号 " + "、".join(missing))
    return len(pages)


def print_pdf(html: str, settings: Settings, result: InvestigationResult) -> bytes:
    if settings.report_browser not in {"chromium", "chrome", "msedge"}:
        raise ValueError("REPORT_BROWSER 需要指定 chromium、chrome 或 msedge")
    with _printers, sync_playwright() as engine:
        browser = engine.chromium.launch(channel=settings.report_browser, headless=True)
        try:
            page = browser.new_page(offline=True, locale="zh-CN", service_workers="block")
            failures = []
            page.on("pageerror", lambda exc: failures.append(str(exc)))
            page.emulate_media(media="print", reduced_motion="reduce")
            page.set_content(html, wait_until="load")
            page.evaluate("document.fonts.ready.then(() => true)")
            data = page.pdf(format="A4", print_background=True, prefer_css_page_size=True,
                            tagged=True, outline=True)
            if failures:
                raise ValueError(f"报告脚本运行失败，{failures[0]}")
        finally:
            browser.close()
    check_pdf(data, result)
    return data


def publish_report(directory: Path, settings: Settings) -> Path:
    result = verify_export(directory)
    html = render_html(result, assessment(directory, result))
    data = print_pdf(html, settings, result)
    (directory / "report.html").write_text(html, encoding="utf-8")
    pdf = directory / "report.pdf"
    pdf.write_bytes(data)
    return pdf
