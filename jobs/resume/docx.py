"""Makes the Word file. A .docx is a zip of XML files, so no extra package is needed."""

import io
import re
import zipfile
from html import unescape
from xml.sax.saxutils import escape, quoteattr

from .build import Block, Document, Run

_W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
_R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
_PACKAGE = "http://schemas.openxmlformats.org/package/2006"
_HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
_TEXT_WIDTH = 10658                  # A4 minus the margins, in twentieths of a point

_RESUME = {"size": 17, "margin": (454, 624), "gap": 20, "width": _TEXT_WIDTH}
_LETTER = {"size": 22, "margin": (1134, 1134), "gap": 160, "width": 9638}

_TYPES = f"""{_HEADER}<Types xmlns="{_PACKAGE}/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>
<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>"""
_ROOT = f"""{_HEADER}<Relationships xmlns="{_PACKAGE}/relationships">
<Relationship Id="rId1" Type="{_R}/officeDocument" Target="word/document.xml"/>
<Relationship Id="rId2" Type="{_PACKAGE}/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>"""
_NUMBERING = f"""{_HEADER}<w:numbering {_W}><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/>
<w:lvlText w:val="•"/><w:pPr><w:ind w:left="284" w:hanging="198"/></w:pPr></w:lvl></w:abstractNum>
<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>"""


def make_docx(doc: Document, letter: bool = False) -> bytes:
    look = _LETTER if letter else _RESUME
    links: list[str] = []
    body = "".join(_paragraph(block, look, links) for block in doc.blocks)
    top, side = look["margin"]
    page = (f'<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="{top}" w:right="{side}" w:bottom="{top}" '
            f'w:left="{side}" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr>')
    relations = "".join(f'<Relationship Id="link{i}" Type="{_R}/hyperlink" Target={quoteattr(url)} TargetMode="External"/>'
                        for i, url in enumerate(links))
    files = {
        "[Content_Types].xml": _TYPES,
        "_rels/.rels": _ROOT,
        "docProps/core.xml": f'{_HEADER}<cp:coreProperties xmlns:cp="{_PACKAGE}/metadata/core-properties" '
                             f'xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>{escape(doc.title)}</dc:title></cp:coreProperties>',
        "word/document.xml": f'{_HEADER}<w:document {_W} xmlns:r="{_R}"><w:body>{body}{page}</w:body></w:document>',
        "word/styles.xml": _styles(look),
        "word/numbering.xml": _NUMBERING,
        "word/_rels/document.xml.rels": f'{_HEADER}<Relationships xmlns="{_PACKAGE}/relationships">'
                                        f'<Relationship Id="styles" Type="{_R}/styles" Target="styles.xml"/>'
                                        f'<Relationship Id="numbering" Type="{_R}/numbering" Target="numbering.xml"/>{relations}</Relationships>',
    }
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, text in files.items():
            archive.writestr(zipfile.ZipInfo(name), text.encode(), zipfile.ZIP_DEFLATED)
    return output.getvalue()


def read_docx(content: bytes) -> str:
    with zipfile.ZipFile(io.BytesIO(content)) as archive:
        xml = archive.read("word/document.xml").decode()
    return unescape(re.sub(r"<[^>]+>", "", xml.replace("</w:p>", "\n")))


def _styles(look: dict) -> str:
    return f"""{_HEADER}<w:styles {_W}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/>
<w:color w:val="111111"/><w:sz w:val="{look['size']}"/><w:lang w:val="en-IN"/></w:rPr></w:rPrDefault>
<w:pPrDefault><w:pPr><w:spacing w:before="0" w:after="{look['gap']}"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:pPr><w:jc w:val="center"/></w:pPr><w:rPr><w:b/><w:sz w:val="36"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:pPr><w:keepNext/><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="111111"/></w:pBdr>
<w:spacing w:before="80" w:after="30"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:caps/><w:sz w:val="20"/></w:rPr></w:style></w:styles>"""


def _paragraph(block: Block, look: dict, links: list[str]) -> str:
    settings = {
        "name": '<w:pStyle w:val="Title"/>',
        "headline": '<w:jc w:val="center"/>',
        "contact": '<w:jc w:val="center"/>',
        "heading": '<w:pStyle w:val="Heading1"/>',
        "bullet": '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>',
        "role": f'<w:keepNext/><w:tabs><w:tab w:val="right" w:pos="{look["width"]}"/></w:tabs><w:spacing w:before="40"/>',
    }.get(block.kind, "")
    runs = "".join(_run(run, links) for run in block.runs)
    if block.right:
        runs += f"<w:r><w:tab/></w:r>{_run(block.right, links)}"
    return f"<w:p><w:pPr>{settings}</w:pPr>{runs}</w:p>"


def _run(run: Run, links: list[str]) -> str:
    style = ("<w:b/>" if run.bold else "") + ('<w:color w:val="1A4FA0"/>' if run.url else "")
    text = f'<w:r><w:rPr>{style}</w:rPr><w:t xml:space="preserve">{escape(run.text)}</w:t></w:r>'
    if not run.url:
        return text
    links.append(run.url)
    return f'<w:hyperlink r:id="link{len(links) - 1}">{text}</w:hyperlink>'
