from pathlib import Path
import json
root=Path(__file__).parent
rows=[]
for line in (root/'refs.txt').read_text(encoding='utf8').splitlines():
 if line.startswith('#'): group=line[1:];continue
 name,url,note=line.split('|');rows.append([group,name,'https://'+url,note])
assert len(set(x[2] for x in rows))==len(rows)==64
out=root.parents[1]/'智衍·画册参考站.html'
out.write_text((root/'reader.html').read_text(encoding='utf8').replace('/*DATA*/',json.dumps(rows,ensure_ascii=False)),encoding='utf8')
