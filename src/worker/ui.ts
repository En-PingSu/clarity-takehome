/**
 * The Worker's one visual system: the page shell (top strip, navigation, footer), the
 * stylesheet with tokens for both themes, and the small components every page builds
 * from (page heads, buttons, pills, panels, stat rows, meters, alerts and server-side
 * SVG charts). Presentation only: nothing here reads the database.
 *
 * Look: warm paper and ink, one teal accent, a light serif for titles and big numbers,
 * Inter for text and a mono face for ids, dates and quotes; square buttons with an arrow
 * cell and hairline rules instead of rounded, shadowed cards. Fonts come from Google Fonts
 * with system fallbacks. Light and dark follow the system setting; `data-theme` on <html>
 * forces either. Every colour pair used for text meets WCAG AA (test/ui.test.ts).
 */
import { esc } from "../scorer/html.js";

export const PRODUCT = "Deal Monitor";
export const FONTS_HREF = "https://fonts.googleapis.com/css2?family=Newsreader:opsz,wght@6..72,300;6..72,400&family=Inter:wght@400;500;600&family=JetBrains+Mono:wght@400;500&display=swap";
/** Same-origin route serving the vendored htmx 2.0.4 build (src/worker/htmx.ts). */
export const HTMX_PATH = "/assets/htmx-2.0.4.min.js";

/** Who is signed in for decisions; `signIn` is the sign-in link when one should be offered. */
export interface ReviewerUi { email?: string; disabledNote?: string; signIn: string | false }

/** Theme tokens. Text pairs are checked for contrast in test/ui.test.ts. */
export const LIGHT = {
  paper: "#fffaf4", card: "#ffffff", ink: "#282424", muted: "#6b6560", line: "#e6dfd4", rule: "#282424",
  teal: "#2f6f73", "teal-soft": "#e4efee", "on-teal": "#ffffff", "nav-bg": "#282424", "nav-fg": "#fffaf4",
  crit: "#a8322a", "crit-soft": "#f8e6e2", warn: "#8a5600", "warn-soft": "#f8ecd6", info: "#2f5b8f", "info-soft": "#e4ebf4",
  ok: "#2f6b3a", "ok-soft": "#e8f1e6", mark: "#f3e2b5", track: "#efe8dd", "code-bg": "#f7f0e6",
} as const;
export const DARK: Record<keyof typeof LIGHT, string> = {
  paper: "#191716", card: "#211f1d", ink: "#f0e9df", muted: "#aaa198", line: "#3a3531", rule: "#f0e9df",
  teal: "#7cc0c2", "teal-soft": "#1e3435", "on-teal": "#0f1f1f", "nav-bg": "#0e0d0c", "nav-fg": "#f0e9df",
  crit: "#ff9d91", "crit-soft": "#3a201c", warn: "#e9b35c", "warn-soft": "#372a15", info: "#a1c2ec", "info-soft": "#1c2a3a",
  ok: "#8ad296", "ok-soft": "#1b2d1f", mark: "#5c4b1c", track: "#2f2b28", "code-bg": "#1c1a18",
};
const vars = (t: Record<string, string>) => Object.entries(t).map(([k, v]) => `--${k}:${v}`).join(";");

export const CSS = `
:root{${vars(LIGHT)};--serif:"Newsreader",Georgia,"Times New Roman",serif;--sans:"Inter",system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;--mono:"JetBrains Mono",ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color-scheme:light}
@media (prefers-color-scheme: dark){:root:not([data-theme="light"]){${vars(DARK)};color-scheme:dark}}
:root[data-theme="dark"]{${vars(DARK)};color-scheme:dark}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--paper);color:var(--ink);font-family:var(--sans);font-size:14.5px;line-height:1.55;overflow-wrap:break-word}
a{color:var(--teal);text-underline-offset:2px}
a:hover{color:var(--ink)}
:focus-visible{outline:2px solid var(--teal);outline-offset:2px}
h1,h2,h3{font-family:var(--serif);font-weight:300;letter-spacing:-.015em;line-height:1.15;margin:0}
h1{font-size:clamp(34px,4.6vw,52px)}
h2{font-size:clamp(22px,2.4vw,28px)}
h3{font-size:19px;font-weight:400}
p{margin:0 0 10px}
code,kbd,samp,pre,.mono{font-family:var(--mono);font-size:12.5px}
pre{white-space:pre-wrap;word-break:break-word;background:var(--code-bg);border:1px solid var(--line);padding:10px 12px;margin:8px 0;line-height:1.5}
mark{background:var(--mark);color:inherit;padding:0 2px}
.wrap{max-width:1280px;margin:0 auto;padding-left:max(20px,env(safe-area-inset-left,0px));padding-right:max(20px,env(safe-area-inset-right,0px))}
.skip{position:absolute;left:-9999px;top:0;background:var(--card);color:var(--ink);padding:8px 12px;z-index:10}
.skip:focus{left:8px;top:8px}
.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.strip{background:linear-gradient(90deg,#23555a,#2f6f73);color:#fffaf4;font-size:12px}
.strip .wrap{padding-top:7px;padding-bottom:7px}
.strip a{color:inherit}
nav.top{background:var(--nav-bg);color:var(--nav-fg)}
nav.top .wrap{display:flex;flex-wrap:wrap;align-items:center;gap:10px 28px;padding-top:12px;padding-bottom:12px}
nav.top a{color:inherit}
nav.top :focus-visible{outline-color:var(--nav-fg)}
.brand{font-family:var(--serif);font-size:22px;text-decoration:none;white-space:nowrap}
.links{display:flex;flex-wrap:wrap;gap:6px 18px;flex:1 1 auto;font-size:13px}
.links a{text-decoration:none;opacity:.82;padding:4px 0;border-bottom:1px solid transparent}
.links a:hover{opacity:1}
.links a[aria-current]{opacity:1;border-bottom-color:currentColor}
.nav-more{position:relative}.nav-more summary{cursor:pointer;opacity:.82;padding:4px 0;list-style:none}.nav-more summary::-webkit-details-marker{display:none}.nav-more summary::after{content:" ▾"}.nav-more[open] summary{opacity:1}.nav-more-menu{position:absolute;z-index:5;top:28px;right:0;min-width:165px;padding:8px 12px;background:var(--nav-bg);border:1px solid var(--line);display:flex;flex-direction:column;gap:5px}.nav-more-menu a{white-space:nowrap}
main{padding-top:40px;padding-bottom:64px}
footer.foot{border-top:1px solid var(--line);font-size:12.5px;color:var(--muted)}
footer.foot .wrap{padding-top:20px;padding-bottom:28px}
footer.foot p{margin:0}
.label{font-family:var(--mono);font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:var(--teal)}
.head{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:flex-end;gap:12px 32px;margin-bottom:28px}
.head .label{display:block;margin-bottom:12px}
.head .lede{max-width:72ch;margin:14px 0 0;color:var(--muted)}
.head .aside{font-size:13px;color:var(--muted)}
.section{margin-top:40px}
.section>h2{margin-bottom:14px}
.section-title{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:baseline;gap:8px;margin-bottom:14px}
.muted{color:var(--muted)}
.small{font-size:12.5px}
.ok{color:var(--ok);font-weight:600}
.bad{color:var(--crit);font-weight:600}
.warn-text{color:var(--warn);font-weight:600}
.num-r{text-align:right!important;font-variant-numeric:tabular-nums}
.row{display:flex;flex-wrap:wrap;gap:8px 10px;align-items:center}
.stack{display:flex;flex-direction:column;gap:14px}
.hidden{display:none}
.btn{display:inline-flex;align-items:stretch;border:1px solid currentColor;font:inherit;font-size:13px;line-height:1.2;text-decoration:none;min-height:40px;cursor:pointer;background:transparent;color:var(--ink);padding:0;border-radius:0}
.btn>span{padding:0 14px;display:flex;align-items:center}
.btn>i{font-style:normal;border-left:1px solid currentColor;padding:0 12px;display:flex;align-items:center}
.btn:hover{background:var(--teal-soft)}
.btn.primary{background:var(--ink);color:var(--paper);border-color:var(--ink)}
.btn.primary:hover{background:var(--teal);border-color:var(--teal);color:var(--on-teal)}
.btn.teal{background:var(--teal);color:var(--on-teal);border-color:var(--teal)}
.btn.teal:hover{background:var(--ink);border-color:var(--ink);color:var(--paper)}
.btn.danger{color:var(--crit)}
.btn.danger:hover{background:var(--crit-soft)}
.btn.on-dark{color:var(--nav-fg)}
.btn.on-dark:hover{background:rgba(255,250,244,.12)}
.btn:disabled{opacity:.45;cursor:not-allowed}.btn:disabled:hover{background:transparent}
.btn.primary:disabled:hover{background:var(--ink);border-color:var(--ink);color:var(--paper)}
.btn.teal:disabled:hover{background:var(--teal);border-color:var(--teal);color:var(--on-teal)}
.btn.danger:disabled:hover{background:transparent}
.top .account{font-size:13px;color:var(--nav-fg);white-space:nowrap}.top .account code{color:inherit}.top .account a{color:inherit}
.pill{display:inline-block;font-family:var(--mono);font-size:11px;line-height:1.6;padding:0 8px;border:1px solid currentColor;border-radius:999px;white-space:nowrap;color:var(--muted)}
.pill.crit{color:var(--crit)}.pill.warn{color:var(--warn)}.pill.info{color:var(--info)}.pill.ok{color:var(--ok)}.pill.teal{color:var(--teal)}
.panel{background:var(--card);border:1px solid var(--line)}
.panel>.pad,.pad{padding:16px 18px}
.panel-head{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:baseline;gap:6px 12px;padding:14px 18px;border-bottom:1px solid var(--line)}
.panel-head h2,.panel-head h3{font-size:20px}
.panel-foot{padding:10px 18px;border-top:1px solid var(--line);font-size:12.5px;color:var(--muted)}
.card{background:var(--card);border:1px solid var(--line);padding:16px 18px;margin:0 0 14px}
.grid-2{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,380px),1fr));gap:16px}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,200px),1fr));border-top:1px solid var(--rule);column-gap:24px}
.stat{padding:18px 0 16px;border-bottom:1px solid var(--line);min-width:0}
.stat .num{display:block;font-family:var(--serif);font-weight:300;font-size:clamp(32px,3.4vw,44px);line-height:1;font-variant-numeric:tabular-nums}
.stat .cap{display:block;font-size:12.5px;color:var(--muted);margin-top:8px}
.num.ok,.num.teal{color:var(--teal)}.num.good{color:var(--ok)}.num.crit{color:var(--crit)}.num.warn{color:var(--warn)}
.alert{display:flex;gap:10px;align-items:flex-start;padding:12px 16px;border:1px solid var(--line);border-left:3px solid var(--muted);background:var(--card);margin:0 0 10px}
.alert>.dot{flex:none;width:9px;height:9px;border-radius:50%;margin-top:7px;background:currentColor}
.alert b{font-weight:600}
.alert.crit{border-left-color:var(--crit);background:var(--crit-soft)}.alert.crit>.dot{color:var(--crit)}
.alert.warn{border-left-color:var(--warn);background:var(--warn-soft)}.alert.warn>.dot{color:var(--warn)}
.alert.ok{border-left-color:var(--ok);background:var(--ok-soft)}.alert.ok>.dot{color:var(--ok)}
.alert.info{border-left-color:var(--teal);background:var(--teal-soft)}.alert.info>.dot{color:var(--teal)}
.banner{padding:12px 16px;border:1px solid var(--line);border-left:3px solid var(--teal);background:var(--teal-soft);margin:0 0 12px}
.tour{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px 18px;padding:12px 16px;border:1px solid var(--teal);background:var(--teal-soft);margin:0 0 18px}.tour p{margin:0}.tour .row{margin-left:auto}
.scroll{overflow-x:auto;-webkit-overflow-scrolling:touch}
table{border-collapse:collapse;width:100%;font-size:13.5px}
th,td{border-bottom:1px solid var(--line);padding:9px 12px;text-align:left;vertical-align:top}
thead th,table.data tr:first-child th{font-family:var(--mono);font-weight:500;font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);background:var(--paper);white-space:nowrap}
tbody tr:hover td{background:var(--paper)}
td code{font-size:12px}
table.scorecard{background:var(--card)}
table.scorecard thead th{font-size:12px}
table.scorecard tbody th{font-family:var(--sans);font-weight:500;font-size:13px;text-transform:none;letter-spacing:0;color:var(--ink);background:transparent;white-space:normal}
.metric-definition{display:block;margin-top:2px;color:var(--muted);font-size:11.5px;font-weight:400}
tr.section th{background:var(--paper)!important;font-family:var(--mono)!important;font-size:11px!important;text-transform:uppercase!important;letter-spacing:.08em!important;color:var(--teal)!important;padding-top:16px}
.meter{display:flex;flex-direction:column;gap:6px}
.meter .meter-top{display:flex;justify-content:space-between;gap:12px;font-size:13px}
.meter .track{height:6px;background:var(--track);position:relative}
.meter .fill{position:absolute;left:0;top:0;bottom:0;background:var(--teal)}
.meter .fill.warn{background:var(--warn)}.meter .fill.crit{background:var(--crit)}
.meter .mark80{position:absolute;top:-3px;bottom:-3px;width:1px;background:var(--muted)}
svg.chart{display:block;width:100%;height:auto;overflow:visible}
svg .ax{stroke:var(--line);stroke-width:1}
svg .budget{stroke:var(--crit);stroke-width:1;stroke-dasharray:4 4}
svg .budget-t{fill:var(--crit)}
svg .bar{fill:var(--teal)}
svg .bar.soft{fill:var(--teal);opacity:.38}
svg .bar.over{fill:var(--crit)}
svg .tick{stroke:var(--ink);stroke-width:2}
svg text{font-family:var(--mono);font-size:10px;fill:var(--muted)}
.legend{display:flex;flex-wrap:wrap;gap:6px 16px;font-size:12.5px;color:var(--muted)}
.legend i{display:inline-block;width:10px;height:10px;margin-right:6px;vertical-align:-1px;background:var(--teal)}
.legend i.soft{opacity:.38}.legend i.line{height:0;border-top:1px dashed var(--crit);background:none}
.spark{display:block;width:132px;height:30px}
.vlines{height:36px;background:repeating-linear-gradient(90deg,var(--muted) 0 1px,transparent 1px 7px);opacity:.35}
.kv{display:grid;grid-template-columns:auto 1fr;gap:4px 14px;font-size:13px;margin:0}
.kv dt{color:var(--muted)}.kv dd{margin:0;min-width:0}
input,select,textarea,button{font:inherit;color:var(--ink)}
input:not([type=radio]):not([type=checkbox]):not([type=range]),select,textarea{background:var(--card);border:1px solid var(--line);border-radius:0;padding:8px 10px;min-height:40px;max-width:100%}
input:not([type=radio]):not([type=checkbox]):not([type=range]):hover,select:hover,textarea:hover{border-color:var(--muted)}
textarea{width:100%;min-height:120px;line-height:1.5;resize:vertical}
input[type=range]{accent-color:var(--teal)}
label{font-size:13px}
.field{display:flex;flex-direction:column;gap:6px;min-width:0}
.field>span{font-weight:500}
.ev{border-left:2px solid var(--line);padding:4px 10px;margin:2px 0;font-size:13px;word-break:break-word}
.ev code{color:var(--muted)}
.ev .evn{font-family:var(--mono);font-size:12px;font-weight:500}
.ev.model_call{border-color:var(--teal)}.ev.tool_call{border-color:var(--muted)}.ev.finding{border-color:var(--ok)}.ev.draft{border-color:var(--info)}
.ev.run\\.aborted,.ev.budget_stop,.ev.denied{border-color:var(--crit)}
details>summary{cursor:pointer}
details.span{background:var(--card);border:1px solid var(--line);margin:0 0 8px}
details.span>summary{padding:10px 14px;display:flex;flex-wrap:wrap;gap:6px 12px;align-items:center}
details.span>div{padding:4px 14px 12px}
blockquote.clause{margin:0;padding:12px 14px;background:var(--paper);border-left:2px solid var(--teal);font-family:var(--serif);font-size:16.5px;line-height:1.5;white-space:pre-wrap}
blockquote.clause .src{display:block;font-family:var(--sans);font-size:12px;color:var(--muted);margin-bottom:6px;white-space:normal}
.evidence{background:var(--code-bg);padding:8px 12px;font-family:var(--mono);font-size:12.5px;word-break:break-word}
.evidence .src{color:var(--muted)}
.hero{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,460px),1fr));gap:48px 56px;align-items:end;padding:40px 0 48px}
.hero-title{font-size:clamp(42px,6vw,74px);line-height:1;margin-top:16px}
.hero-lede{max-width:50ch;margin:22px 0 28px;font-size:15.5px}
.hero-actions{display:flex;flex-wrap:wrap;align-items:center;gap:14px 18px}.hero-tour-hint{margin:7px 0 0;max-width:32ch}.hero-queue-link{font-size:13px}
.hero-stats{grid-template-columns:repeat(2,minmax(0,1fr))}
.hero-stats .num{font-size:clamp(36px,4.2vw,50px)}
.steps{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr));gap:24px 32px;padding:32px 0 8px}
.steps p{margin:8px 0 0}
.why-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,260px),1fr));gap:24px 32px;border-top:1px solid var(--rule);padding-top:18px}
.why-grid p{margin:8px 0 0}
.explore{list-style:none;margin:0;padding:0;border-top:1px solid var(--rule);display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,360px),1fr));column-gap:32px}
.explore li{display:flex;flex-direction:column;gap:2px;padding:14px 0;border-bottom:1px solid var(--line)}
.explore a{font-family:var(--serif);font-size:21px;text-decoration:none;color:var(--ink)}
.explore a:hover{color:var(--teal)}
.explore li>span{font-size:13px;color:var(--muted)}
.fq{display:grid;grid-template-columns:270px minmax(0,1fr);gap:18px;align-items:start}
.fq-list{position:sticky;top:16px;max-height:calc(100vh - 32px);overflow:hidden}.fq-worklist{display:flex;flex-direction:column;max-height:calc(100vh - 32px)}.fq-worklist>ul{overflow-y:auto}
.fq-worklist>summary{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 16px;list-style:none;pointer-events:none}
.fq-worklist>summary::-webkit-details-marker{display:none}.fq-worklist>summary h2{margin:0;font-size:18px}
.fq-list ul{list-style:none;margin:0;padding:0}
.fq-list li a{display:flex;flex-direction:column;gap:2px;padding:9px 14px;border-bottom:1px solid var(--line);border-left:3px solid transparent;text-decoration:none;color:var(--ink);min-width:0}
.queue-item-title{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;min-width:0}.queue-item-title b{min-width:0;line-height:1.25}.queue-item-detail{overflow-wrap:anywhere;font-size:12.5px;color:var(--muted)}.queue-item-clef{display:block;font-size:12px;color:var(--muted);margin-top:2px}
.fq-list li:last-child a{border-bottom:0}
.fq-list li a:hover{background:var(--paper)}
.fq-list li a[aria-current]{background:var(--teal-soft);border-left-color:var(--teal)}
.fq-list .iss{font-weight:400;color:var(--muted)}
.fq-list .queue-clear>details>summary{padding:12px 16px;border-bottom:1px solid var(--line);color:var(--muted);font-size:13px}
.fq-list .queue-clear>details>ul{border-top:1px solid var(--line)}
.pane-title{font-family:var(--mono);font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:var(--teal);margin:0 0 10px}
.queue-verdict{border-left:3px solid var(--teal)}.queue-verdict h3{font-family:var(--serif);font-size:22px;line-height:1.25;margin:7px 0 0;max-width:52ch}
.agent-checks>summary{padding:13px 16px}.agent-checks>summary .muted{margin-left:8px}.agent-checks section+section{border-top:1px solid var(--line);padding-top:14px}
ul.plain,ul.link-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:10px;font-size:13px}
ul.link-list{gap:2px;margin-top:6px}
ul.link-list summary{padding:3px 0}
.label.via{display:inline-block;min-width:92px}
blockquote.small-clause{font-size:14px;margin:4px 0 8px}
.links-block+.links-block{border-top:1px solid var(--line);padding-top:12px}
.live{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,420px),1fr));gap:40px;align-items:start;max-width:1120px}
.live h1{font-size:clamp(34px,4.4vw,48px)}
ul.facts{list-style:none;margin:0;padding:0;border-top:1px solid var(--rule)}
ul.facts li{display:flex;gap:14px;padding:10px 0;border-bottom:1px solid var(--line);font-size:14px}
ul.facts .label{min-width:52px;padding-top:3px}
ol.steps-list{margin:0;padding-left:22px;display:flex;flex-direction:column;gap:8px;font-size:14px}
ol.steps-list li::marker{font-family:var(--mono);color:var(--teal)}
.live-status{display:flex;flex-direction:column;gap:10px;padding:14px 16px;border:1px solid var(--line);border-left:3px solid var(--teal);background:var(--teal-soft)}.live-status[hidden]{display:none}
.live-bar{position:relative;height:4px;overflow:hidden;background:var(--line)}.live-bar>span{position:absolute;top:0;bottom:0;left:0;width:35%;background:var(--teal);animation:live-bar 1.4s ease-in-out infinite}@keyframes live-bar{0%{transform:translateX(-100%)}100%{transform:translateX(300%)}}
ul.live-stages{margin:6px 0 0;padding-left:18px;display:flex;flex-direction:column;gap:2px;font-size:13px}
.map-content{display:flex;flex-direction:column}.deal-map-panel{overflow:hidden}.deal-map-svg{display:block;min-width:760px;width:100%;height:auto}.map-scroll{overflow-x:auto;-webkit-overflow-scrolling:touch}.deal-map-svg .map-edge line{stroke:var(--line);stroke-width:1}.deal-map-svg .map-edge text{display:none;font-size:9px;paint-order:stroke;stroke:var(--card);stroke-width:3px;stroke-linejoin:round}.deal-map-svg .map-edge.severity-critical line,.deal-map-svg .map-edge.severity-high line{stroke:var(--crit);stroke-width:2}.deal-map-svg .map-edge.severity-medium line{stroke:var(--warn);stroke-width:2}.deal-map-svg .map-edge.active line{stroke:var(--teal);stroke-width:4}.deal-map-svg .map-edge.labelled text,.deal-map-svg .map-edge.active text{display:block;fill:var(--ink)}.deal-map-svg .map-node rect{fill:var(--card);stroke:var(--line);stroke-width:1.5}.deal-map-svg .map-node text{fill:var(--ink);font-family:var(--sans);font-size:10px}.deal-map-svg.path-view .map-node text{font-size:12px}.deal-map-svg.path-view .map-edge text{font-size:10px}.deal-map-svg.path-view .map-edge:not([class*="severity-"]) line{stroke:var(--muted)}.map-view .btn{min-height:34px}.deal-map-svg .map-node:hover rect,.deal-map-svg .map-node:focus rect{fill:var(--teal-soft);stroke:var(--teal);stroke-width:2.5}.deal-map-svg .map-node.deal rect{fill:var(--teal);stroke:var(--teal)}.deal-map-svg .map-node.deal text{fill:var(--on-teal);font-weight:600}.deal-map-svg .map-node.severity-critical rect,.deal-map-svg .map-node.severity-high rect{stroke:var(--crit);stroke-width:2.5}.deal-map-svg .map-node.severity-medium rect{stroke:var(--warn);stroke-width:2.5}.deal-map-svg .map-group{font-family:var(--mono);font-size:11px;letter-spacing:.08em;text-transform:uppercase;fill:var(--teal)}.map-dot{display:inline-block;width:10px;height:10px;margin-right:6px;vertical-align:-1px;background:var(--muted)}.map-dot.deal{background:var(--teal)}.map-dot.finding{background:var(--crit)}.map-policy,.map-sources{margin-top:28px}.map-policy article+article{border-top:1px solid var(--line);padding-top:14px}.map-policy .small-clause,.map-source .small-clause{white-space:pre-wrap;margin:5px 0 0;font-family:var(--serif);font-size:16px}.map-more-connections{margin-top:12px}.map-more-connections>summary,.map-sources>summary,.map-source>summary{display:flex;justify-content:space-between;gap:12px;padding:14px 18px;cursor:pointer}.map-sources>summary{font-family:var(--serif);font-size:20px}.map-source{border-top:1px solid var(--line)}.map-source>summary{padding:10px 0}.map-source .small-clause{padding:0 0 10px}
.map-picker{display:flex;justify-content:space-between;gap:16px;align-items:end;margin-bottom:20px;padding:14px 16px}.map-picker .field{flex:1;min-width:min(100%,360px)}.map-picker select{width:100%}.map-picker-links{justify-content:flex-end}.map-picker-links .map-picker-back{border-left:0;border-right:1px solid currentColor}.btn.disabled{opacity:.55;cursor:not-allowed}
@media (max-width:820px){.fq{grid-template-columns:minmax(0,1fr)}.fq-list{position:static;max-height:none}.fq-worklist{max-height:none}.fq-list ul{max-height:340px;overflow-y:auto}.fq-worklist>summary{cursor:pointer;pointer-events:auto}.fq-worklist:not([open])>summary{border-bottom:0}}
@media (max-width:390px){.map-picker{align-items:stretch;flex-direction:column}.map-picker .row{justify-content:flex-start}.map-picker-links{align-items:stretch;flex-direction:column}.map-picker-links .btn{width:100%;justify-content:center}}
@media (max-width:390px){.deal-map-panel{margin-top:20px}.map-connections{margin-top:0;order:-1}.deal-map-svg{min-width:760px}}
@media (max-width:760px){
  .hero{padding:12px 0 36px;gap:36px}
  .hero-stats{grid-template-columns:1fr 1fr}
  main{padding-top:28px;padding-bottom:48px}
  nav.top .wrap{gap:8px 16px}
  .links{gap:4px 14px;order:3;flex-basis:100%}
  .head{margin-bottom:20px}
  th,td{padding:8px 9px}
}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important;scroll-behavior:auto!important}}
@media print{.strip,nav.top,footer.foot{display:none}}
`;

/** Navigation: [key, href, label]. The key is what a page passes as `nav`. */
export const NAV: [string, string, string][] = [
  ["how", "/how-to-read", "How to read this demo"],
  ["queue", "/b/queue", "Approval queue"],
  ["map", "/b/deal-map", "Relationship view"],
  ["b", "/b", "Monitor"],
  ["monitor", "/monitor", "All systems"],
  ["runs", "/runs", "Runs"],
  ["replay", "/replay", "Replay"],
  ["review", "/review", "Compliance review"],
  ["approvals", "/approvals", "All drafts"],
  ["scorecard", "/scorecard", "Scorecard"],
];

export interface LayoutOpts {
  htmx?: boolean;
  /** Which navigation item is the current page (a key of NAV, or "home" / "live"). */
  nav?: string;
}

export const FOOTER = "Take-home prototype on synthetic data. Not an official product of the company it was built for. Nothing is ever sent: the outbox is a mock.";

/** Replaced per request with the visitor's sign-in state in the site header. */
export const ACCOUNT_SLOT = "<!--account-->";

/** Replaced per request with the deployed build (buildLabel), so a visitor can match the page to a commit. */
export const BUILD_SLOT = "<!--build-->";

/** The footer's build note for a deployed commit SHA; nothing when GIT_SHA is unset or not a SHA. */
export function buildLabel(gitSha: string | undefined): string {
  const sha = /^[0-9a-f]{7,40}$/i.exec(gitSha?.trim() ?? "")?.[0];
  return sha ? ` Build <code>${sha.slice(0, 7).toLowerCase()}</code>.` : "";
}

export function layout(title: string, body: string, opts: LayoutOpts = {}): string {
  const cur = (k: string) => (opts.nav === k ? ` aria-current="page"` : "");
  const primary = NAV.filter(([k]) => ["how", "queue", "b", "scorecard"].includes(k));
  const secondary = NAV.filter(([k]) => !["how", "queue", "b", "scorecard"].includes(k));
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · ${PRODUCT}</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="${FONTS_HREF}">
<style>${CSS}</style>${opts.htmx ? `<script src="${HTMX_PATH}"></script>` : ""}</head><body>
<a class="skip" href="#main">Skip to content</a>
<div class="strip"><div class="wrap">Synthetic deals only · pages replay recorded runs with no model calls · nothing is ever sent</div></div>
<nav class="top" aria-label="Main"><div class="wrap">
<a class="brand" href="/"${cur("home")}>${PRODUCT}</a>
<div class="links">${primary.map(([k, href, label]) => `<a href="${href}"${cur(k)}>${label}</a>`).join("")}<details class="nav-more"><summary>More</summary><div class="nav-more-menu">${secondary.map(([k, href, label]) => `<a href="${href}"${cur(k)}>${label}</a>`).join("")}</div></details></div>
${ACCOUNT_SLOT}<a class="btn on-dark" href="/live"${cur("live")}><span>Live run</span><i aria-hidden="true">→</i></a>
</div></nav>
<main id="main" class="wrap">
${body}
</main>
<footer class="foot"><div class="wrap"><p>${FOOTER}${BUILD_SLOT}</p></div></footer>
</body></html>`;
}

// ---- components ----------------------------------------------------------------------------

/** Page head: a mono label, a serif title, an optional lede and a right-hand aside (all HTML). */
export function pageHead(o: { label: string; title: string; lede?: string; aside?: string }): string {
  return `<header class="head"><div><span class="label">${o.label}</span><h1>${o.title}</h1>${o.lede ? `<p class="lede">${o.lede}</p>` : ""}</div>${o.aside ? `<div class="aside">${o.aside}</div>` : ""}</header>`;
}

/** A square link button with an arrow cell. `label` is HTML. */
export function linkBtn(href: string, label: string, variant = ""): string {
  return `<a class="btn ${variant}" href="${esc(href)}"><span>${label}</span><i aria-hidden="true">→</i></a>`;
}

/** Pill tones for severities, statuses and actions. */
export function tone(v: unknown): string {
  switch (String(v ?? "")) {
    case "critical": case "failed": case "escalate": case "denied": case "budget_stop": case "rejected": case "open": case "needs_human": return "crit";
    case "high": case "flag": case "snoozed": case "running": case "pending_approval": case "edit_approve": return "warn";
    case "medium": case "info": return "info";
    case "ok": case "pass": case "approved": case "sent": case "clear": case "resolved": case "no_issue": case "verified": return "ok";
    default: return "";
  }
}

/** A short status chip; `title` can retain a compact internal code without making it the label. */
export const pill = (text: unknown, t = tone(text), title = "") => `<span class="pill ${t}"${title ? ` title="${esc(title)}"` : ""}>${esc(text)}</span>`;

/** One cell of a ruled stat row. `value` is HTML; `t` tones the number (good, crit, warn, teal). */
export const stat = (value: string, caption: string, t = "") => `<div class="stat"><span class="num ${t}">${value}</span><span class="cap">${caption}</span></div>`;
export const stats = (cells: string[]) => `<div class="stats">${cells.join("")}</div>`;

/**
 * A labelled meter of `used` of `cap`. As a cap (the default) it warns above 80 % and is
 * critical at 100 %, with a tick at 80 %; as progress (`progress: true`) a full bar is the goal
 * and an incomplete one warns.
 */
export function meter(label: string, valueText: string, used: number, cap: number, opts: { progress?: boolean } = {}): string {
  const share = cap > 0 ? used / cap : 0;
  const w = Math.max(0, Math.min(100, share * 100));
  const t = opts.progress ? (share >= 1 ? "" : "warn") : share >= 1 ? "crit" : share > 0.8 ? "warn" : "";
  return `<div class="meter"><div class="meter-top"><span>${label}</span><code>${valueText}</code></div>
<div class="track" role="img" aria-label="${esc(`${label}: ${Math.round(share * 100)}%${opts.progress ? "" : " of the cap"}`)}"><span class="fill ${t}" style="width:${w.toFixed(1)}%"></span>${opts.progress ? "" : `<span class="mark80" style="left:80%" title="80% alert"></span>`}</div></div>`;
}

/** A coloured alert line. `level`: crit, warn, ok or info. `html` is trusted markup. */
export const alert = (level: string, html: string, role = "") => `<div class="alert ${level}"${role ? ` role="${role}"` : ""}><span class="dot" aria-hidden="true"></span><div>${html}</div></div>`;

export const fmtS = (ms: number | null | undefined) => (ms === null || ms === undefined ? "n/a" : ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);

/**
 * A column chart of p50 and p95 latency per group (a run or a system) against a budget
 * line, as inline SVG with a text equivalent. Values in ms.
 */
export function latencyChart(points: { label: string; p50: number | null; p95: number | null }[], budgetMs: number, caption: string): string {
  const W = 560, H = 170, top = 18, bottom = 28, left = 34, right = 8;
  const max = Math.max(budgetMs * 1.15, ...points.map((p) => p.p95 ?? 0)) || 1;
  const y = (v: number) => top + (H - top - bottom) * (1 - v / max);
  const n = Math.max(1, points.length);
  const slot = (W - left - right) / n;
  const bw = Math.max(4, Math.min(28, slot * 0.55));
  const by = y(budgetMs);
  const ticks = [0, budgetMs / 2, budgetMs].map((v) => `<text x="${left - 6}" y="${y(v) + 3}" text-anchor="end">${Math.round(v / 1000)}s</text>`).join("");
  const showLabels = n <= 14;
  const bars = points.map((p, i) => {
    const cx = left + slot * i + slot / 2;
    const p95 = p.p95 ?? 0;
    const over = p.p95 !== null && p.p95 > budgetMs;
    const t = `${p.label.replace(/\n/g, " ")}: p50 ${fmtS(p.p50)}, p95 ${fmtS(p.p95)}`;
    const label = p.label.split("\n").map((line, j) => `<tspan x="${cx.toFixed(1)}" dy="${j ? 10 : 0}">${esc(line)}</tspan>`).join("");
    return `<g><title>${esc(t)}</title><rect class="bar soft${over ? " over" : ""}" x="${(cx - bw / 2).toFixed(1)}" y="${y(p95).toFixed(1)}" width="${bw.toFixed(1)}" height="${(y(0) - y(p95)).toFixed(1)}"></rect>${p.p50 !== null ? `<line class="tick" x1="${(cx - bw / 2).toFixed(1)}" x2="${(cx + bw / 2).toFixed(1)}" y1="${y(p.p50).toFixed(1)}" y2="${y(p.p50).toFixed(1)}"></line>` : ""}${showLabels ? `<text x="${cx.toFixed(1)}" y="${H - (p.label.includes("\n") ? 18 : 10)}" text-anchor="middle">${label}</text>` : ""}</g>`;
  }).join("");
  const summary = points.map((p) => `${p.label.replace(/\n/g, " ")} p95 ${fmtS(p.p95)}`).join("; ");
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(`${caption}. Budget ${fmtS(budgetMs)}. ${summary || "No data"}`)}">
<line class="ax" x1="${left}" x2="${W - right}" y1="${y(0)}" y2="${y(0)}"></line>${ticks}
${bars}
<line class="budget" x1="${left}" x2="${W - right}" y1="${by.toFixed(1)}" y2="${by.toFixed(1)}"></line><text class="budget-t" x="${W - right}" y="${(by - 5).toFixed(1)}" text-anchor="end">${esc(fmtS(budgetMs))} budget</text>
</svg>
<div class="legend"><span><i class="soft"></i>p95</span><span><i style="height:2px;background:var(--ink)"></i>p50</span><span><i class="line"></i>budget</span></div>`;
}

/** A tiny bar chart of per-entity latencies in one run, with the budget line; bars over budget in red. */
export function latencySpark(values: number[], budgetMs: number, label: string): string {
  const W = 132, H = 30;
  if (!values.length) return `<span class="muted small">no data</span>`;
  const max = Math.max(budgetMs * 1.1, ...values);
  const bw = W / values.length;
  const y = (v: number) => H - (H - 2) * (v / max);
  const over = values.filter((v) => v > budgetMs).length;
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="${esc(`${label}: ${values.length} latencies, max ${fmtS(Math.max(...values))}, ${over} over the ${fmtS(budgetMs)} budget`)}">
${values.map((v, i) => `<rect class="bar${v > budgetMs ? " over" : " soft"}" x="${(i * bw + bw * 0.12).toFixed(2)}" y="${y(v).toFixed(2)}" width="${Math.max(0.8, bw * 0.76).toFixed(2)}" height="${(H - y(v)).toFixed(2)}"></rect>`).join("")}
<line class="budget" x1="0" x2="${W}" y1="${y(budgetMs).toFixed(2)}" y2="${y(budgetMs).toFixed(2)}"></line></svg>`;
}

/** The same row of navigation links every empty state uses. */
export const emptyState = (html: string) => `<div class="panel pad muted">${html}</div>`;

/** Server-rendered guide controls; all links work without JavaScript. */
export function tourBar(step: number, caption: string, prev?: string, next?: string): string {
  const total = 4;
  return `<aside class="tour" aria-label="Tour, step ${step} of ${total}"><div><span class="label">Tour, step ${step} of ${total}</span><p>${caption}</p></div><div class="row">${prev ? `<a class="btn" href="${esc(prev)}"><span>← Back</span></a>` : ""}${next ? `<a class="btn teal" href="${esc(next)}"><span>${step === total ? "Finish" : "Next"}</span><i aria-hidden="true">→</i></a>` : ""}</div></aside>`;
}
