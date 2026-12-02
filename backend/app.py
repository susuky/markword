from __future__ import annotations

import base64
import hashlib
import html
import json
from io import BytesIO
import os
import re
import shutil
import tempfile
import time

from bs4 import BeautifulSoup, NavigableString
from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.opc.constants import RELATIONSHIP_TYPE as RT
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Inches, Mm, Pt, RGBColor
# Gradio is a legacy-only dependency.  Keep it lazy so importing the FastAPI
# backend never pays Gradio's large startup cost when an old environment still
# happens to have the package installed.
gr = None
from markdown_it import MarkdownIt
from weasyprint import HTML, URLFetcher
from weasyprint.urls import FatalURLFetchingError

from backend.mermaid_renderer import MERMAID_BUNDLE
from backend.themes import THEMES, Theme
from backend.export_styles import EXPORT_STYLES, page_settings_css
from backend.export_markdown import render_export_body
from backend.export_html import html_export_filename, prepare_html_document, rasterize_word_svgs, word_blocks

EXPORT_DIR = os.path.abspath(
    os.getenv(
        'MARKWORD_EXPORT_DIR',
        os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'exports'),
    )
)
os.makedirs(EXPORT_DIR, exist_ok=True)


def _cleanup_old_exports(max_age_seconds: int = 600) -> None:
    '''
    Clean up temporary export files and directories older than max_age_seconds.

    Args:
        max_age_seconds: Age threshold in seconds (default: 600s / 10 minutes).
    '''
    try:
        now = time.time()
        if not os.path.exists(EXPORT_DIR):
            return
        for item in os.listdir(EXPORT_DIR):
            item_path = os.path.join(EXPORT_DIR, item)
            try:
                if now - os.path.getmtime(item_path) > max_age_seconds:
                    if os.path.isdir(item_path):
                        shutil.rmtree(item_path, ignore_errors=True)
                    else:
                        os.remove(item_path)
            except Exception:
                pass
    except Exception:
        pass


# ---------------------------------------------------------------------------
# Word count logic
# ---------------------------------------------------------------------------

def analyze_text(text: str) -> tuple[int, int, int, int, int, int, int]:
    '''
    Analyze input text and calculate character and word count metrics.

    Args:
        text: The input string pasted or typed by the user.

    Returns:
        A tuple containing:
            - total_chars: Total length including spaces and newlines.
            - chars_no_spaces: Total characters excluding whitespace.
            - cjk_count: Count of CJK Chinese ideographs.
            - cjk_punct_count: Count of Chinese full-width punctuation.
            - english_words: Count of English words.
            - digit_count: Count of numeric digits.
            - line_count: Count of lines.
    '''
    if not text:
        return 0, 0, 0, 0, 0, 0, 0

    total_chars = len(text)
    chars_no_spaces = len(re.sub(r'\s+', '', text))

    # CJK Chinese Character matching
    cjk_pattern = re.compile(r'[\u4e00-\u9fff\u3400-\u4dbf\U00020000-\U0002a6df]')
    cjk_count = len(cjk_pattern.findall(text))

    # CJK / Full-width Punctuation matching
    cjk_punct_pattern = re.compile(r'[\u3000-\u303f\uff00-\uffef]')
    cjk_punct_count = len(cjk_punct_pattern.findall(text))

    # English word matching
    english_pattern = re.compile(r'\b[a-zA-Z]+(?:-[a-zA-Z]+)?\b')
    english_words = len(english_pattern.findall(text))

    # Digit matching
    digit_pattern = re.compile(r'\d')
    digit_count = len(digit_pattern.findall(text))

    # Line counting
    line_count = len(text.splitlines()) if text else 0

    return (
        total_chars,
        chars_no_spaces,
        cjk_count,
        cjk_punct_count,
        english_words,
        digit_count,
        line_count,
    )


def clear_input() -> tuple[str, int, int, int, int, int, int, int]:
    '''
    Reset the input text and all statistics counters to initial state.

    Returns:
        A tuple with empty string and 0 for all metrics.
    '''
    return '', 0, 0, 0, 0, 0, 0, 0


# ---------------------------------------------------------------------------
# Markdown preview & Mermaid rendering logic
# ---------------------------------------------------------------------------

_MERMAID_BLOCK_RE = re.compile(
    r'```mermaid\s*\n(.*?)```',
    re.DOTALL,
)


def _get_export_filename(md_text: str, ext: str = 'pdf') -> str:
    '''
    Determine default export filename based on H1 header or MD5 content hash.

    Args:
        md_text: Raw markdown text string.
        ext: Target file extension without dot (e.g. 'pdf' or 'docx').

    Returns:
        Clean filename string including extension.
    '''
    h1_match = re.search(r'^\s*#\s+(.+)$', md_text, re.MULTILINE)
    if h1_match:
        raw_title = h1_match.group(1).strip()
        raw_title = re.sub(r'[*_`~]', '', raw_title)
        clean_title = re.sub(r'[\\/:*?"<>|\r\n\t]', '_', raw_title).strip(' ._')
        if clean_title:
            # Keep enough room for the extension and filesystem metadata while
            # preserving readable Unicode names in Content-Disposition.
            clean_title = clean_title[:120].encode('utf-8')[:239 - len(ext)].decode('utf-8', errors='ignore').rstrip(' ._')
            if clean_title:
                return f'{clean_title}.{ext}'

    text_hash = hashlib.md5(md_text.encode('utf-8')).hexdigest()[:8]
    return f'export_{text_hash}.{ext}'


def _sanitize_emojis_for_export(text: str) -> str:
    '''
    Replace color emojis with clean HTML / Unicode symbols for PDF export.

    Args:
        text: Markdown or HTML text containing color emojis.

    Returns:
        Sanitized text with standard web symbols.
    '''
    text = text.replace('✅', '<span class="chk">✓</span>')
    text = text.replace('❌', '<span class="crs">✗</span>')
    return text


def _replace_mermaid_blocks(md_text: str) -> tuple[str, bool]:
    '''
    Extract mermaid code blocks and replace them with <div class="mermaid">
    placeholders for client-side rendering in browser preview.

    Args:
        md_text: Raw markdown string.

    Returns:
        Tuple of (modified markdown text, whether mermaid blocks were found).
    '''
    has_mermaid = bool(_MERMAID_BLOCK_RE.search(md_text))

    def _replacer(match: re.Match) -> str:
        code = match.group(1).strip()
        return f'<div class="mermaid">\n{html.escape(code)}\n</div>'

    return _MERMAID_BLOCK_RE.sub(_replacer, md_text), has_mermaid


def _annotate_html_lines(md_text: str, body_html: str) -> str:
    '''
    Annotate top-level HTML element blocks with data-line attributes corresponding
    to line numbers in the original Markdown source text.

    Builds a precise block map by walking through the markdown source line by
    line, tracking multi-line constructs (code blocks, tables, blockquotes,
    lists) so each top-level HTML element gets the correct start line and
    end line annotations for accurate scroll synchronisation.

    Args:
        md_text: Raw markdown text string.
        body_html: Rendered HTML body string.

    Returns:
        HTML string with data-line / data-end-line attributes on top-level
        element nodes.
    '''
    if not md_text or not body_html:
        return body_html

def _annotate_html_lines(md_text: str, body_html: str) -> str:
    '''
    Render markdown using markdown-it-py (VSCode's exact engine) with AST token
    data-line attribute injection for 100% accurate source line mapping.

    Args:
        md_text: Raw markdown text string.
        body_html: Existing body html (fallback).

    Returns:
        HTML string with data-line attributes on opening tags.
    '''
    if not md_text:
        return body_html

    try:
        md_parser = MarkdownIt('commonmark').enable('table')

        def inject_line_numbers(state):
            for token in state.tokens:
                if token.map and token.nesting >= 0:
                    token.attrSet('data-line', str(token.map[0] + 1))
                    token.attrSet('data-end-line', str(token.map[1]))

        md_parser.core.ruler.push('inject_line_numbers', inject_line_numbers)
        return md_parser.render(md_text)
    except Exception:
        return body_html



def _build_html_page(body_html: str, theme: Theme, has_mermaid: bool = False) -> str:
    '''
    Wrap rendered HTML body in a full HTML document with CSS styling
    and optional Mermaid.js script.

    Args:
        body_html: The rendered HTML content.
        theme: Selected Theme instance.
        has_mermaid: Whether to include mermaid.js script tag.

    Returns:
        Complete HTML document string.
    '''
    mermaid_script = ''
    if has_mermaid:
        bundle = MERMAID_BUNDLE.read_text(encoding='utf-8').replace('</script', '<\\/script')
        config = json.dumps({'startOnLoad': True, 'securityLevel': 'strict', 'theme': theme.mermaid_theme})
        mermaid_script = (
            f'<script>{bundle}</script>\n'
            f'<script>mermaid.initialize({config});</script>'
        )

    scroll_script = '''
<script>
(function() {
    /* ---- helpers ---- */
    function getLineElements() {
        var els = document.querySelectorAll('[data-line]');
        var result = [];
        for (var i = 0; i < els.length; i++) {
            var line = parseInt(els[i].getAttribute('data-line'), 10);
            if (!isNaN(line)) {
                result.push({ element: els[i], line: line });
            }
        }
        return result;
    }

    /* Compute the Y offset for a fractional source line using linear
       interpolation between the two nearest data-line elements
       (VSCode scroll-sync style). */
    function getOffsetForLine(targetLine, lineEls) {
        if (!lineEls.length) return 0;
        if (targetLine <= lineEls[0].line) return lineEls[0].element.offsetTop;
        if (targetLine >= lineEls[lineEls.length - 1].line) {
            return lineEls[lineEls.length - 1].element.offsetTop;
        }
        var prev = lineEls[0];
        for (var i = 1; i < lineEls.length; i++) {
            if (lineEls[i].line >= targetLine) {
                var next = lineEls[i];
                if (next.line === prev.line) return prev.element.offsetTop;
                var frac = (targetLine - prev.line) / (next.line - prev.line);
                var prevY = prev.element.offsetTop;
                var nextY = next.element.offsetTop;
                return prevY + frac * (nextY - prevY);
            }
            prev = lineEls[i];
        }
        return prev.element.offsetTop;
    }

    /* Compute the fractional source line that corresponds to the current
       scroll position (inverse of getOffsetForLine). */
    function getLineForOffset(scrollY, lineEls) {
        if (!lineEls.length) return 1;
        var prev = lineEls[0];
        for (var i = 1; i < lineEls.length; i++) {
            var elTop = lineEls[i].element.offsetTop;
            if (elTop > scrollY) {
                var prevTop = prev.element.offsetTop;
                if (elTop === prevTop) return prev.line;
                var frac = (scrollY - prevTop) / (elTop - prevTop);
                return prev.line + frac * (lineEls[i].line - prev.line);
            }
            prev = lineEls[i];
        }
        return prev.line;
    }

    /* ---- restore saved position ---- */
    var savedY = sessionStorage.getItem('markword_iframe_scroll_y');
    if (savedY !== null) {
        var restoreY = parseFloat(savedY);
        if (!isNaN(restoreY)) {
            window.scrollTo({ top: restoreY, behavior: 'instant' });
        }
    }

    /* ---- report scroll to parent (iframe -> textarea) ---- */
    var isSyncingFromParent = false;
    var scrollReportTimer = null;

    window.addEventListener('scroll', function() {
        sessionStorage.setItem('markword_iframe_scroll_y', window.scrollY.toString());
        if (isSyncingFromParent) return;

        if (scrollReportTimer) cancelAnimationFrame(scrollReportTimer);
        scrollReportTimer = requestAnimationFrame(function() {
            var lineEls = getLineElements();
            var fracLine = getLineForOffset(window.scrollY, lineEls);
            try {
                window.parent.postMessage({ type: 'PREVIEW_SCROLLED', line: fracLine }, '*');
            } catch (e) {}
            scrollReportTimer = null;
        });
    });

    /* ---- receive scroll command from parent (textarea -> iframe) ---- */
    window.addEventListener('message', function(event) {
        if (!event.data) return;
        if (event.data.type === 'SCROLL_TO_LINE') {
            isSyncingFromParent = true;
            var lineEls = getLineElements();
            var targetY = Math.max(0, getOffsetForLine(event.data.line, lineEls));
            sessionStorage.setItem('markword_iframe_scroll_y', targetY.toString());
            window.scrollTo({ top: targetY, behavior: 'instant' });
            setTimeout(function() { isSyncingFromParent = false; }, 120);
        }
    });
})();
</script>
'''

    return (
        f'<!DOCTYPE html>\n<html lang="zh-Hant">\n<head>\n'
        f'<meta charset="UTF-8">\n'
        f'<style>{theme.css}</style>\n'
        f'{mermaid_script}\n'
        f'</head>\n<body>\n{body_html}\n{scroll_script}\n</body>\n</html>'
    )


def render_preview(md_text: str, theme_name: str = 'Light') -> str:
    '''
    Convert markdown text to styled HTML for live preview using selected theme.

    Uses an iframe with srcdoc to ensure Mermaid.js scripts execute properly
    since Gradio strips script tags from gr.HTML components.

    Args:
        md_text: Raw markdown string.
        theme_name: Selected theme name ('Light', 'Dark', 'Nord', 'Dracula').

    Returns:
        An iframe HTML tag containing the rendered preview, or a placeholder
        message if input is empty.
    '''
    if not md_text or not md_text.strip():
        return (
            '<div style="color:#94a3b8;padding:2rem;text-align:center;'
            'font-size:1.1em;">請在左側輸入 Markdown 文字以預覽</div>'
        )

    theme = THEMES.get(theme_name, THEMES['Light'])
    processed, has_mermaid = _replace_mermaid_blocks(md_text)
    annotated_html = _annotate_html_lines(processed, '')
    full_html = _build_html_page(annotated_html, theme, has_mermaid)

    escaped = html.escape(full_html, quote=True)
    return (
        f'<iframe class="preview-iframe" srcdoc="{escaped}" '
        f'style="width:100%;border:1px solid #cbd5e1;'
        f'border-radius:8px;background:{theme.body_bg};" '
        f'sandbox="allow-scripts allow-same-origin">'
        f'</iframe>'
    )


# ---------------------------------------------------------------------------
# Export: PDF
# ---------------------------------------------------------------------------

def _render_md_to_html_for_export(md_text: str, theme: Theme, export_style: str = 'Classic', **page_settings) -> str:
    '''
    Convert markdown to a print-ready HTML document with rendered Mermaid diagrams.

    Args:
        md_text: Raw markdown string.
        theme: Selected Theme instance.

    Returns:
        Complete HTML string suitable for weasyprint PDF generation.
    '''
    body_html = _sanitize_emojis_for_export(render_export_body(md_text, theme))
    page = _build_html_page(body_html, theme, has_mermaid=False)
    style_css = EXPORT_STYLES.get(export_style, EXPORT_STYLES['Classic'])
    settings_css = page_settings_css(**page_settings)
    return page.replace('</head>', f'<style>{style_css} {settings_css} .math-block {{ text-align:center; }} .math-image {{ object-fit:contain; }} img {{ max-width:100%; }} </style></head>')


def export_pdf(md_text: str, theme_name: str = 'Light', export_style: str = 'Classic', *, page_size=None, margin_mm=None, font_size=None, source_format='markdown') -> str | None:
    '''
    Export markdown text to a PDF file styled with the selected theme.

    Args:
        md_text: Raw markdown string.
        theme_name: Selected theme name.

    Returns:
        Path to the generated PDF file, or None if input is empty.
    '''
    if not md_text or not md_text.strip():
        return None

    _cleanup_old_exports()
    theme = THEMES.get(theme_name, THEMES['Light'])
    options = {key: value for key, value in {'page_size': page_size, 'margin_mm': margin_mm, 'font_size': font_size}.items() if value is not None}
    if source_format == 'html':
        document = prepare_html_document(md_text, **options)
        filename = html_export_filename(document, 'pdf')
        html_str = str(document)
    else:
        filename = _get_export_filename(md_text, ext='pdf')
        html_str = _render_md_to_html_for_export(md_text, theme, export_style, **options)

    tmp_dir = tempfile.mkdtemp(dir=EXPORT_DIR, prefix='pdf_')
    out_path = os.path.join(tmp_dir, filename)
    fetcher = URLFetcher(allowed_protocols={'data'}, allow_redirects=False)
    resource_failed = False

    def fetch_embedded_resource(url):
        nonlocal resource_failed
        try:
            return fetcher(url)
        except Exception as exc:
            resource_failed = True
            raise FatalURLFetchingError('Resource unavailable for offline export') from exc

    try:
        HTML(string=html_str, url_fetcher=fetch_embedded_resource).write_pdf(out_path)
        # WeasyPrint catches even fatal errors while drawing nested SVGs. Do not
        # return a successful but incomplete PDF when that path rejected a URL.
        if resource_failed:
            raise FatalURLFetchingError('Resource unavailable for offline export')
    except (Exception, FatalURLFetchingError):
        shutil.rmtree(tmp_dir, ignore_errors=True)
        raise
    return out_path


# ---------------------------------------------------------------------------
# Export: Word (.docx)
# ---------------------------------------------------------------------------

def _set_cjk_font(run, font_name: str = 'Noto Sans CJK TC', size_pt: int = 11):
    '''
    Set font for a run supporting CJK characters.

    Args:
        run: The docx Run object.
        font_name: Font family name.
        size_pt: Font size in points.
    '''
    run.font.name = font_name
    run.font.size = Pt(size_pt)
    r = run._element
    rPr = r.get_or_add_rPr()
    rFonts = rPr.find(qn('w:rFonts'))
    if rFonts is None:
        rFonts = rPr.makeelement(qn('w:rFonts'), {})
        rPr.insert(0, rFonts)
    rFonts.set(qn('w:eastAsia'), font_name)


def _append_node_to_paragraph(
    p,
    node,
    theme: Theme,
    is_bold: bool = False,
    is_italic: bool = False,
    is_code: bool = False,
    code_class: str = '',
) -> None:
    '''
    Recursively parse HTML DOM nodes and append formatted runs to a Word paragraph.

    Applies syntax token colors to Pygments highlighted code blocks.

    Args:
        p: Word paragraph object.
        node: BeautifulSoup HTML node.
        theme: Selected Theme instance.
        is_bold: Whether current context is bold text.
        is_italic: Whether current context is italic text.
        is_code: Whether current context is code text.
        code_class: Pygments span class for code syntax highlighting.
    '''
    if isinstance(node, NavigableString):
        text = str(node)
        if text:
            run = p.add_run(text)
            _set_cjk_font(
                run,
                font_name='Noto Sans Mono CJK TC' if is_code else 'Noto Sans CJK TC',
                size_pt=9.5 if is_code else 11,
            )
            run.bold = is_bold
            run.italic = is_italic

            # Apply syntax highlighting colors in code blocks
            if is_code:
                if code_class in ('k', 'kn', 'kr', 'kd'):
                    run.font.color.rgb = RGBColor(0xd7, 0x3a, 0x49)  # Keyword - Red/Pink
                    run.bold = True
                elif code_class in ('s', 's1', 's2', 'sd'):
                    run.font.color.rgb = RGBColor(0x03, 0x2f, 0x62)  # String - Dark Blue/Green
                elif code_class in ('c', 'c1', 'cm', 'ch'):
                    run.font.color.rgb = RGBColor(0x6a, 0x73, 0x7d)  # Comment - Gray
                    run.italic = True
                elif code_class in ('nf', 'fm'):
                    run.font.color.rgb = RGBColor(0x6f, 0x42, 0xc1)  # Function - Purple
                    run.bold = True
                elif code_class in ('mi', 'mf', 'mh'):
                    run.font.color.rgb = RGBColor(0x00, 0x5c, 0x9e)  # Number - Blue
                else:
                    run.font.color.rgb = theme.docx_colors.code_text
            else:
                if '✓' in text:
                    run.font.color.rgb = RGBColor(0x10, 0xb9, 0x81)
                    run.bold = True
                elif '✗' in text:
                    run.font.color.rgb = RGBColor(0xef, 0x44, 0x44)
                    run.bold = True

        return

    tag = node.name.lower() if node.name else ''
    if tag == 'br':
        p.add_run().add_break()
        return
    if tag == 'img':
        # render_export_body has validated/normalized every user image; Mermaid
        # and KaTeX images are produced locally after that validation boundary.
        data = base64.b64decode(node['src'].split(',', 1)[1], validate=True)
        run = p.add_run()
        section = p.part.document.sections[0]
        max_width = min(396, section.page_width.pt - section.left_margin.pt - section.right_margin.pt)
        if 'math-image' in node.get('class', []):
            width = min(float(node['width']) * .75, max_width)
            picture = run.add_picture(BytesIO(data), width=Pt(width))
            descent = float(node.get('data-descent', '0')) * .75
            if descent:
                position = OxmlElement('w:position')
                position.set(qn('w:val'), str(-round(descent * 2)))
                run._r.get_or_add_rPr().append(position)
        else:
            from PIL import Image
            with Image.open(BytesIO(data)) as image:
                picture = run.add_picture(BytesIO(data), width=Pt(min(image.width * .75, max_width)))
        picture._inline.docPr.set('descr', node.get('alt', ''))
        return
    if tag == 'a' and node.get('href', '').startswith(('https://', 'http://', 'mailto:')):
        hyperlink = OxmlElement('w:hyperlink')
        hyperlink.set(qn('r:id'), p.part.relate_to(node['href'], RT.HYPERLINK, is_external=True))
        first_run = len(p.runs)
        for child in node.children:
            _append_node_to_paragraph(p, child, theme, is_bold, is_italic, is_code, code_class)
        for run in p.runs[first_run:]:
            run.font.color.rgb = theme.docx_colors.link
            run.font.underline = True
            hyperlink.append(run._r)
        p._p.append(hyperlink)
        return
    if tag == 'sup':
        first_run = len(p.runs)
        for child in node.children:
            _append_node_to_paragraph(p, child, theme, is_bold, is_italic, is_code, code_class)
        for run in p.runs[first_run:]:
            run.font.superscript = True
        return
    child_bold = is_bold or tag in ('strong', 'b')
    child_italic = is_italic or tag in ('em', 'i')
    child_code = is_code or tag in ('code', 'kbd', 'samp')
    child_class = node.get('class', [''])[0] if node.name else ''

    for child in node.children:
        _append_node_to_paragraph(
            p,
            child,
            theme,
            is_bold=child_bold,
            is_italic=child_italic,
            is_code=child_code,
            code_class=child_class or code_class,
        )
    if tag == 'a':
        href = node.get('href', '')
        if href and not href.startswith('#') and href != node.get_text():
            # Unsupported/relative links stay inspectable text, never an
            # external Word relationship that can open local files or scripts.
            run = p.add_run(f' ({href})')
            _set_cjk_font(run)


def export_word(md_text: str, theme_name: str = 'Light', export_style: str = 'Classic', *, page_size=None, margin_mm=None, font_size=None, source_format='markdown') -> str | None:
    '''
    Export markdown text to a Word (.docx) file styled with the selected theme.

    Converts Markdown to HTML DOM elements and maps them into Word document
    structures (headings, formatted text runs, lists, tables, blockquotes,
    Pygments code blocks, and embedded Mermaid diagram PNGs).

    Args:
        md_text: Raw markdown string.
        theme_name: Selected theme name.

    Returns:
        Path to the generated .docx file, or None if input is empty.
    '''
    if export_style != 'Classic':
        raise ValueError('Word supports only the Classic layout')
    page_settings_css(page_size, margin_mm, font_size)
    if not md_text or not md_text.strip():
        return None

    _cleanup_old_exports()
    theme = THEMES.get(theme_name, THEMES['Light'])
    doc = Document()
    section = doc.sections[0]
    if page_size is not None:
        width, height = (210, 297) if page_size == 'A4' else (215.9, 279.4)
        section.page_width, section.page_height = Mm(width), Mm(height)
    if margin_mm is not None:
        section.top_margin = section.bottom_margin = section.left_margin = section.right_margin = Mm(margin_mm)

    # Set default font for the document
    style = doc.styles['Normal']
    font = style.font
    font.name = 'Noto Sans CJK TC'
    font.size = Pt(font_size * .75 if font_size is not None else 11)
    rPr = style.element.get_or_add_rPr()
    rFonts = rPr.find(qn('w:rFonts'))
    if rFonts is None:
        rFonts = rPr.makeelement(qn('w:rFonts'), {})
        rPr.insert(0, rFonts)
    rFonts.set(qn('w:eastAsia'), 'Noto Sans CJK TC')

    if source_format == 'html':
        soup = prepare_html_document(md_text, page_size=page_size, margin_mm=margin_mm, font_size=font_size)
        rasterize_word_svgs(soup)
        filename = html_export_filename(soup, 'docx')
    else:
        filename = _get_export_filename(md_text, ext='docx')
        body_html = render_export_body(md_text, theme, math_color=f'#{theme.docx_colors.body}').replace('✅', '✓').replace('❌', '✗')
        soup = BeautifulSoup(body_html, 'html.parser')
    # Python Markdown emits endnotes in a wrapper; keep their numbered content
    # as ordinary Word blocks rather than dropping the wrapper's children.
    for footnotes in soup.select('div.footnote'):
        footnotes.unwrap()

    def append_list(element, depth=0):
        # Give each list its own numbering instance, including ordered starts.
        numbering = doc.part.numbering_part.element
        num_id = max([int(n.get(qn('w:numId'))) for n in numbering.findall(qn('w:num'))] + [0]) + 1
        abstract_id = max([int(n.get(qn('w:abstractNumId'))) for n in numbering.findall(qn('w:abstractNum'))] + [0]) + 1
        abstract = OxmlElement('w:abstractNum')
        abstract.set(qn('w:abstractNumId'), str(abstract_id))
        level_index = min(depth, 8)
        level = OxmlElement('w:lvl')
        level.set(qn('w:ilvl'), str(level_index))
        start = element.get('start', '1')
        for tag, value in [('start', str(start) if str(start).isdigit() else '1'),
                           ('numFmt', 'decimal' if element.name == 'ol' else 'bullet'),
                           ('lvlText', f'%{level_index + 1}.' if element.name == 'ol' else '•')]:
            child = OxmlElement(f'w:{tag}')
            child.set(qn('w:val'), value)
            level.append(child)
        abstract.append(level)
        numbering.insert(0, abstract)
        num = OxmlElement('w:num')
        num.set(qn('w:numId'), str(num_id))
        reference = OxmlElement('w:abstractNumId')
        reference.set(qn('w:val'), str(abstract_id))
        num.append(reference)
        numbering.append(num)
        for item in element.find_all('li', recursive=False):
            paragraph = doc.add_paragraph()
            paragraph.paragraph_format.left_indent = Inches(0.25 * (depth + 1))
            paragraph.paragraph_format.first_line_indent = Inches(-0.18)
            properties = paragraph._p.get_or_add_pPr().get_or_add_numPr()
            properties.get_or_add_ilvl().val = level_index
            properties.get_or_add_numId().val = num_id
            for child in item.children:
                if child.name in ('ul', 'ol'):
                    append_list(child, depth + 1)
                    paragraph = None
                elif isinstance(child, NavigableString) and not str(child).strip() and (paragraph is None or not paragraph.text):
                    continue
                else:
                    if paragraph is None:
                        paragraph = doc.add_paragraph()
                        paragraph.paragraph_format.left_indent = Inches(0.25 * (depth + 1))
                    elif child.name == 'p' and paragraph.text:
                        paragraph.add_run().add_break()
                    _append_node_to_paragraph(paragraph, child, theme)

    for element in word_blocks(soup.body or soup):
        if isinstance(element, NavigableString):
            text = str(element).strip()
            if text:
                p = doc.add_paragraph()
                run = p.add_run(text)
                _set_cjk_font(run)
            continue

        tag = element.name.lower() if element.name else ''

        # Headings (h1 - h6)
        if tag in ('h1', 'h2', 'h3', 'h4', 'h5', 'h6'):
            level = int(tag[1])
            h = doc.add_heading(level=min(level, 9))
            for child in element.children:
                _append_node_to_paragraph(h, child, theme)

            # Apply theme color to headings
            h_color = theme.docx_colors.h1 if level == 1 else (
                theme.docx_colors.h2 if level == 2 else theme.docx_colors.h3
            )
            for run in h.runs:
                _set_cjk_font(run, size_pt=max(18 - level * 2, 11))
                run.font.color.rgb = h_color
            continue

        # Paragraph
        if tag == 'p':
            p = doc.add_paragraph()
            if set(element.get('class', [])) & {'mermaid-img', 'math-block'}:
                p.alignment = WD_ALIGN_PARAGRAPH.CENTER
            for child in element.children:
                _append_node_to_paragraph(p, child, theme)
            continue

        if tag == 'img':
            _append_node_to_paragraph(doc.add_paragraph(), element, theme)
            continue

        # Lists (ul / ol)
        if tag in ('ul', 'ol'):
            append_list(element)
            continue

        # Blockquote
        if tag == 'blockquote':
            p = doc.add_paragraph()
            p.paragraph_format.left_indent = Inches(0.25)
            p.add_run('│ ')
            for child in element.children:
                _append_node_to_paragraph(p, child, theme, is_italic=True)
            for run in p.runs:
                run.font.color.rgb = theme.docx_colors.quote
            continue

        # Code block (pre / codehilite)
        if tag in ('pre', 'div') and 'codehilite' in element.get('class', []):
            code_pre = element.find('pre') or element
            p = doc.add_paragraph()
            for child in code_pre.children:
                _append_node_to_paragraph(p, child, theme, is_code=True)

            pPr = p._element.get_or_add_pPr()
            shd = OxmlElement('w:shd')
            shd.set(qn('w:fill'), theme.docx_colors.code_block_bg)
            shd.set(qn('w:val'), 'clear')
            pPr.append(shd)
            continue

        if tag == 'pre':
            code_text = element.get_text()
            p = doc.add_paragraph()
            run = p.add_run(code_text)
            _set_cjk_font(run, font_name='Noto Sans Mono CJK TC', size_pt=9.5)
            run.font.color.rgb = theme.docx_colors.body
            pPr = p._element.get_or_add_pPr()
            shd = OxmlElement('w:shd')
            shd.set(qn('w:fill'), theme.docx_colors.code_block_bg)
            shd.set(qn('w:val'), 'clear')
            pPr.append(shd)
            continue

        # Table
        if tag == 'table':
            rows = element.find_all('tr')
            if rows:
                num_cols = max(len(r.find_all(['th', 'td'])) for r in rows)
                table = doc.add_table(rows=len(rows), cols=num_cols)
                table.style = 'Table Grid'
                for ri, tr in enumerate(rows):
                    cells = tr.find_all(['th', 'td'])
                    for ci, cell_el in enumerate(cells):
                        if ci < num_cols:
                            cell = table.cell(ri, ci)
                            cell.text = ''
                            p = cell.paragraphs[0]
                            alignment = re.search(r'text-align:\s*(left|center|right)', cell_el.get('style', ''))
                            if alignment:
                                p.alignment = {
                                    'left': WD_ALIGN_PARAGRAPH.LEFT,
                                    'center': WD_ALIGN_PARAGRAPH.CENTER,
                                    'right': WD_ALIGN_PARAGRAPH.RIGHT,
                                }[alignment.group(1)]
                            for child in cell_el.children:
                                _append_node_to_paragraph(p, child, theme, is_bold=(ri == 0))
                            for run in p.runs:
                                _set_cjk_font(run, size_pt=10)

                            if ri == 0:
                                tcPr = cell._element.get_or_add_tcPr()
                                shd = OxmlElement('w:shd')
                                shd.set(qn('w:fill'), theme.docx_colors.table_header_bg)
                                shd.set(qn('w:val'), 'clear')
                                tcPr.append(shd)
            continue

        # Horizontal rule
        if tag == 'hr':
            p = doc.add_paragraph()
            borders = OxmlElement('w:pBdr')
            line = OxmlElement('w:bottom')
            for name, value in [('val', 'single'), ('sz', '6'), ('color', str(theme.docx_colors.body))]:
                line.set(qn(f'w:{name}'), value)
            borders.append(line)
            p._p.get_or_add_pPr().append(borders)
            continue

    if font_size is not None:
        # Scale explicit runs too, including hyperlinks and table cells. Keep
        # headings and code proportional to the selected body font size.
        scale = font_size * .75 / 11
        for size in doc.element.iter(qn('w:sz')):
            size.set(qn('w:val'), str(round(int(size.get(qn('w:val'))) * scale)))
    tmp_dir = tempfile.mkdtemp(dir=EXPORT_DIR, prefix='word_')
    out_path = os.path.join(tmp_dir, filename)
    try:
        doc.save(out_path)
    except Exception:
        shutil.rmtree(tmp_dir, ignore_errors=True)
        raise
    return out_path


# ---------------------------------------------------------------------------
# Gradio UI
# ---------------------------------------------------------------------------

_SAMPLE_MD = '''# Markdown 預覽範例

這是一個 **Markdown 預覽器**，支援 *中文* 與各種格式。

## 功能列表

- ✅ 標題 (h1 ~ h6)
- ✅ **粗體**、*斜體*、`行內程式碼`
- ✅ 清單 (有序 / 無序)
- ✅ 表格
- ✅ 引言區塊
- ✅ 程式碼區塊 (含語法高亮)
- ✅ Mermaid 流程圖

## 表格範例

| 功能 | 狀態 | 備註 |
|------|------|------|
| 中文支援 | ✅ | 完整 CJK 支援 |
| Mermaid | ✅ | 流程圖、序列圖等 |
| 匯出 PDF | ✅ | 支援中文字型 & 主題配色 |
| 匯出 Word | ✅ | .docx 格式 & 語法高亮 |

## 程式碼區塊 (Python)

```python
def hello_world(name: str) -> str:
    # 這是註解說明
    greeting = f'你好，{name}！'
    print(greeting)
    return greeting

hello_world('使用者')
```

> 這是一段引言，支援中文排版與主題配色。

## Mermaid 流程圖

```mermaid
graph TD
    A[開始] --> B{是否有資料?}
    B -->|有| C[處理資料]
    B -->|無| D[等待輸入]
    C --> E[輸出結果]
    D --> B
```

---

*感謝使用本工具！*
'''

_GRADIO_CUSTOM_CSS = '''
.gradio-container {
    max-width: 100% !important;
}
.tabs > .tab-content {
    width: 100% !important;
}
.tabitem {
    width: 100% !important;
}
div[data-testid="html"], .gradio-html {
    background: transparent !important;
    border: none !important;
    padding: 0 !important;
    box-shadow: none !important;
    height: 100% !important;
    display: flex !important;
    flex-direction: column !important;
}
:root {
    --markdown-workspace-height: calc(100vh - 260px);
}

/* 左邊真正可輸入的 textarea */
.markdown-editor textarea {
    height: var(--markdown-workspace-height) !important;
    min-height: var(--markdown-workspace-height) !important;
    max-height: var(--markdown-workspace-height) !important;
    overflow-y: auto !important;
    resize: none !important;
}

/* 右邊真正顯示內容的 iframe */
.preview-iframe {
    width: 100% !important;
    height: var(--markdown-workspace-height) !important;
    min-height: var(--markdown-workspace-height) !important;
    border: 1px solid #cbd5e1;
    border-radius: 8px;
    display: block !important;
}

'''

_DOWNLOAD_JS = '''
(url) => {
    if (url) {
        const rawName = url.split('/').pop();
        const filename = decodeURIComponent(rawName);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
    }
}
'''

_SYNC_SCROLL_JS = '''
() => {
    let attempts = 0;
    function setupSyncScroll() {
        try {
            const textareas = document.querySelectorAll('textarea');
            let mdTextarea = null;
            for (const ta of textareas) {
                if (ta.placeholder && ta.placeholder.includes('Markdown')) {
                    mdTextarea = ta;
                    break;
                }
            }
            if (!mdTextarea && textareas.length > 1) {
                mdTextarea = textareas[1];
            }
            if (!mdTextarea && textareas.length > 0) {
                mdTextarea = textareas[0];
            }

            const iframe = document.querySelector('.preview-iframe');

            if (!mdTextarea || !iframe) {
                attempts++;
                if (attempts < 30) {
                    setTimeout(setupSyncScroll, 300);
                }
                return;
            }

            /* ---- state guards ---- */
            let isSyncingFromIframe = false;
            let isSyncingFromTextarea = false;
            let textareaGuardTimer = null;
            let iframeGuardTimer = null;
            let scrollFromTextareaTimer = null;

            /* ---- textarea helpers ---- */
            function getTextareaLineHeight() {
                const style = window.getComputedStyle(mdTextarea);
                let lh = parseFloat(style.lineHeight);
                if (isNaN(lh) || lh <= 0) {
                    const fs = parseFloat(style.fontSize) || 14;
                    lh = fs * 1.4;
                }
                return lh;
            }

            function textareaScrollToLine() {
                const scrollMax = mdTextarea.scrollHeight - mdTextarea.clientHeight;
                if (scrollMax <= 0) return 1;

                const totalLines = mdTextarea.value.split('\\n').length;
                if (mdTextarea.scrollTop >= scrollMax - 5) {
                    return totalLines;
                }

                const lh = getTextareaLineHeight();
                const topLine = 1 + (mdTextarea.scrollTop / lh);
                return Math.min(totalLines, Math.max(1, topLine));
            }

            function lineToTextareaScroll(fracLine) {
                const scrollMax = mdTextarea.scrollHeight - mdTextarea.clientHeight;
                if (scrollMax <= 0) return 0;

                const totalLines = mdTextarea.value.split('\\n').length;
                if (fracLine >= totalLines) {
                    return scrollMax;
                }

                const lh = getTextareaLineHeight();
                const targetY = (fracLine - 1) * lh;
                return Math.min(scrollMax, Math.max(0, targetY));
            }

            /* ---- textarea -> iframe ---- */
            function sendScrollToIframe() {
                if (isSyncingFromIframe) return;
                isSyncingFromTextarea = true;

                if (scrollFromTextareaTimer) cancelAnimationFrame(scrollFromTextareaTimer);
                scrollFromTextareaTimer = requestAnimationFrame(() => {
                    try {
                        const fracLine = textareaScrollToLine();
                        if (iframe && iframe.contentWindow) {
                            iframe.contentWindow.postMessage({
                                type: 'SCROLL_TO_LINE',
                                line: fracLine
                            }, '*');
                        }
                    } catch (e) {}
                    scrollFromTextareaTimer = null;
                });

                if (textareaGuardTimer) clearTimeout(textareaGuardTimer);
                textareaGuardTimer = setTimeout(() => {
                    isSyncingFromTextarea = false;
                }, 150);
            }

            mdTextarea.addEventListener('scroll', sendScrollToIframe, { passive: true });
            mdTextarea.addEventListener('keyup', sendScrollToIframe, { passive: true });
            mdTextarea.addEventListener('click', sendScrollToIframe, { passive: true });

            /* ---- iframe -> textarea ---- */
            window.addEventListener('message', (event) => {
                if (event.data && event.data.type === 'PREVIEW_SCROLLED') {
                    if (isSyncingFromTextarea) return;
                    isSyncingFromIframe = true;

                    try {
                        const fracLine = event.data.line;
                        mdTextarea.scrollTop = lineToTextareaScroll(fracLine);
                    } catch (e) {}

                    if (iframeGuardTimer) clearTimeout(iframeGuardTimer);
                    iframeGuardTimer = setTimeout(() => {
                        isSyncingFromIframe = false;
                    }, 150);
                }
            });

            /* ---- re-attach on iframe reload (content change) ---- */
            const observer = new MutationObserver(() => {
                const newIframe = document.querySelector('.preview-iframe');
                if (newIframe && newIframe !== iframe) {
                    attempts = 0;
                    setTimeout(setupSyncScroll, 300);
                }
            });
            const previewCol = iframe.closest('.column, [class*="col"]') || iframe.parentElement;
            if (previewCol) {
                observer.observe(previewCol, { childList: true, subtree: true });
            }
        } catch (e) {
            console.error('setupSyncScroll error:', e);
        }
    }

    setTimeout(setupSyncScroll, 500);
}
'''


def create_app() -> gr.Blocks:
    '''
    Construct the Gradio UI blocks application with tabs for word counting
    and markdown preview with theme switching and export capabilities.

    Returns:
        gr.Blocks instance with two tabs: word count and markdown preview.
    '''
    global gr
    if gr is None:
        try:
            import gradio as gradio_module
        except ImportError as exc:
            raise RuntimeError(
                'The legacy Gradio UI is not installed. Run backend.main:app instead.'
            ) from exc
        gr = gradio_module

    theme = gr.themes.Soft(
        primary_hue='indigo',
        secondary_hue='slate',
    )

    with gr.Blocks(
        theme=theme,
        title='文字工具箱 - 字數統計 & Markdown 預覽',
        css=_GRADIO_CUSTOM_CSS,
    ) as demo:
        demo.load(
            fn=lambda: None,
            inputs=[],
            outputs=[],
            js=_SYNC_SCROLL_JS,
            show_progress='hidden',
        )

        gr.Markdown(
            '''
            # 📝 文字工具箱
            字數統計 · Markdown 即時預覽 · 匯出 PDF / Word
            '''
        )

        with gr.Tabs():
            # =============== Tab 1: Word Count ===============
            with gr.Tab('📊 字數統計'):
                with gr.Row(equal_height=False):
                    with gr.Column(scale=3, min_width=400):
                        text_input = gr.Textbox(
                            label='請貼上或輸入文字',
                            placeholder='在此處貼上文字...',
                            lines=14,
                            max_lines=30,
                            autofocus=True,
                        )
                        with gr.Row():
                            clear_btn = gr.Button(
                                '清空內容', variant='secondary',
                            )

                    with gr.Column(scale=2, min_width=300):
                        gr.Markdown('### 📊 統計結果')
                        with gr.Row():
                            total_chars_num = gr.Number(
                                label='總字數 (含空格/換行)',
                                value=0, precision=0, interactive=False,
                            )
                            chars_no_spaces_num = gr.Number(
                                label='不含空格/換行字數',
                                value=0, precision=0, interactive=False,
                            )
                        with gr.Row():
                            cjk_count_num = gr.Number(
                                label='中文字數 (漢字)',
                                value=0, precision=0, interactive=False,
                            )
                            cjk_punct_num = gr.Number(
                                label='全形/中文標點',
                                value=0, precision=0, interactive=False,
                            )
                        with gr.Row():
                            english_words_num = gr.Number(
                                label='英文字數 (Words)',
                                value=0, precision=0, interactive=False,
                            )
                            digit_count_num = gr.Number(
                                label='數字個數',
                                value=0, precision=0, interactive=False,
                            )
                        with gr.Row():
                            line_count_num = gr.Number(
                                label='總行數',
                                value=0, precision=0, interactive=False,
                            )

                count_outputs = [
                    total_chars_num, chars_no_spaces_num,
                    cjk_count_num, cjk_punct_num,
                    english_words_num, digit_count_num, line_count_num,
                ]

                text_input.change(
                    fn=analyze_text,
                    inputs=[text_input],
                    outputs=count_outputs,
                )

                clear_btn.click(
                    fn=clear_input,
                    inputs=[],
                    outputs=[text_input] + count_outputs,
                )

            # =============== Tab 2: Markdown Preview ===============
            with gr.Tab('🔍 Markdown 預覽'):
                # 1. Main Workspace: Side-by-Side (Equal Top & Bottom Height)
                with gr.Row():
                    with gr.Column(scale=1, min_width=400):
                        md_input = gr.Textbox(
                            label='Markdown 原始碼',
                            placeholder='在此輸入 Markdown 文字...',
                            value=_SAMPLE_MD,
                            elem_classes=['markdown-editor'],
                        )
                    with gr.Column(scale=1, min_width=400):
                        preview_html = gr.HTML(
                            value=render_preview(_SAMPLE_MD, 'Light'),
                        )

                # 2. Control Toolbar at the VERY BOTTOM (Across Full Width)
                with gr.Row(equal_height=False):
                    with gr.Column(scale=2, min_width=250):
                        theme_select = gr.Dropdown(
                            choices=list(THEMES.keys()),
                            value='Light',
                            label='🎨 選擇渲染主題',
                            interactive=True,
                        )
                    with gr.Column(scale=3, min_width=300):
                        gr.Markdown('<div style="height:10px;"></div>')
                        with gr.Row():
                            export_pdf_btn = gr.Button(
                                '📄 匯出 PDF', variant='primary',
                            )
                            export_word_btn = gr.Button(
                                '📝 匯出 Word', variant='primary',
                            )

                        # Hidden textboxes to store output file URLs for JS download trigger
                        pdf_url_box = gr.Textbox(visible=False)
                        word_url_box = gr.Textbox(visible=False)



                # Live preview on text or theme change
                md_input.change(
                    fn=render_preview,
                    inputs=[md_input, theme_select],
                    outputs=[preview_html],
                )

                theme_select.change(
                    fn=render_preview,
                    inputs=[md_input, theme_select],
                    outputs=[preview_html],
                )

                # PDF export (instant single-click download with custom filename via chained JS)
                def _do_export_pdf(md_text: str, theme_name: str) -> str:
                    '''
                    Handle PDF export button click and return file URL for JS download.
                    '''
                    path = export_pdf(md_text, theme_name)
                    if path:
                        return f'/gradio_api/file={path}'
                    return ''

                export_pdf_btn.click(
                    fn=_do_export_pdf,
                    inputs=[md_input, theme_select],
                    outputs=[pdf_url_box],
                ).then(
                    fn=None,
                    inputs=[pdf_url_box],
                    js=_DOWNLOAD_JS,
                )

                # Word export (instant single-click download with custom filename via chained JS)
                def _do_export_word(md_text: str, theme_name: str) -> str:
                    '''
                    Handle Word export button click and return file URL for JS download.
                    '''
                    path = export_word(md_text, theme_name)
                    if path:
                        return f'/gradio_api/file={path}'
                    return ''

                export_word_btn.click(
                    fn=_do_export_word,
                    inputs=[md_input, theme_select],
                    outputs=[word_url_box],
                ).then(
                    fn=None,
                    inputs=[word_url_box],
                    js=_DOWNLOAD_JS,
                )

    return demo
