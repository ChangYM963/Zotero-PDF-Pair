"""Create original bilingual demonstration PDFs for README screenshots (no API)."""
from pathlib import Path
from reportlab.pdfgen import canvas
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.lib.colors import HexColor
from reportlab.platypus import Paragraph
from reportlab.lib.styles import ParagraphStyle

ROOT = Path(__file__).resolve().parents[1]
DEST = ROOT / 'docs' / 'demo'
DEST.mkdir(parents=True, exist_ok=True)
pdfmetrics.registerFont(UnicodeCIDFont('STSong-Light'))

def make(lang):
    zh = lang == 'zh'
    c = canvas.Canvas(str(DEST/('reading-demo-'+lang+'.pdf')), pagesize=(595,842))
    c.setTitle('Reading Papers Side by Side — PDF Pair Demo')
    c.setAuthor('Zotero PDF Pair')
    font = 'STSong-Light' if zh else 'Helvetica'
    def text(x,y,s,size=11,color='#334155',bold=False):
        c.setFillColor(HexColor(color)); c.setFont('Helvetica-Bold' if bold and not zh else font,size); c.drawString(x,y,s)
    def para(y,s):
        p=Paragraph(s,ParagraphStyle('body',fontName=font,fontSize=11.5,leading=19,textColor=HexColor('#334155'),wordWrap='CJK' if zh else None))
        _,h=p.wrap(467,200); p.drawOn(c,64,y-h); return y-h
    text(64,796,'PDF PAIR / READING NOTES',9,'#0f766e')
    c.setStrokeColor(HexColor('#cbd5e1')); c.line(64,783,531,783)
    text(64,738,'让原文与译文一起阅读' if zh else 'Reading Papers Side by Side',24,'#0f172a',True)
    text(64,710,'保留上下文，减少切换，让标注更有用。' if zh else 'Keep context. Reduce switching. Connect your notes.',12,'#64748b')
    text(64,660,'摘要' if zh else 'Abstract',14,'#0f172a',True)
    para(638,'学术阅读经常需要在原文与译文之间反复切换。将两个 PDF 放在同一标签页中，可以同时查看专业术语、公式和上下文。本文使用自拟内容演示同步阅读、附件配对和高亮标注，不包含真实研究结果。' if zh else 'Academic reading often requires switching between an original paper and its translation. Placing both PDFs in one tab keeps terminology, equations, and context visible. This original sample demonstrates linked reading, attachment pairing, and highlights. It contains no research results.')
    text(64,521,'1  同步阅读' if zh else '1  Linked reading',14,'#0f172a',True)
    para(500,'同步滚动让左右两侧停留在对应位置。需要单独查看图表或参考文献时，可以暂时关闭同步，分别调整位置，然后重新开启。' if zh else 'Linked scrolling keeps both sides at corresponding positions. When a figure or reference needs closer attention, pause synchronization, adjust each side independently, then resume.')
    # Matching diagram, deliberately original and identical in both PDFs.
    for x,col,label,sub in [(64,'#2563eb','Original PDF','原文' if zh else 'Source'),(340,'#0f766e','Translated PDF','译文' if zh else 'Translation')]:
        c.setFillColor(HexColor('#eff6ff' if x==64 else '#f0fdfa')); c.roundRect(x,307,191,108,10,stroke=0,fill=1)
        c.setFillColor(HexColor(col));c.setFont('Helvetica-Bold',13);c.drawString(x+20,381,label)
        text(x+20,353,sub,11,col)
        c.setStrokeColor(HexColor(col));c.setLineWidth(3)
        c.line(x+20,332,x+165,332)
    c.setStrokeColor(HexColor('#94a3b8'));c.setLineWidth(2);c.line(270,363,325,363);c.line(318,369,325,363);c.line(318,357,325,363)
    text(64,281,'图 1. 两个独立 PDF，通过阅读位置建立联系。' if zh else 'Figure 1. Two independent PDFs, connected by reading position.',10,'#64748b')
    text(64,239,'2  高亮与笔记' if zh else '2  Highlights and notes',14,'#0f172a',True)
    para(217,'在任意一侧标注重要句子，再检查另一侧的对应内容。高亮同步和滚动同步分别控制；关闭其中一项不会改变另一项。对复杂的语义对应关系，可按需使用 API 补配。' if zh else 'Highlight an important sentence on either side, then check its counterpart. Highlight sync and scroll sync have separate controls. For complex semantic matches, API alignment is available on demand.')
    text(64,63,'自拟示例 · 人工编写译文 · 非翻译质量评测' if zh else 'Original demo · Manually written translation · Not a quality benchmark',9,'#64748b')
    text(524,63,'1',9,'#64748b')
    c.showPage();c.save()

make('en');make('zh')
print('Created two original demonstration PDFs.')
