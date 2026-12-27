import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { STTClient } from '../../src/voice/stt.mjs'
import { extractPcm16 } from '../../src/voice/wav.mjs'
function resample16(pcm, inRate){
  const inN=pcm.length/2, outN=Math.round(inN*16000/inRate), out=Buffer.alloc(outN*2); const ratio=inRate/16000
  for(let i=0;i<outN;i++){ const pos=i*ratio; const i0=Math.floor(pos), i1=Math.min(inN-1,i0+1), f=pos-i0; const a=pcm.readInt16LE(i0*2), b=pcm.readInt16LE(i1*2); out.writeInt16LE(Math.max(-32768,Math.min(32767,Math.round(a+(b-a)*f))), i*2) }
  return out
}
const dir=path.resolve('tests/wake/fixtures')
const stt=new STTClient({ idleTimeoutMs: 60000 })
console.log('warming')
await stt.start()
for(const f of readdirSync(dir).filter(f=>f.endsWith('.wav'))){
  const ex=extractPcm16(readFileSync(path.join(dir,f)))
  const pcm=ex.sampleRate===16000?ex.pcm:resample16(ex.pcm,ex.sampleRate)
  const t=Date.now(); const r=await stt.transcribe(pcm, {sampleRate:16000, language:'auto'})
  console.log(f, '=>', JSON.stringify(r.text), 'ms', Date.now()-t, 'audioMs', r.audioMs)
}
await stt.close()
