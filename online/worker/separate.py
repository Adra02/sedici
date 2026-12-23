#!/usr/bin/env python3
"""Separazione MDX stessa qualita' app: 44.1k stereo, chunk 261120, overlap 25%,
passata professionale con inversione. Progresso callback JSON lines stdout."""
import argparse, json, os, sys
import numpy as np, soundfile as sf, onnxruntime as ort
CHUNK=261120; STEP=195840; NFFT=7680; HOP=1024; BINS=3072; FRAMES=256
WIN=np.hanning(NFFT).astype(np.float32)
def stft(x):
    # STFT vettorizzata (stessa matematica, niente loop Python per frame).
    pad=NFFT//2; xp=np.pad(x,(pad,pad))
    frames=np.lib.stride_tricks.sliding_window_view(xp,NFFT)[::HOP][:FRAMES]
    return np.fft.rfft(frames*WIN,n=NFFT,axis=1)[:,:BINS].T.astype(np.complex64)
def istft(spec):
    full=np.zeros((NFFT//2+1,FRAMES),dtype=np.complex64); full[:BINS]=spec
    frames=np.fft.irfft(full.T,n=NFFT,axis=1)*WIN
    y=np.zeros(CHUNK+NFFT,dtype=np.float64); norm=np.zeros(CHUNK+NFFT,dtype=np.float64)
    win2=WIN.astype(np.float64)**2
    for i in range(FRAMES):
        y[i*HOP:i*HOP+NFFT]+=frames[i]; norm[i*HOP:i*HOP+NFFT]+=win2
    y/=np.maximum(norm,1e-10)
    return y[NFFT//2:NFFT//2+CHUNK].astype(np.float32)
def main():
    ap=argparse.ArgumentParser(); ap.add_argument('input'); ap.add_argument('model'); ap.add_argument('vocal'); ap.add_argument('beat')
    ap.add_argument('--quality',default='professional'); a=ap.parse_args()
    audio,sr=sf.read(a.input,always_2d=True,dtype='float32')
    if sr!=44100: raise SystemExit('Input deve essere WAV 44100')
    if audio.shape[1]==1: audio=np.repeat(audio,2,axis=1)
    audio=audio[:,:2].T.copy(); n=audio.shape[1]
    starts=list(range(0,max(1,n),STEP))
    if starts[-1]+CHUNK<n: starts.append(n-CHUNK)
    so=ort.SessionOptions(); so.intra_op_num_threads=max(1,min(4,os.cpu_count() or 2)); so.inter_op_num_threads=1
    so.graph_optimization_level=ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    sess=ort.InferenceSession(a.model,sess_options=so,providers=['CPUExecutionProvider'])
    vocal=np.zeros_like(audio); weight=np.zeros(n,dtype=np.float32)
    fade=np.ones(CHUNK,dtype=np.float32); ov=CHUNK-STEP
    ramp=(0.5-0.5*np.cos(np.linspace(0,np.pi,ov))).astype(np.float32)
    for idx,start in enumerate(starts):
        mix=np.zeros((2,CHUNK),dtype=np.float32); seg=audio[:,start:start+CHUNK]; mix[:,:seg.shape[1]]=seg
        def run(sign):
            specs=[stft(mix[ch]*sign) for ch in range(2)]
            inp=np.empty((1,4,BINS,FRAMES),dtype=np.float32)
            for ch in range(2): inp[0,ch*2]=specs[ch].real; inp[0,ch*2+1]=specs[ch].imag
            out=sess.run(None,{sess.get_inputs()[0].name:inp})[0][0]
            return np.stack([istft(out[ch*2]+1j*out[ch*2+1]) for ch in range(2)])
        voc=run(1)
        if a.quality in ('professional','professionale'): voc=0.5*voc-0.5*run(-1)
        w=fade.copy()
        if idx>0: w[:ov]*=ramp
        if idx<len(starts)-1: w[-ov:]*=ramp[::-1]
        end=min(n,start+CHUNK); length=end-start
        vocal[:,start:end]+=voc[:,:length]*w[:length]; weight[start:end]+=w[:length]
        print(json.dumps({'phase':f'Separo voce e beat · blocco {idx+1}/{len(starts)}','ratio':.10+.55*(idx+1)/len(starts),'block':idx+1,'blocks':len(starts)}),flush=True)
    vocal/=np.maximum(weight,1e-6)
    beat=audio-vocal
    sf.write(a.vocal,vocal.T,44100,subtype='FLOAT'); sf.write(a.beat,beat.T,44100,subtype='FLOAT')
    print(json.dumps({'phase':'Separazione completata','ratio':.65,'vocalPeak':float(np.max(np.abs(vocal))),'beatPeak':float(np.max(np.abs(beat)))}),flush=True)
if __name__=='__main__': main()
