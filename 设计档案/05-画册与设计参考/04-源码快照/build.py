from pathlib import Path
import re,base64
here=Path(__file__).resolve().parent
base=here.parents[1]
src=base/'ai-learning-platform/设计档案/智衍样本库04'
def read(p):return p.read_text(encoding='utf8')
def replace(s,a,b):
    assert s.count(a)==1,a
    return s.replace(a,b)
def splice(s,a,b,v):
    i=s.index(a);return s[:i]+v+s[s.index(b,i):]
html=read(src/'index.html').replace('04「墨与纸」','05「墨与纸 · 画册」')
html=splice(html,'    <button class="zy-btn zy-btn--text','    <button class="zy-btn zy-btn--icon','    <button class="zy-btn zy-btn--text zy-btn--sm tone" data-act="tone" aria-haspopup="dialog" aria-label="画册配色"><i></i><span>随作</span></button>\n')
css=read(src/'fonts.css')
css=re.sub(r'url\(([^)]+)\)',lambda m:'url(data:font/woff2;base64,'+base64.b64encode((src/m[1]).read_bytes()).decode()+')',css)
css+='\n'+read(src/'zy.css')+'\n'+read(src/'pages.css')+'\n'+read(here/'book.css')
html=splice(html,'<link rel="stylesheet"','</head>','<style>'+css+'</style>\n')
art=splice(read(src/'art.js'),'    rain(id) {','    // 研究',read(here/'rain.js'))
js=read(src/'app.js').replace('zy04','zy05').replace('视觉库　·　04','画册　·　05').replace('界面只用墨色深浅，颜色留给作品。','环境色随作品变化，封面保留原色。').replace('随风格','标准')
js=splice(js,'  return `<div class="folio"','  <section class="hero">','  return `${folio(p)}\n')
js=splice(js,'    <figure>${plate(p)}','  </section>','    ${cover(p)}\n')
js=js.replace('p.t.length > 8','p.t.length > 5').replace('继续创作　·　${p.k}','${p.k}　 /　继续创作')
js=splice(js,'\'<a class="zy-link" id="pui"','\')}<div class="flags"><div class="zy-seg"',"'<button class=\"zy-link\" data-act=\"tone\">画册配色 →</button>")
js=splice(js,'function syncLab()', 'const still =','').replace('syncLab();','light();')
js=splice(js,"    case 'switch':", "    case 'cycle':",read(here/'actions.js'))
js=splice(js,"    case 'lang':",'  }\n});','')
js=splice(js,'function setLang(',"window.addEventListener('hashchange'",'')
js=js.replace("root.dataset.lang = saved.l || 'book';","root.dataset.lang = 'book';").replace("if (route === 'library') render(false);", "light(); if (route === 'library') render(false);")
js=js[:js.index("$('[data-act=lang]')")]+read(here/'book.js')+'\nrender(false);'
html=splice(html,'<script src="art.js"','</body>','<script>'+art+'\n'+js+'</script>\n')
(base/'智衍·墨与纸05·画册.html').write_text(html,encoding='utf8')
