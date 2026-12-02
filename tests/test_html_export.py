"""HTML source reaches the existing bounded PDF/Word worker without Markdown conversion."""

import base64
from io import BytesIO
from pathlib import Path
import subprocess

from docx import Document
import httpx
from PIL import Image
import pytest
from weasyprint.urls import FatalURLFetchingError

from backend import app, main
from backend.export_html import html_export_filename, prepare_html_document


@pytest.fixture
def anyio_backend():
    return 'asyncio'


@pytest.fixture
async def client():
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=main.app), base_url='http://test') as client:
        yield client


def image_url():
    output = BytesIO()
    Image.new('RGB', (32, 20), '#167469').save(output, format='PNG')
    return 'data:image/png;base64,' + base64.b64encode(output.getvalue()).decode()


def report():
    return f'''<!doctype html><html><head><title>HTML report</title>
<style>body{{font-family:"Noto Sans CJK TC",sans-serif}} h1{{color:#ad1539}}
svg .bar{{fill:#167469}}</style></head><body><main><section>
<h1>HTML report</h1><div><p>Before <strong>formatted text</strong> after.</p>
<h2>Nested heading</h2><ul><li>Parent<ul><li>Child</li></ul></li></ul>
<table><tr><th>Item</th><th>Value</th></tr><tr><td>Result</td><td>42</td></tr></table>
<p><img src="{image_url()}" alt="Local photo"></p>
<figure><svg xmlns="http://www.w3.org/2000/svg" width="180" height="70" viewBox="0 0 180 70" aria-label="Progress chart">
<rect class="bar" width="120" height="45"/><text x="4" y="64">Progress</text></svg><figcaption>Chart caption</figcaption></figure>
<label>Quantity <input value="19"></label><label>Memo <textarea>Latest note</textarea></label>
<input id="password" type="password" value="private-export-password">
<select><option>Standard</option><option selected>Express</option></select>
<label><input type="checkbox" checked>Approved</label>
<details><summary>More</summary><p>Folded content</p></details>
<script>document.body.textContent='Script must not replace the report';</script>
</div></section></main></body></html>'''


@pytest.mark.anyio
@pytest.mark.parametrize('format', ['pdf', 'docx'])
async def test_html_worker_preserves_nested_blocks_images_svg_and_values(client, monkeypatch, tmp_path, format):
    monkeypatch.setattr(app, 'EXPORT_DIR', str(tmp_path))
    response = await client.post(f'/api/export/{format}', json={
        'html': report(), 'page_size': 'Letter', 'margin_mm': 21, 'font_size': 18,
    })
    assert response.status_code == 200, response.text if response.status_code != 200 else ''
    if format == 'pdf':
        path = tmp_path / 'download.pdf'
        path.write_bytes(response.content)
        text = subprocess.check_output(['pdftotext', str(path), '-'], text=True)
        assert '612 x 792 pts' in subprocess.check_output(['pdfinfo', str(path)], text=True)
        path.unlink()
        assert b'/Subtype /Image' in response.content
    else:
        document = Document(BytesIO(response.content))
        text = '\n'.join(paragraph.text for paragraph in document.paragraphs)
        assert any(paragraph.style.name == 'Heading 2' and paragraph.text == 'Nested heading' for paragraph in document.paragraphs)
        assert any(run.bold and run.text == 'formatted text' for paragraph in document.paragraphs for run in paragraph.runs)
        assert document.tables[0].cell(1, 1).text == '42'
        assert len(document.inline_shapes) == 2
        assert document.inline_shapes[1]._inline.docPr.get('descr') == 'Progress chart'
        assert abs(document.sections[0].page_width.inches - 8.5) < .01
        assert abs(document.sections[0].left_margin.mm - 21) < .1
    for value in ('HTML report', 'Nested heading', 'Parent', 'Child', 'Before', 'formatted text',
                  'Chart caption', '19', 'Latest note', 'Express', 'Approved', 'Folded content'):
        assert value in text
    assert 'Script must not replace' not in text
    assert 'private-export-password' not in text
    assert list(tmp_path.iterdir()) == []


@pytest.mark.anyio
@pytest.mark.parametrize('payload', [{}, {'html': ' '}, {'html': '<p>HTML</p>', 'markdown': '# Markdown'}])
async def test_html_request_has_exactly_one_nonblank_source(client, payload):
    response = await client.post('/api/export/pdf', json=payload)
    assert response.status_code == 422


@pytest.mark.parametrize('source', [
    '<img src="https://example.invalid/private.png">',
    '<img src="file:///tmp/private.png">',
    '<svg xmlns="http://www.w3.org/2000/svg"><image href="file:///tmp/private.png"/></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg"><use href="https://example.invalid/private.svg#icon"/></svg>',
])
@pytest.mark.parametrize('exporter', [app.export_pdf, app.export_word])
def test_html_resources_keep_the_embedded_image_boundary(source, exporter, monkeypatch, tmp_path):
    monkeypatch.setattr(app, 'EXPORT_DIR', str(tmp_path))
    with pytest.raises(FatalURLFetchingError):
        exporter(source, source_format='html')
    assert list(tmp_path.iterdir()) == []


@pytest.mark.parametrize('resource', [
    '@import url(https://example.invalid/private.css);',
    'svg { background-image: url(file:///tmp/private.png); }',
])
@pytest.mark.parametrize('exporter', [app.export_pdf, app.export_word])
def test_html_svg_rendering_rejects_external_styles_and_local_resources(resource, exporter, monkeypatch, tmp_path):
    monkeypatch.setattr(app, 'EXPORT_DIR', str(tmp_path))
    source = f'<style>{resource}</style><svg xmlns="http://www.w3.org/2000/svg" width="50" height="30"><rect width="50" height="30"/></svg>'
    with pytest.raises(FatalURLFetchingError):
        exporter(source, source_format='html')
    assert list(tmp_path.iterdir()) == []


def test_html_preparation_keeps_author_styles_and_applies_page_settings():
    document = prepare_html_document(report(), page_size='Letter', margin_mm=21, font_size=18)
    assert 'h1{color:#ad1539}' in str(document)
    assert html_export_filename(document, 'pdf') == 'HTML report.pdf'
    assert 'max-width:173.9mm' in str(document.select_one('style[data-markword-export-page]').string)
    assert 'font-size:18px!important' in str(document.select_one('style[data-markword-export-page]').string)
    assert not document.select('script, input, textarea, select')
    assert 'private-export-password' not in str(document)
    assert document.select_one('#password').get_text() == '•' * len('private-export-password')
    assert document.find('details').has_attr('open')
