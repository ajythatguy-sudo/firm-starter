type Change = { effective: string; appliesTo: string; description: string }
const changes: Change[] = []
function escapeText(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}
export const TIMELINE_HTML = `<!doctype html><html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Rule change log</title>
<style>
body{font:16px/1.55 system-ui;background:#101116;color:#f6f5ef;max-width:850px;margin:7vh auto;padding:0 6vw}
small{color:#ed8598;letter-spacing:.1em}h1{font-size:2.3rem;line-height:1.1}
article{border-top:1px solid #33353a;padding:24px 0}p{color:#bec1c9}time{font-variant-numeric:tabular-nums}
</style></head><body><small>OPERATIONS / ACCOUNT POLICY</small>
<h1>Rule change log</h1>
${changes.length === 0
  ? '<p>No approved changes recorded. Add effective dates, affected accounts and the approved change to the release notes in this module.</p>'
  : changes.map(c => `<article><time>${escapeText(c.effective)}</time><h2>${escapeText(c.appliesTo)}</h2><p>${escapeText(c.description)}</p></article>`).join('')}
</body></html>`
