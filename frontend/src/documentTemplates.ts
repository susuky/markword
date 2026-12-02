import type { Locale } from './i18n'
import type { DocumentMode } from './types'

export interface DocumentTemplate {
  id: string
  name: string
  description: string
  mode: DocumentMode
  content: string
}

const templateStyle = `
*{box-sizing:border-box}html{color-scheme:light}body{max-width:900px;margin:auto;padding:32px clamp(16px,4vw,48px) 64px;font:16px/1.75 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#273333;background:#fff;overflow-wrap:anywhere}h1{font-size:2rem;line-height:1.25;margin:0 0 16px}h2{font-size:1.2rem;line-height:1.4;margin:28px 0 12px;color:#245d54}h3{font-size:1rem;line-height:1.5;margin:20px 0 8px}p{margin:0 0 12px;min-height:1.75em}ul,ol{padding-left:1.5em}li{margin:6px 0;min-height:1.75em}a{color:#167469}img{max-width:100%;height:auto}table{width:100%;border-collapse:collapse;table-layout:fixed;margin:16px 0}th,td{border:1px solid #d4dfdc;padding:10px;text-align:left;vertical-align:top;min-width:0;overflow-wrap:anywhere}th{background:#eef4f1;font-weight:600}blockquote{margin:18px 0;border-left:3px solid #6c998b;padding:6px 18px;color:#51625c}blockquote p:last-child{margin-bottom:0}.mw-note-meta{color:#76817a;font-size:14px}.mw-note-callout{padding:16px 18px;border-radius:8px;background:#f4f2e7;margin:22px 0}.mw-note-callout h2{margin:0 0 8px;color:#70632f}.mw-note-columns{display:grid;grid-template-columns:1fr 2fr;gap:24px;align-items:start}.mw-note-columns>aside{border-right:1px solid #d4dfdc;padding-right:24px}.mw-note-columns h2{margin-top:12px}.mw-note-tasks{list-style:none;padding-left:0}.mw-note-tasks input{margin-right:8px;width:16px;height:16px;vertical-align:middle}@media(max-width:640px){body{padding-top:24px}.mw-note-columns{grid-template-columns:1fr}.mw-note-columns>aside{border-right:0;border-bottom:1px solid #d4dfdc;padding-right:0;padding-bottom:12px}th,td{padding:7px;font-size:14px}}@media print{body{max-width:none;padding:0}h1,h2,h3{break-after:avoid}table,blockquote,.mw-note-callout{break-inside:avoid}}`

function document(title: string, body: string, locale: Locale) {
  return `<!doctype html>\n<html lang="${locale === 'zh-TW' ? 'zh-Hant' : 'en'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>${templateStyle}</style></head><body>${body}</body></html>`
}

export function listDocumentTemplates(locale: Locale): DocumentTemplate[] {
  const zh = locale === 'zh-TW'
  const data = zh ? [
    {
      id: 'class-notes', name: '課堂筆記', description: '重點、提問與課後整理',
      body: '<h1>課堂筆記</h1><p class="mw-note-meta">科目・日期</p><section class="mw-note-columns" data-markword-layout="two-columns"><aside><h2>關鍵詞與提問</h2><p></p><p></p></aside><section><h2>課堂內容</h2><p></p><p></p></section></section><aside class="mw-note-callout"><h2>用自己的話整理</h2><p></p></aside><h2>課後複習</h2><ul class="mw-note-tasks"><li><input type="checkbox"> 回答左欄的問題</li><li><input type="checkbox"> 補上還不熟悉的概念</li></ul>',
    },
    {
      id: 'comparison', name: '比較分析', description: '同一組問題，對照不同觀點',
      body: '<h1>比較分析</h1><p>比較的問題：</p><table><thead><tr><th>比較面向</th><th>觀點 A</th><th>觀點 B</th></tr></thead><tbody><tr><td>核心主張</td><td></td><td></td></tr><tr><td>支持證據</td><td></td><td></td></tr><tr><td>適用情境</td><td></td><td></td></tr></tbody></table><h2>共同點</h2><p></p><h2>主要差異</h2><p></p><aside class="mw-note-callout"><h2>我的判斷</h2><p></p></aside>',
    },
    {
      id: 'reading-notes', name: '閱讀筆記', description: '整理論點、引文與自己的想法',
      body: '<h1>閱讀筆記</h1><p class="mw-note-meta">書名或文章・作者・閱讀日期</p><h2>作者在回答什麼問題？</h2><p></p><h2>主要論點</h2><ol><li></li><li></li><li></li></ol><h2>值得保留的引文</h2><blockquote><p></p></blockquote><p class="mw-note-meta">頁碼或來源：</p><h2>我的想法</h2><p></p><h2>可以連結到的知識</h2><p></p><h2>想繼續追問</h2><p></p>',
    },
    {
      id: 'study-plan', name: '複習計畫', description: '安排進度，集中處理不熟的題目',
      body: '<h1>複習計畫</h1><p class="mw-note-meta">科目・考試日期</p><h2>本週目標</h2><ul class="mw-note-tasks"><li><input type="checkbox"> 整理重點</li><li><input type="checkbox"> 練習題目</li><li><input type="checkbox"> 重做錯題</li></ul><h2>進度安排</h2><table><thead><tr><th>日期</th><th>主題</th><th>完成情況</th></tr></thead><tbody><tr><td></td><td></td><td></td></tr><tr><td></td><td></td><td></td></tr><tr><td></td><td></td><td></td></tr></tbody></table><h2>錯題整理</h2><table><thead><tr><th>題目或概念</th><th>我卡在哪裡？</th><th>正確的想法</th></tr></thead><tbody><tr><td></td><td></td><td></td></tr><tr><td></td><td></td><td></td></tr></tbody></table><h2>下次先複習</h2><p></p>',
    },
    {
      id: 'essay-plan', name: '作文架構', description: '從主張到證據，寫出完整論述',
      body: '<h1>作文架構</h1><p>題目：</p><aside class="mw-note-callout"><h2>我想說服讀者的事</h2><p></p></aside><h2>開頭</h2><p></p><h2>論點一</h2><p></p><blockquote><p>證據與例子：</p></blockquote><h2>論點二</h2><p></p><blockquote><p>證據與例子：</p></blockquote><h2>另一種看法與我的回應</h2><p></p><h2>結尾</h2><p></p>',
    },
  ] : [
    {
      id: 'class-notes', name: 'Class notes', description: 'Key ideas, questions and a summary',
      body: '<h1>Class notes</h1><p class="mw-note-meta">Subject · Date</p><section class="mw-note-columns" data-markword-layout="two-columns"><aside><h2>Keywords and questions</h2><p></p><p></p></aside><section><h2>Class notes</h2><p></p><p></p></section></section><aside class="mw-note-callout"><h2>In my own words</h2><p></p></aside><h2>Review</h2><ul class="mw-note-tasks"><li><input type="checkbox"> Answer the questions in the left column</li><li><input type="checkbox"> Revisit unfamiliar concepts</li></ul>',
    },
    {
      id: 'comparison', name: 'Comparison', description: 'Compare viewpoints with the same questions',
      body: '<h1>Comparison</h1><p>Question:</p><table><thead><tr><th>Criterion</th><th>Viewpoint A</th><th>Viewpoint B</th></tr></thead><tbody><tr><td>Main claim</td><td></td><td></td></tr><tr><td>Evidence</td><td></td><td></td></tr><tr><td>When it applies</td><td></td><td></td></tr></tbody></table><h2>Common ground</h2><p></p><h2>Key differences</h2><p></p><aside class="mw-note-callout"><h2>My conclusion</h2><p></p></aside>',
    },
    {
      id: 'reading-notes', name: 'Reading notes', description: 'Arguments, quotations and your own ideas',
      body: '<h1>Reading notes</h1><p class="mw-note-meta">Book or article · Author · Date</p><h2>What question is the author answering?</h2><p></p><h2>Main arguments</h2><ol><li></li><li></li><li></li></ol><h2>A quotation to keep</h2><blockquote><p></p></blockquote><p class="mw-note-meta">Page or source:</p><h2>My response</h2><p></p><h2>Connections</h2><p></p><h2>Further questions</h2><p></p>',
    },
    {
      id: 'study-plan', name: 'Study plan', description: 'Plan your progress and revisit difficult topics',
      body: '<h1>Study plan</h1><p class="mw-note-meta">Subject · Exam date</p><h2>This week</h2><ul class="mw-note-tasks"><li><input type="checkbox"> Summarize key ideas</li><li><input type="checkbox"> Practice questions</li><li><input type="checkbox"> Retry missed questions</li></ul><h2>Schedule</h2><table><thead><tr><th>Date</th><th>Topic</th><th>Progress</th></tr></thead><tbody><tr><td></td><td></td><td></td></tr><tr><td></td><td></td><td></td></tr><tr><td></td><td></td><td></td></tr></tbody></table><h2>Learning from mistakes</h2><table><thead><tr><th>Question or concept</th><th>Where I got stuck</th><th>Correct reasoning</th></tr></thead><tbody><tr><td></td><td></td><td></td></tr><tr><td></td><td></td><td></td></tr></tbody></table><h2>Next review</h2><p></p>',
    },
    {
      id: 'essay-plan', name: 'Essay outline', description: 'Build a clear argument with supporting evidence',
      body: '<h1>Essay outline</h1><p>Prompt:</p><aside class="mw-note-callout"><h2>My central argument</h2><p></p></aside><h2>Introduction</h2><p></p><h2>First argument</h2><p></p><blockquote><p>Evidence and examples:</p></blockquote><h2>Second argument</h2><p></p><blockquote><p>Evidence and examples:</p></blockquote><h2>Another perspective and my response</h2><p></p><h2>Conclusion</h2><p></p>',
    },
  ]
  return data.map(item => ({ id: item.id, name: item.name, description: item.description, mode: 'html', content: document(item.name, item.body, locale) }))
}
