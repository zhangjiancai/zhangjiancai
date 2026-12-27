// 灵犀 LINGXI · pcm-worklet.js
// AudioWorklet tap：把麦克风输入按 2048 帧打包送回主线程（约 23 次/秒 @16k）。
class PcmTap extends AudioWorkletProcessor {
  constructor() {
    super();
    this._buf = new Float32Array(2048);
    this._n = 0;
  }
  process(inputs) {
    const input = inputs[0];
    const channel = input && input[0];
    if (channel && channel.length) {
      let off = 0;
      while (off < channel.length) {
        const take = Math.min(channel.length - off, this._buf.length - this._n);
        this._buf.set(channel.subarray(off, off + take), this._n);
        this._n += take;
        off += take;
        if (this._n >= this._buf.length) {
          const out = this._buf;
          this.port.postMessage({ samples: out }, [out.buffer]);
          this._buf = new Float32Array(2048);
          this._n = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor('pcm-tap', PcmTap);
