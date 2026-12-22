#!/usr/bin/env python3
import argparse,json,re,unicodedata,wave
from vosk import Model,KaldiRecognizer
ap=argparse.ArgumentParser();ap.add_argument('wav');ap.add_argument('model');ap.add_argument('lyrics');ap.add_argument('out');a=ap.parse_args()
text=open(a.lyrics,encoding='utf8').read().lower()
words=[]
for w in re.findall(r"[a-zàèéìòù']+",text):
    w=unicodedata.normalize('NFKD',w).encode('ascii','ignore').decode().replace("'","")
    if w and w not in words:words.append(w)
wf=wave.open(a.wav);rec=KaldiRecognizer(Model(a.model),wf.getframerate(),json.dumps(words+['[unk]']))
rec.SetWords(True);out=[];unknown=[]
while True:
    data=wf.readframes(4000)
    if not data:break
    if rec.AcceptWaveform(data):
        r=json.loads(rec.Result());out+=r.get('result',[])
r=json.loads(rec.FinalResult());out+=r.get('result',[])
recognized=[{'word':str(x.get('word') or ''),'start':float(x.get('start') or 0),'end':float(x.get('end') or 0),'conf':float(x.get('conf') or 0)} for x in out if isinstance(x,dict) and x.get('word') and x.get('word')!='[unk]']
unknown=[str(x.get('word')) for x in out if isinstance(x,dict) and x.get('word')=='[unk]']
json.dump({'words':recognized,'unknownWords':unknown,'engine':'Vosk offline sul worker privato','model':'vosk-model-small-it-0.22'},open(a.out,'w'))
print(json.dumps({'phase':'Testo collegato alla voce online','ratio':.72,'words':len(recognized)}))
