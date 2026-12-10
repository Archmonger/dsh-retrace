// Static visual harness for the Manage Edits dialogs (audit + file versions).
// Uses the REAL client CSS and mirrors the component DOM 1:1 so layout can be
// reviewed without a running host. Output: /tmp/simple-chat-edit-preview-*.html
import { writeFileSync } from 'node:fs'
import { CSS } from '../lib/client-css.js'

const tokens = `
:root{
  --dsw-alias-bg-base:#151517;--dsw-alias-bg-elevated:#1e1e21;--dsw-alias-label-primary:#ececf1;
  --dsw-alias-label-secondary:#b9b9c3;--dsw-alias-label-tertiary:#8b8b95;
  --dsw-alias-border-l2:#3a3a42;--dsw-alias-interactive-bg-hover:rgba(255,255,255,.07);
  --dsw-alias-interactive-bg-hover-solid:#26262b;--dsw-alias-state-success-primary:#5fbf7f;
  --dsw-alias-state-error-primary:#e06c6c;--dsw-alias-state-info-primary:#5aa9c9;
  --dsw-alias-state-business-primary:#4f8ff7;--dsw-font-mono:ui-monospace,SFMono-Regular,Menlo,monospace;
  color-scheme:dark;
}
body{margin:0;background:#101012;color:var(--dsw-alias-label-primary);font:13px/20px system-ui,sans-serif;min-height:100vh}
.stage{position:relative;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;box-sizing:border-box}
.scrim-static{position:absolute;inset:0;background:rgba(0,0,0,.45)}
`

const head = (title) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>
<style>${tokens}${CSS}</style></head><body>`

const auditBody = `
<div class="dsh-rt-audit-body">
  <div class="dsh-rt-audit-stats">
    ${[['Calls','128'],['Results','121'],['Paired','121'],['Orphans','7'],['Pairing rate','95%'],['Output bytes','1.4 MB'],['Commands','23']].map(([l,v])=>`
      <div class="dsh-rt-stat"><span class="dsh-rt-stat-value">${v}</span><span class="dsh-rt-stat-label">${l}</span></div>`).join('')}
  </div>
  <div class="dsh-rt-audit-section">
    <div class="dsh-rt-audit-section-title">Top commands (15)</div>
    ${[['npm test','×31'],['git status','×18'],['rg -n "foldSurface" lib','×14'],['pnpm build','×9'],['sed -n 1,40p lib/client.js','×6']].map(([c,n])=>`
      <div class="dsh-rt-command-row"><span class="dsh-rt-command-text" title="${c}">${c}</span><span class="dsh-rt-command-count">${n}</span></div>`).join('')}
  </div>
  <div class="dsh-rt-audit-section">
    <div class="dsh-rt-audit-section-title">Search by command</div>
    <div class="dsh-rt-audit-actions">
      <input type="search" class="dsh-rt-search" value="git|npm" placeholder="Command regex, e.g. git|npm">
      <button class="dsh-rt-chip">Search</button>
    </div>
    <div class="dsh-rt-audit-note">49 of 128 calls</div>
    <div class="dsh-rt-call-list">
      <div class="dsh-rt-call">
        <div class="dsh-rt-call-head"><span class="dsh-rt-call-name">bash</span><span class="dsh-rt-call-command" title="git status --porcelain">git status --porcelain</span><span class="dsh-rt-call-size">1.2 KB</span></div>
        <pre class="dsh-rt-call-output"> M lib/client.js
 M lib/client-css.js
 M lib/client-i18n.js
?? lib/session-audit.js
?? scripts/preview-manage-edits.mjs</pre>
        <button class="dsh-rt-chip dsh-rt-call-toggle">Hide output</button>
      </div>
      <div class="dsh-rt-call">
        <div class="dsh-rt-call-head"><span class="dsh-rt-call-name">bash</span><span class="dsh-rt-call-command" title="npm test">npm test</span><span class="dsh-rt-call-size">3.8 KB</span></div>
        <div class="dsh-rt-call-preview">✔ auditStats counts calls, pairing and commands (0.9ms)
✔ searchToolCalls filters by command regex and returns output
✔ exportToolOutputs honours minSize and pattern</div>
        <button class="dsh-rt-chip dsh-rt-call-toggle">Show output</button>
      </div>
      <div class="dsh-rt-call">
        <div class="dsh-rt-call-head"><span class="dsh-rt-call-name">bash</span><span class="dsh-rt-call-command" title="git log --oneline -2">git log --oneline -2</span><span class="dsh-rt-call-size">no paired output</span></div>
        <button class="dsh-rt-chip dsh-rt-call-toggle">Show output</button>
      </div>
    </div>
  </div>
  <div class="dsh-rt-audit-section">
    <div class="dsh-rt-audit-section-title">Export tool outputs</div>
    <div class="dsh-rt-audit-actions">
      <label class="dsh-rt-audit-note">Min output bytes</label>
      <input type="number" class="dsh-rt-filter dsh-rt-min-size" value="50">
      <button class="dsh-rt-chip">Export zip</button>
    </div>
    <div class="dsh-rt-audit-note">Exported 49 outputs (1.4 MB)</div>
  </div>
</div>`

const filesBody = `
<div class="dsh-rt-files-body">
  <div class="dsh-rt-files-list">
    ${[['lib/client.js','4 versions','1'],['lib/client-css.js','2 versions','0'],['docs/ROADMAP.md','1 version','0']].map(([p,n,a])=>`
      <button class="dsh-rt-file-item" data-active="${a}"><span class="dsh-rt-file-path">${p}</span><span class="dsh-rt-file-meta">${n}</span></button>`).join('')}
  </div>
  <div class="dsh-rt-files-main">
    <div class="dsh-rt-version-list">
      <div class="dsh-rt-version-head"><span>Base</span><span>Compare</span><span>Version</span><span>Size · time</span></div>
      ${[['v1 · write','6120 chars · 00:12:04','0','0'],['v2 · edit','6188 chars · 00:19:31','0','0'],['v3 · edit','6240 chars · 00:27:12','1','0'],['v4 · edit','6312 chars · 00:41:33','0','1']].map(([l,m,b,c])=>`
        <div class="dsh-rt-version-pick">
          <input type="radio" class="dsh-rt-version-radio" ${b==='1'?'checked':''}>
          <input type="radio" class="dsh-rt-version-radio" ${c==='1'?'checked':''}>
          <span class="dsh-rt-version-label">${l}</span><span class="dsh-rt-version-meta">${m}</span>
        </div>`).join('')}
    </div>
    <div class="dsh-rt-audit-section">
      <div class="dsh-rt-diff-summary">
        <span class="dsh-rt-audit-section-title">v3 → v4</span>
        <span class="dsh-rt-diff-add">+6</span><span class="dsh-rt-diff-del">−2</span>
      </div>
      <div class="dsh-rt-diff">
        <div class="dsh-rt-diff-line" data-op="same"><span class="dsh-rt-diff-sign"> </span><span>function AuditDialog({ sessionId, t, onClose }) {</span></div>
        <div class="dsh-rt-diff-line" data-op="same"><span class="dsh-rt-diff-sign"> </span><span>  const [stats, setStats] = useState(null)</span></div>
        <div class="dsh-rt-diff-line" data-op="del"><span class="dsh-rt-diff-sign">−</span><span>  const [pattern, setPattern] = useState('')</span></div>
        <div class="dsh-rt-diff-line" data-op="add"><span class="dsh-rt-diff-sign">+</span><span>  const [pattern, setPattern] = useState('git|npm')</span></div>
        <div class="dsh-rt-diff-line" data-op="add"><span class="dsh-rt-diff-sign">+</span><span>  const [minSize, setMinSize] = useState('50')</span></div>
        <div class="dsh-rt-diff-line" data-op="same"><span class="dsh-rt-diff-sign"> </span><span>  return createElement(ModalFrame, { wide: true }, [</span></div>
        <div class="dsh-rt-diff-line" data-op="same"><span class="dsh-rt-diff-sign"> </span><span>    createElement('div', { className: 'dsh-rt-modal-head' }, [</span></div>
      </div>
    </div>
  </div>
</div>`

const dialog = (title, closeLabel, body) => `
<div class="dsh-rt-dialog-scrim">
  <div class="dsh-rt-modal-card dsh-rt-modal-card-wide">
    <div class="dsh-rt-modal-head"><span class="dsh-rt-modal-title">${title}</span><button class="dsh-rt-chip dsh-rt-modal-close">${closeLabel}</button></div>
    ${body}
  </div>
</div>`

writeFileSync('/tmp/simple-chat-edit-preview-audit.html', head('Audit') + `<div class="stage"><div class="scrim-static"></div>${dialog('Tool-call audit','Close',auditBody)}</div></body></html>`)
writeFileSync('/tmp/simple-chat-edit-preview-files.html', head('Files') + `<div class="stage"><div class="scrim-static"></div>${dialog('File versions','Close',filesBody)}</div></body></html>`)
writeFileSync('/tmp/simple-chat-edit-preview-head.html', head('Head') + `<div class="stage"><div class="dsh-rt-view" style="width:760px">
<div class="dsh-rt-timeline-head"><span class="dsh-rt-timeline-title">Manage Edits</span><code class="dsh-rt-fork-badge-code">[c-1a2b]</code><button class="dsh-rt-chip">Audit</button><button class="dsh-rt-chip">Files</button><button class="dsh-rt-chip">Refresh</button></div>
<div class="dsh-rt-view-intro"><span class="dsh-rt-intro-what">12 edits recorded · 12 shown</span><span class="dsh-rt-intro-order">newest first</span></div>
<div class="dsh-rt-restore-tools"><input type="search" class="dsh-rt-search" placeholder="Search turns or text"><select class="dsh-rt-filter"><option>All kinds</option></select><span class="dsh-rt-filter-count">12/12</span><button class="dsh-rt-chip">Select all</button><select class="dsh-rt-filter"><option>JSON</option></select><button class="dsh-rt-chip dsh-rt-chip-danger" disabled>Export 0</button></div>
</div></div></body></html>`)
console.log('wrote previews')
