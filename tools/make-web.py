#!/usr/bin/env python3
"""Builds the phone/tablet web app from the laptop app's page.
Usage: python3 tools/make-web.py /path/to/study-map-desktop
Needs the laptop project (for app/index.html and the bundled fonts)."""
import os, re, shutil, sys, time
src = sys.argv[1] if len(sys.argv) > 1 else '../study-map-desktop'
root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
h = open(os.path.join(src, 'app', 'index.html'), encoding='utf-8').read()

def rep(a, b, n=1):
    global h
    assert h.count(a) == n, (h.count(a), a[:90])
    h = h.replace(a, b)

# --- scripts: the phone sync engine replaces the laptop bridge ---
rep('<script src="desktop-shim.js"></script>', '<script src="config.js"></script>\n<script src="web-sd.js"></script>')

# --- installable on iPhone and iPad ---
rep('<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\n'
    '<meta name="apple-mobile-web-app-capable" content="yes"><meta name="mobile-web-app-capable" content="yes">\n'
    '<meta name="apple-mobile-web-app-title" content="Study Map"><meta name="apple-mobile-web-app-status-bar-style" content="default">\n'
    '<meta name="theme-color" content="#FFFFFF" media="(prefers-color-scheme: light)"><meta name="theme-color" content="#141C2A" media="(prefers-color-scheme: dark)">\n'
    '<link rel="manifest" href="manifest.webmanifest"><link rel="apple-touch-icon" href="icons/apple-touch-icon.png"><link rel="icon" href="icons/icon-192.png">')

# --- phone details: notches, home bar, sync button ---
css = """
/* ---------- phone and tablet ---------- */
body .topbar{padding-top:calc(10px + env(safe-area-inset-top));padding-left:max(14px,env(safe-area-inset-left));padding-right:max(14px,env(safe-area-inset-right))}
body{-webkit-text-size-adjust:100%}
button,.btn,.tc-main,.row .rh{touch-action:manipulation}
#smsync{position:fixed;left:max(12px,env(safe-area-inset-left));bottom:calc(12px + env(safe-area-inset-bottom));z-index:60;border:1px solid var(--line);background:var(--panel);color:var(--ink);font:500 12.5px var(--f-mono);padding:8px 14px;border-radius:99px;box-shadow:var(--shadow);opacity:0;pointer-events:none;transform:translateY(8px);transition:opacity .2s,transform .2s;max-width:calc(100vw - 24px)}
#smsync.show{opacity:1;pointer-events:auto;transform:none}
#smsync.act{background:var(--accent);border-color:var(--accent);color:var(--on-accent)}
#smsync.ok{color:var(--done)}#smsync.off{color:var(--muted)}
@media (prefers-reduced-motion:reduce){#smsync{transition:none}}
"""
i = h.rindex('</style>')
h = h[:i] + css + h[i:]

# --- menu and window wording ---
rep('data-act="datafolder">Data folder</button>', 'data-act="datafolder">Google Drive sync</button>')
rep("async function dataFolderModal(){\n", "async function dataFolderModal(){\n  if(SD.dataModal){modal(SD.dataModal(esc));return}\n")

# --- start only after this device's copy has loaded ---
rep("loadLib();document.body.classList.add('is-home');renderHome();\n})();",
    "(SD.ready||Promise.resolve()).then(()=>{loadLib();document.body.classList.add('is-home');renderHome()});\n})();")

# --- phones do not send 'beforeunload': also save when the page is hidden ---
old = "window.addEventListener('beforeunload',()=>{try{commitTyping()}catch(e){}if(loaded&&S&&curDoc&&ui._pend){try{SD.writeSync(curDoc,JSON.stringify(S),S.updatedAt)}catch(e){}}});"
rep(old, "const bye=()=>{try{commitTyping()}catch(e){}if(loaded&&S&&curDoc&&ui._pend){try{SD.writeSync(curDoc,JSON.stringify(S),S.updatedAt)}catch(e){}}};\n"
         "['beforeunload','pagehide'].forEach(ev=>window.addEventListener(ev,bye));\n"
         "document.addEventListener('visibilitychange',()=>{if(document.hidden)bye()});")

# --- offline support ---
rep('</body>', "<script>if('serviceWorker' in navigator)window.addEventListener('load',function(){navigator.serviceWorker.register('sw.js').catch(function(){})})</script>\n</body>")
open(os.path.join(root, 'index.html'), 'w', encoding='utf-8').write(h)

# --- fonts ---
fd = os.path.join(root, 'fonts')
shutil.rmtree(fd, ignore_errors=True)
shutil.copytree(os.path.join(src, 'app', 'fonts'), fd)

# --- offline cache list and version ---
fonts = sorted(os.listdir(fd))
shell = ['./', 'index.html', 'config.js', 'web-sd.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png'] + ['fonts/' + f for f in fonts]
sw = open(os.path.join(root, 'tools', 'sw.template.js'), encoding='utf-8').read()
sw = sw.replace('__VERSION__', str(int(time.time()))).replace('__SHELL__', repr(shell).replace("'", '"'))
open(os.path.join(root, 'sw.js'), 'w', encoding='utf-8').write(sw)
open(os.path.join(root, '.nojekyll'), 'w').write('')
print('web app built: index.html %d bytes, %d fonts' % (len(h), len(fonts)))
