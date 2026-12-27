import wave, pathlib
d=pathlib.Path(r'D:\zjc20\Documents\computer\siri\tests\wake\fixtures')
def concat(src, dst, lead_ms, tail_ms):
    with wave.open(str(src),'rb') as r:
        params=r.getparams(); frames=r.readframes(r.getnframes())
    unit=params.sampwidth*params.nchannels*params.framerate//1000
    with wave.open(str(dst),'wb') as w:
        w.setparams(params); w.writeframes(b'\x00'*(unit*lead_ms)+frames+b'\x00'*(unit*tail_ms))
    print(dst.name, 'lead', lead_ms, 'tail', tail_ms)
concat(d/'siri-question-zh.wav', d/'siri-question-loop.wav', 1100, 12000)
concat(d/'siri-hi-sapi.wav', d/'siri-only-loop.wav', 1100, 12000)
