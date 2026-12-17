'use strict';
/* 音频采集：麦克风/虚拟麦克风（getUserMedia）与系统声音（getDisplayMedia 回环） */
(function () {
  const VIRTUAL_RE = /virtual|虚拟|信锐|sangfor|vb-audio|cable|voicemeeter|blackhole|soundflower|loopback|teams|zoom|wemeet|腾讯|飞书|lark|dingtalk|钉钉|stereo mix|立体声混音|what u hear|aggregate|聚合|多输出/i;
  const SANGFOR_RE = /信锐|sangfor|xinrui|sundray/i;

  function classifyDevice(d) {
    const label = d.label || '';
    if (SANGFOR_RE.test(label)) return 'room';
    if (VIRTUAL_RE.test(label)) return 'virtual';
    return 'mic';
  }

  function describeError(err, isSystem) {
    const name = err && err.name;
    const mac = navigator.userAgent.includes('Mac');
    if (name === 'MacAudioCapturePermission') return '没有“系统录音”权限：打开“系统设置 › 隐私与安全性 › 屏幕与系统录音”，在“仅系统录音”（或列表）中允许“会议同传”，然后完全退出并重新打开本软件。';
    if (name === 'NotAllowedError' || name === 'SecurityError') {
      if (isSystem) return mac ? '没有采集系统声音的权限：打开“系统设置 › 隐私与安全性 › 屏幕与系统录音”，允许“会议同传”（屏幕录制与系统录音都需要），然后完全退出并重新打开本软件。本软件只取声音，画面会立即丢弃。' : '系统拒绝了系统声音采集。';
      return mac ? '没有麦克风权限：请在“系统设置 › 隐私与安全性 › 麦克风”中允许“会议同传”。' : '没有麦克风权限：请在 Windows“设置 › 隐私和安全性 › 麦克风”中允许桌面应用访问麦克风。';
    }
    if (name === 'NotFoundError' || name === 'OverconstrainedError') return '找不到所选设备，可能已拔出或改名，请点击“刷新设备”后重新选择。';
    if (name === 'NotReadableError' || name === 'AbortError') return '设备无法打开：可能被其他程序独占，或驱动异常。请关闭占用该设备的程序后重试。';
    if (name === 'NotSupportedError') return isSystem ? '当前系统不支持直接采集系统声音（macOS 需 13 或以上）。' : '设备不支持所需音频格式。';
    return `设备打开失败：${(err && (err.message || err.name)) || err}`;
  }

  class Capture {
    /**
     * @param {string} id 'self' | 'peer'
     * @param {{onFrame:(ab:ArrayBuffer,rms:number)=>void, onStatus:(state:string,msg?:string)=>void, onEnded:()=>void}} cb
     */
    constructor(id, cb) {
      this.id = id; this.cb = cb;
      this.stream = null; this.ctx = null; this.node = null; this.deviceId = null;
      this.token = 0;
    }

    get active() { return !!this.stream; }

    async start(deviceId, { processing = false } = {}) {
      await this.stop();
      const token = ++this.token;
      this.deviceId = deviceId;
      const isSystem = deviceId === 'system';
      this.cb.onStatus('opening', isSystem ? '正在打开系统声音采集…' : '正在打开设备…');
      let stream;
      try {
        if (isSystem) {
          stream = await navigator.mediaDevices.getDisplayMedia({ audio: true, video: true });
          stream.getVideoTracks().forEach((t) => { t.stop(); stream.removeTrack(t); }); // 不使用画面
          if (!stream.getAudioTracks().length) throw Object.assign(new Error('未获得系统声音轨道'), { name: 'NotSupportedError' });
          // macOS 14.2+：没有“系统录音”权限时，系统声音轨道一创建就是 ended 状态，不会报错
          if (stream.getAudioTracks().every((t) => t.readyState === 'ended')) {
            stream.getTracks().forEach((t) => t.stop());
            throw Object.assign(new Error('系统声音轨道已结束'), { name: 'MacAudioCapturePermission' });
          }
        } else {
          const audio = {
            echoCancellation: processing, noiseSuppression: processing, autoGainControl: processing,
            channelCount: { ideal: 1 },
          };
          if (deviceId && deviceId !== 'default') audio.deviceId = { exact: deviceId };
          stream = await navigator.mediaDevices.getUserMedia({ audio, video: false });
        }
      } catch (err) {
        if (token !== this.token) return false;
        const msg = describeError(err, isSystem);
        const mac = navigator.userAgent.includes('Mac');
        const perm = !mac ? (err && err.name === 'NotAllowedError' && !isSystem ? 'mic' : null)
          : err && err.name === 'MacAudioCapturePermission' ? 'audio'
            : err && (err.name === 'NotAllowedError' || err.name === 'SecurityError') ? (isSystem ? 'screen' : 'mic') : null;
        this.cb.onStatus('error', msg, perm);
        window.api.log('warn', 'audio', `${this.id} 打开失败 ${err && err.name}: ${err && err.message}`);
        return false;
      }
      if (token !== this.token) { stream.getTracks().forEach((t) => t.stop()); return false; }
      this.stream = stream;
      try {
        const ctx = new AudioContext({ latencyHint: 'interactive' });
        this.ctx = ctx;
        await ctx.audioWorklet.addModule('audio-worklet.js');
        if (token !== this.token) return false;
        const src = ctx.createMediaStreamSource(stream);
        const node = new AudioWorkletNode(ctx, 'pcm16k', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
        const mute = ctx.createGain(); mute.gain.value = 0;
        src.connect(node); node.connect(mute); mute.connect(ctx.destination);
        node.port.onmessage = (ev) => this.cb.onFrame(ev.data.pcm, ev.data.rms);
        this.node = node;
        ctx.onstatechange = () => { if (ctx.state === 'suspended') ctx.resume().catch(() => {}); };
        if (ctx.state !== 'running') await ctx.resume().catch(() => {});
        const track = stream.getAudioTracks()[0];
        const st = track.getSettings ? track.getSettings() : {};
        track.onended = () => {
          if (token !== this.token) return;
          this.cb.onStatus('error', '设备已断开（被拔出、被禁用或被系统回收），正在尝试重新连接…');
          this.cb.onEnded();
        };
        track.onmute = () => window.api.log('info', 'audio', `${this.id} track muted`);
        const desc = isSystem ? '系统声音' : (track.label || '设备');
        this.cb.onStatus('open', `${desc}（${st.sampleRate || ctx.sampleRate} Hz，${st.channelCount || '?'} 声道 → 16 kHz 单声道）`);
        window.api.log('info', 'audio', `${this.id} opened ${isSystem ? 'system' : 'input'} sr=${ctx.sampleRate} ch=${st.channelCount}`);
        return true;
      } catch (err) {
        if (token !== this.token) return false;
        this.cb.onStatus('error', `音频处理初始化失败：${err.message || err}`);
        window.api.log('error', 'audio', `${this.id} worklet ${err && err.stack}`);
        await this.stop(true);
        return false;
      }
    }

    async stop(keepStatus) {
      this.token++;
      const s = this.stream; const ctx = this.ctx; const node = this.node;
      this.stream = null; this.ctx = null; this.node = null;
      try { if (node) node.port.onmessage = null; } catch (_) { /* ignore */ }
      if (s) s.getTracks().forEach((t) => { t.onended = null; try { t.stop(); } catch (_) { /* ignore */ } });
      if (ctx) { try { await ctx.close(); } catch (_) { /* ignore */ } }
      if (!keepStatus) this.cb.onStatus('off', '');
    }
  }

  async function listInputs() {
    const all = await navigator.mediaDevices.enumerateDevices();
    return all.filter((d) => d.kind === 'audioinput' && d.deviceId !== 'communications');
  }

  window.Audio2 = { Capture, listInputs, classifyDevice };
})();
