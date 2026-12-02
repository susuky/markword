"""Static HTML input shared by the PDF and editable Word exporters."""

import asyncio
import base64
import re

from bs4 import BeautifulSoup, Comment, NavigableString
from playwright.async_api import async_playwright
from weasyprint.urls import FatalURLFetchingError

from backend.export_markdown import embedded_image
from backend.export_styles import page_settings_css


def html_export_filename(document, extension):
    heading = document.title or document.find('h1')
    title = heading.get_text().strip() if heading else 'document'
    title = re.sub(r'[\\/:*?"<>|\r\n\t]', '_', title).strip(' ._') or 'document'
    title = title[:120].encode('utf-8')[:239 - len(extension)].decode('utf-8', errors='ignore').rstrip(' ._')
    return f'{title or "document"}.{extension}'


def html_page_css(page_size=None, margin_mm=None, font_size=None):
    """Use the same rules as frontend/htmlDocumentExport.ts."""
    page_size = page_size or 'A4'
    margin_mm = 18 if margin_mm is None else margin_mm
    font_size = 16 if font_size is None else font_size
    page_settings_css(page_size, margin_mm, font_size)
    width = 215.9 if page_size == 'Letter' else 210
    return (f'@page{{size:{page_size};margin:{margin_mm}mm}}'
            f'html,body{{font-size:{font_size}px!important}}'
            f'body{{box-sizing:border-box;margin:0;max-width:{width - margin_mm * 2}mm}}'
            'img,svg{max-width:100%;height:auto}')


def prepare_html_document(source, **settings):
    """Preserve document styles, embed validated images and freeze form values."""
    soup = BeautifulSoup(source, 'html.parser')
    for node in soup.select('script, noscript, iframe, object, embed, base, meta, template, button, [hidden]'):
        node.decompose()
    for element in soup.find_all(True):
        for name in list(element.attrs):
            if name.lower().startswith('on') or name in ('contenteditable', 'autofocus'):
                del element[name]
    for control in soup.select('input, textarea, select'):
        kind = control.get('type', 'text').lower()
        if control.name == 'input' and kind in ('hidden', 'file', 'button', 'submit', 'reset', 'image'):
            control.decompose()
            continue
        if control.name == 'select':
            options = control.find_all('option')
            selected = [option for option in options if option.has_attr('selected')]
            if not selected and not control.has_attr('multiple'):
                selected = options[:1]
            value = ', '.join(option.get_text() for option in selected)
        elif control.name == 'textarea':
            value = control.get_text()
        elif kind == 'password':
            value = '•' * len(control.get('value', ''))
        elif kind in ('checkbox', 'radio'):
            value = ('☑' if control.has_attr('checked') else '☐') + ' '
        else:
            value = control.get('value', '')
        span = soup.new_tag('span')
        span.attrs = {name: control[name] for name in ('id', 'class', 'style', 'aria-label') if name in control.attrs}
        span['style'] = span.get('style', '').rstrip(';') + ';white-space:pre-wrap'
        span.string = value
        control.replace_with(span)
    for details in soup.find_all('details'):
        details['open'] = ''
    for image in soup.find_all('img'):
        data, _, _ = embedded_image(image.get('src', ''))
        image['src'] = 'data:image/png;base64,' + base64.b64encode(data).decode()
        image.attrs.pop('srcset', None)
    # SVG remains vector content in PDF. Its raster resources use the same
    # decoder as ordinary images; local fragment references remain intact.
    for image in soup.select('svg image'):
        attribute = 'href' if image.has_attr('href') else 'xlink:href'
        data, _, _ = embedded_image(image.get(attribute, ''))
        image[attribute] = 'data:image/png;base64,' + base64.b64encode(data).decode()
    for use in soup.select('svg use'):
        reference = use.get('href', use.get('xlink:href', ''))
        if reference and not reference.startswith('#'):
            raise FatalURLFetchingError('SVG references must point inside the document')
    if soup.html is None:
        document = BeautifulSoup('<html><head></head><body></body></html>', 'html.parser')
        for node in list(soup.contents):
            target = document.head if getattr(node, 'name', None) in ('style', 'link', 'title') else document.body
            target.append(node.extract())
        soup = document
    if soup.head is None:
        soup.html.insert(0, soup.new_tag('head'))
    if soup.body is None:
        body = soup.new_tag('body')
        for node in list(soup.html.contents):
            if node is not soup.head:
                body.append(node.extract())
        soup.html.append(body)
    for style in soup.select('style[data-markword-export-page]'):
        style.decompose()
    style = soup.new_tag('style', attrs={'data-markword-export-page': ''})
    style.string = html_page_css(**settings)
    soup.head.append(style)
    return soup


async def _svg_images(source):
    async with async_playwright() as playwright:
        browser = await playwright.chromium.launch(timeout=15_000)
        try:
            context = await browser.new_context(
                offline=True, service_workers='block', java_script_enabled=False,
                device_scale_factor=2, viewport={'width': 1000, 'height': 900},
            )
            await context.route('**/*', lambda route: route.abort())
            page = await context.new_page()
            page.set_default_timeout(15_000)
            failures = []
            page.on('requestfailed', lambda request: failures.append(request.url))
            await page.set_content(source, wait_until='load')
            await page.evaluate('document.fonts.ready')
            images = []
            for svg in await page.locator('svg').all():
                if await svg.evaluate('element => Boolean(element.parentElement?.closest("svg"))'):
                    continue
                box = await svg.bounding_box()
                if box is None:
                    images.append(None)
                    continue
                if box['width'] <= 0 or box['height'] <= 0 or max(box['width'], box['height']) > 4096:
                    raise FatalURLFetchingError('SVG dimensions exceed export limits')
                images.append((await svg.screenshot(type='png', omit_background=True), box['width'], box['height']))
            if failures:
                raise FatalURLFetchingError('Resource unavailable for offline export')
            return images
        finally:
            await browser.close()


def rasterize_word_svgs(soup):
    """Render SVG with its author CSS in the existing offline browser runtime."""
    svgs = [svg for svg in soup.find_all('svg') if svg.find_parent('svg') is None]
    if not svgs:
        return
    policy = soup.new_tag('meta', attrs={
        'http-equiv': 'Content-Security-Policy',
        'content': "default-src 'none'; style-src 'unsafe-inline' data:; img-src data:; font-src data:; "
                   "connect-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'",
    })
    soup.head.insert(0, policy)
    async def render():
        return await asyncio.wait_for(_svg_images(str(soup)), timeout=45)
    try:
        images = asyncio.run(render())
    finally:
        policy.decompose()
    for svg, rendered in zip(svgs, images):
        if rendered is None:
            svg.decompose()
            continue
        data, width, height = rendered
        image = soup.new_tag('img', src='data:image/png;base64,' + base64.b64encode(data).decode())
        image['alt'] = svg.get('aria-label') or (svg.title.get_text() if svg.title else '')
        image['width'], image['height'] = str(width), str(height)
        # The bitmap is 2x the CSS size, matching the existing math renderer.
        image['class'] = ['math-image']
        image['data-descent'] = '0'
        svg.replace_with(image)


_WORD_BLOCKS = {'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'blockquote', 'pre', 'table', 'hr'}
_WORD_INLINE = {'a', 'abbr', 'b', 'br', 'code', 'del', 'em', 'i', 'img', 'kbd', 'mark', 's', 'samp',
                'small', 'span', 'strong', 'sub', 'sup', 'u', 'output', 'label', 'time'}


def word_blocks(root):
    """Walk layout containers without losing block structure or adjacent runs."""
    inline = []
    def paragraph():
        node = BeautifulSoup('', 'html.parser').new_tag('p')
        for child in inline:
            node.append(child.extract())
        inline.clear()
        return node

    for element in list(root.children):
        if isinstance(element, Comment):
            continue
        if getattr(element, 'name', None) in ('head', 'script', 'style', 'link', 'meta', 'template', 'title'):
            continue
        if isinstance(element, NavigableString):
            if str(element).strip() or inline:
                inline.append(element)
        elif element.name in _WORD_INLINE:
            inline.append(element)
        else:
            if inline:
                yield paragraph()
            if element.name in _WORD_BLOCKS or 'codehilite' in element.get('class', []):
                yield element
            else:
                yield from word_blocks(element)
    if inline:
        yield paragraph()
