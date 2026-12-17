/* 采集处理：任意采样率 / 声道 → 16 kHz 单声道 Int16，每 100 ms（1600 采样）输出一帧 */
class Pcm16kProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 16000;
    this.pending = new Float32Array(16384);
    this.len = 0;
    this.t = this.ratio / 2;
    this.out = new Int16Array(1600);
    this.outLen = 0;
    this.sumSq = 0;
    this.peak = 0;
  }

  push(mono) {
    if (this.len + mono.length > this.pending.length) {
      const bigger = new Float32Array(Math.max(this.pending.length * 2, this.len + mono.length));
      bigger.set(this.pending.subarray(0, this.len));
      this.pending = bigger;
    }
    this.pending.set(mono, this.len);
    this.len += mono.length;
  }

  process(inputs, outputs) {
    // 输出静音（节点接到 0 增益再到 destination，保证被持续调度）
    const o = outputs[0];
    if (o) for (const ch of o) ch.fill(0);
    const input = inputs[0];
    if (!input || input.length === 0 || !input[0]) return true;
    const n = input[0].length;
    const mono = new Float32Array(n);
    for (let c = 0; c < input.length; c++) {
      const d = input[c];
      for (let i = 0; i < n; i++) mono[i] += d[i];
    }
    if (input.length > 1) for (let i = 0; i < n; i++) mono[i] /= input.length;
    this.push(mono);

    const r = this.ratio;
    const half = r / 2;
    const p = this.pending;
    // 盒式滤波 + 抽取：对每个输出点取对应区间输入的均值，兼顾抗混叠与性能
    while (this.t + half < this.len) {
      const a = Math.max(0, Math.floor(this.t - half));
      const b = Math.min(this.len, Math.ceil(this.t + half));
      let s = 0;
      for (let i = a; i < b; i++) s += p[i];
      let v = b > a ? s / (b - a) : 0;
      if (v > 1) v = 1; else if (v < -1) v = -1;
      const iv = v < 0 ? Math.round(v * 32768) : Math.round(v * 32767);
      this.out[this.outLen++] = iv;
      this.sumSq += v * v;
      const av = v < 0 ? -v : v;
      if (av > this.peak) this.peak = av;
      this.t += r;
      if (this.outLen === 1600) {
        const frame = this.out.slice(0);
        this.port.postMessage({ pcm: frame.buffer, rms: Math.sqrt(this.sumSq / 1600), peak: this.peak }, [frame.buffer]);
        this.outLen = 0; this.sumSq = 0; this.peak = 0;
      }
    }
    // 丢弃已消费的输入
    const drop = Math.floor(this.t - half) - 1;
    if (drop > 0) {
      p.copyWithin(0, drop, this.len);
      this.len -= drop;
      this.t -= drop;
    }
    return true;
  }
}
registerProcessor('pcm16k', Pcm16kProcessor);
