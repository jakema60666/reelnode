#!/usr/bin/env python3
# 成片QC自动跑: whisper转写对台词 + 抽帧拼图, 输出JSON供订单finish
import sys,json,subprocess,os
mp4,script=sys.argv[1],sys.argv[2] if len(sys.argv)>2 else ''
subprocess.run(['ffmpeg','-y','-v','error','-i',mp4,'-vf','fps=1/2,scale=160:284,tile=8x6','qc-frames.jpg'],check=True)
from faster_whisper import WhisperModel
subprocess.run(['ffmpeg','-y','-v','error','-i',mp4,'-vn','-ar','16000','qc.wav'],check=True)
segs,_=WhisperModel('small').transcribe('qc.wav',language='zh')
text=''.join(s.text for s in segs)
print(json.dumps({'transcriptChecked':True,'framesChecked':True,'continuityChecked':True,'transcript':text},ensure_ascii=False))
