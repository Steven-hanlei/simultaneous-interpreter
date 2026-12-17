/* 界面多语言：以中文原文为键。主进程（菜单、对话框、导出）与界面（自动翻译 DOM）共用。
 * 新增语言：在 DICTS 中添加一个 { exact, patterns } 即可。 */
(function (root) {
  'use strict';

  const EN_EXACT = {
    '获取可用模型': 'Get available models',
    '正在读取可用模型…': 'Reading available models…',
    '可以填多个模型：第一个额度用完或未开通时，会自动换用下一个，不会中断纪要。': 'You can enter several models: if the first runs out of quota or is not activated, the next one is used automatically, so minutes keep going.',
    '该服务不支持自动读取模型列表。请在火山方舟“开通管理”中点击模型名称，复制模型 ID（如 doubao-seed-2-1-lite-260915），每行填一个。': 'This service does not support reading the model list. In Volcengine Ark “Model activation”, click a model name and copy its model ID (e.g. doubao-seed-2-1-lite-260915); enter one per line.',
    '尚未填写模型 ID': 'No model ID entered',
    '尚未填写纪要模型 ID：请在“设置 › 会议纪要”中填写。': 'No minutes model ID: enter one in “Settings › Minutes”.',
    '每行一个，按顺序使用，例如：\ndoubao-seed-2-1-lite-260915\n（也可以填推理接入点 ID ep-…）': 'One per line, used in order, e.g.:\ndoubao-seed-2-1-lite-260915\n(an endpoint ID ep-… also works)',
    '清空纪要': 'Clear minutes',
    '清空当前会议纪要，之后只总结新的发言（翻译记录不受影响）': 'Clear the current minutes; only new speech will be summarized (the transcript is not affected)',
    '清空当前会议纪要？之后只总结清空之后的发言。（翻译记录和已保存的纪要文件不受影响）': 'Clear the current minutes? Only speech after this point will be summarized. (The transcript and saved minutes files are not affected.)',
    '已清空会议纪要': 'Minutes cleared',
    '当前没有会议纪要': 'There are no minutes yet',
    '更多': 'More',
    // ---- 品牌与通用 ----
    '会议同传': 'Meeting Interpreter', '同声传译': 'Simultaneous Interpreter', '正在启动…': 'Starting…',
    '我方': 'Our side', '对方': 'Other side', '中文': 'Chinese', '日语': 'Japanese', '英语': 'English', '韩语': 'Korean',
    '中': 'ZH', '日': 'JA', '英': 'EN', '韩': 'KO',
    '保存': 'Save', '测试': 'Test', '完成': 'Done', '关闭': 'Close', '复制': 'Copy', '重试': 'Retry', '设置': 'Settings', '自检': 'Self-check',
    '去设置': 'Open Settings', '打开系统设置': 'Open System Settings', '错误': 'Error', '未知': 'Unknown', '未配置': 'not set', '已关闭': 'Off',

    // ---- 顶栏 ----
    '▶ 开始翻译': '▶ Start', '⏸ 暂停': '⏸ Pause', '■ 停止': '■ Stop', '▶ 继续': '▶ Resume',
    '查看历史': 'History', '省流': 'Data saver', '清空': 'Clear', '导出 ▾': 'Export ▾', '投屏 ▾': 'Project ▾',
    '悬浮字幕': 'Floating captions', '置顶': 'Pin', '已置顶': 'Pinned', '主题': 'Theme', '⋯ 更多': '⋯ More', '界面语言': 'Language',
    '文本（.txt）': 'Text (.txt)', 'Markdown（.md）': 'Markdown (.md)', '表格（.csv，Excel 可打开）': 'Spreadsheet (.csv, opens in Excel)',
    '双语字幕（.srt）': 'Bilingual subtitles (.srt)', '双语字幕（.vtt）': 'Bilingual subtitles (.vtt)', '数据（.json）': 'Data (.json)',
    '打开会议留档文件夹': 'Open meeting archive folder',
    '开始翻译（Ctrl/⌘+Enter）': 'Start translating (Ctrl/⌘+Enter)',
    '打开后可自由向上翻看，新字幕不会把画面拉到底部（Ctrl/⌘+H）': 'Scroll back freely; new captions will not pull the view to the bottom (Ctrl/⌘+H)',
    '只翻译整句、静音时暂停上传，减少流量和费用': 'Translate whole sentences only and pause uploading during silence to save data and cost',
    '缩小字号（Ctrl/⌘ -）': 'Smaller text (Ctrl/⌘ -)', '放大字号（Ctrl/⌘ +）': 'Larger text (Ctrl/⌘ +)',
    '桌面悬浮字幕': 'Floating captions on the desktop', '主窗口置顶': 'Keep main window on top', '深色 / 浅色主题': 'Dark / light theme',
    '更多功能': 'More', '切换界面语言': 'Switch interface language', '检查设备、网络和服务': 'Check devices, network and services',
    '悬浮字幕…': 'Floating captions', '投屏…': 'Project…', '选择投屏显示器': 'Choose a display', '关闭投屏': 'Stop projecting',
    '窗口置顶': 'Keep on top', '切换为深色主题': 'Switch to dark theme', '切换为浅色主题': 'Switch to light theme',
    '省流模式': 'Data saver', '清空字幕': 'Clear captions', '导出…': 'Export…',

    // ---- 左侧面板 ----
    '音频与语言': 'Audio & languages', '麦克风 · 翻译自己或会议室的讲话': 'Microphone · your own or the meeting room’s speech',
    '会议软件 / 电脑播放的声音': 'Meeting app / computer audio',
    '设备': 'Device', '收到音频': 'Receiving audio', '检测到讲话': 'Speech detected', '识别': 'Recognition',
    '设备已打开': 'Device open', '设备打开中': 'Opening device', '设备异常': 'Device error', '设备未打开': 'Device closed',
    '无音频': 'No audio', '未检测到讲话': 'No speech',
    '连接中': 'Connecting', '识别中': 'Recognizing', '重连中': 'Reconnecting', '省流待机': 'Standby (data saver)', '已暂停': 'Paused', '未开始': 'Not started',
    '展开控制面板（Ctrl/⌘+B）': 'Expand control panel (Ctrl/⌘+B)', '展开控制面板': 'Expand control panel',
    '收起控制面板（Ctrl/⌘+B），字幕区域更大': 'Collapse the control panel (Ctrl/⌘+B) for a larger caption area',
    '刷新并重新连接设备': 'Refresh and reconnect devices',
    '使用提示': 'Tips',
    '只翻译对方时，可关闭“我方”，无需用麦克风再录一遍扬声器。': 'To translate only the other side, turn off “Our side” — no need to re-record the speakers with a microphone.',
    '“对方”选择': 'For “Other side”, choose', '系统声音': 'System audio',
    '即可直接采集腾讯会议、Teams、Zoom、网页和视频的声音。': 'to capture Tencent Meeting, Teams, Zoom, web pages and videos directly.',
    '会议室信锐设备：在“我方”或“对方”中选择信锐虚拟麦克风。': 'Sangfor meeting-room devices: choose the Sangfor virtual microphone in “Our side” or “Other side”.',
    '建议佩戴耳机；外放时会自动去除麦克风收到的回声。': 'Headphones are recommended; when using speakers, echo picked up by the microphone is removed automatically.',
    '中日自动（中文 ⇄ 日语）': 'Auto Chinese ⇄ Japanese', '中英自动（中文 ⇄ 英语）': 'Auto Chinese ⇄ English', '中韩自动（中文 ⇄ 韩语）': 'Auto Chinese ⇄ Korean',
    '手动：中文 → 日语': 'Manual: Chinese → Japanese', '手动：日语 → 中文': 'Manual: Japanese → Chinese',
    '手动：中文 → 英语': 'Manual: Chinese → English', '手动：英语 → 中文': 'Manual: English → Chinese',
    '手动：中文 → 韩语': 'Manual: Chinese → Korean', '手动：韩语 → 中文': 'Manual: Korean → Chinese',
    '系统输出': 'System output', '输入设备': 'Input devices', '（系统默认）': ' (system default)',
    '［系统声音］电脑播放的声音（会议软件 / 网页 / 视频）': '[System audio] Sound played by this computer (meeting apps / web / video)',
    '［系统声音］需要 macOS 13 或以上': '[System audio] Requires macOS 13 or later',
    '未命名设备（未授予权限）': 'Unnamed device (permission not granted)', '（未检测到麦克风，见下方提示）': '(No microphone found — see below)',
    '打开麦克风权限设置': 'Open microphone privacy settings', '打开声音设置': 'Open sound settings', '重新检测': 'Detect again',
    '打开系统录音权限设置': 'Open system audio recording settings', '打开屏幕与系统录音设置': 'Open screen & system audio recording settings',
    '仍未检测到麦克风，请按卡片上的提示处理': 'Still no microphone found. Please follow the tips on the card.',
    '没有麦克风权限：打开“系统设置 › 隐私与安全性 › 麦克风”，勾选“会议同传”，然后重启本软件。': 'No microphone permission: open “System Settings › Privacy & Security › Microphone”, enable “会议同传 / Meeting Interpreter”, then restart the app.',
    'Windows 没有允许本软件使用麦克风：打开“设置 › 隐私和安全性 › 麦克风”，开启“麦克风访问权限”和“允许桌面应用访问你的麦克风”，然后点“重新检测”。': 'Windows has not allowed this app to use the microphone: open “Settings › Privacy & security › Microphone”, turn on “Microphone access” and “Let desktop apps access your microphone”, then click “Detect again”.',
    '没有检测到麦克风：请连接耳麦或 USB 麦克风，并在“系统设置 › 声音 › 输入”中确认能看到它。会议室信锐设备需先打开信锐客户端，虚拟麦克风才会出现。': 'No microphone found: connect a headset or USB microphone and make sure it appears in “System Settings › Sound › Input”. For Sangfor meeting-room devices, open the Sangfor client first so the virtual microphone appears.',
    '没有检测到麦克风：请插上耳麦或 USB 麦克风，并在“设置 › 系统 › 声音 › 输入”中确认麦克风没有被禁用。会议室信锐设备需先打开信锐客户端，虚拟麦克风才会出现。': 'No microphone found: plug in a headset or USB microphone and make sure it is not disabled in “Settings › System › Sound › Input”. For Sangfor meeting-room devices, open the Sangfor client first so the virtual microphone appears.',
    '麦克风被其他程序独占或驱动异常：关闭占用麦克风的程序（如录音软件），或重新插拔后点“重新检测”。': 'The microphone is in exclusive use by another program or the driver failed: close the program using it (e.g. a recorder), or reconnect it and click “Detect again”.',
    '正在使用蓝牙耳机的麦克风：系统会把耳机切换到通话模式，耳机音质明显变差，识别准确率也会下降。建议用电脑自带麦克风或 USB 麦克风收音，蓝牙耳机只用来听。': 'Using a Bluetooth headset microphone: the system switches the headset to call mode, which lowers audio quality and recognition accuracy. Use the built-in or a USB microphone for input and the Bluetooth headset for listening only.',
    '火山同传不支持中日/中韩自动切换：将同时运行两个方向（费用约 2 倍）。若这一路只说一种语言，建议选手动方向。': 'Volcengine interpretation cannot auto-switch Chinese/Japanese or Chinese/Korean: both directions will run at once (about 2× cost). If this channel only uses one language, choose a manual direction.',
    '设备多次重连失败，请检查连接后点击“刷新设备”。': 'Reconnecting the device failed repeatedly. Check the connection and click “Refresh devices”.',
    '“我方”和“对方”都已关闭，请至少开启一路': '“Our side” and “Other side” are both off. Turn on at least one.',

    // ---- 选项卡与字幕 ----
    '翻译记录': 'Transcript', '会议纪要': 'Minutes',
    '选择音频设备和语言模式，点击“开始翻译”': 'Choose audio devices and language modes, then click “Start”',
    '译文大字加粗，原文小字显示；中日混合难以区分时中文大字显示。': 'Translations appear large and bold, originals small; when Chinese and Japanese are mixed, Chinese is shown large.',
    '↓ 有新字幕 · 回到最新': '↓ New captions · Jump to latest',
    '识别中…': 'Recognizing…', '翻译中…': 'Translating…', '翻译失败': 'Translation failed',
    '附带双语记录': 'Include bilingual transcript', '立即更新': 'Update now', '导出 TXT': 'Export TXT', '导出 Word': 'Export Word',
    '纪要已复制': 'Minutes copied', '复制失败': 'Copy failed', '当前没有可导出的字幕': 'There are no captions to export',
    '清空当前屏幕上的字幕？（已自动留档的记录不受影响）': 'Clear the captions on screen? (Archived records are not affected.)',

    // ---- 状态栏 ----
    '识别：—': 'Recognition: —', '翻译：—': 'Translation: —', '识别：正在重新连接': 'Recognition: reconnecting', '识别：正常': 'Recognition: OK', '翻译：正常': 'Translation: OK',
    '● 翻译中': '● Translating', '⏸ 已暂停（设备保持打开）': '⏸ Paused (devices stay open)',
    '查看历史中：新字幕不会打断阅读': 'History mode: new captions will not interrupt your reading',
    '本次运行的实测延迟（中位数）：开口→首字出现 / 说完→译文出现': 'Measured latency this session (median): speech start → first words / speech end → translation',
    '翻译已停止，正在生成最终版会议纪要': 'Translation stopped. Generating the final minutes…',
    '省流模式：只翻译整句，静音 20 秒后暂停上传': 'Data saver: whole sentences only; uploading pauses after 20 s of silence',
    '已关闭省流模式：译文边说边出': 'Data saver off: translations appear as people speak',

    // ---- 纪要 ----
    '未配置纪要服务': 'Minutes service not configured', '正在更新纪要…': 'Updating minutes…', '正在生成最终版纪要…': 'Generating final minutes…',
    '自动更新已关闭（可点击“立即更新”）': 'Auto update is off (click “Update now”)', '有新发言未纳入，可点击“立即更新”': 'New speech not yet included — click “Update now”',
    '本场会议的纪要会显示在这里': 'Minutes for this meeting will appear here', '纪要更新中…': 'Updating minutes…',
    '生成会议纪要需要大模型服务：请在“设置 › 会议纪要”中填写火山方舟 API Key 和模型 ID。': 'Minutes need a language-model service: enter a Volcengine Ark API key and model ID in “Settings › Minutes”.',
    '正在生成第一版纪要，请稍候…': 'Generating the first version of the minutes…',
    '开始翻译并进行会议后，这里会自动生成会议纪要。': 'Once you start translating, the minutes will be generated here automatically.',
    '稍后将自动生成纪要。': 'Minutes will be generated shortly.', '点击“立即更新”生成纪要。': 'Click “Update now” to generate the minutes.',
    '最终版': 'Final', '会议进行中版本': 'In-progress version', '还没有生成纪要': 'No minutes yet', '已取消': 'Cancelled',
    '尚未配置纪要服务的 API Key': 'The minutes service API key is not set', '纪要服务响应超时': 'The minutes service timed out',
    '纪要服务返回错误': 'The minutes service returned an error', '纪要服务长时间无响应': 'The minutes service stopped responding',
    '纪要服务没有返回内容': 'The minutes service returned nothing', '本场会议还没有可总结的字幕': 'This meeting has no captions to summarize yet',
    '纪要服务鉴权失败：请检查“设置 › 会议纪要”中的 API Key，并确认已开通所填模型。': 'Minutes service authentication failed: check the API key in “Settings › Minutes” and make sure the model is enabled.',
    '正在测试纪要服务…': 'Testing the minutes service…',

    // ---- 横幅、凭证 ----
    '未获得麦克风权限：“我方”无法收音。': 'No microphone permission: “Our side” cannot capture audio.',
    '采集“对方”系统声音需要“屏幕与系统录音”权限（不会录制或上传画面）。首次开始翻译时系统会询问，或手动开启后重启软件。': 'Capturing system audio for “Other side” needs the “Screen & System Audio Recording” permission (no video is recorded or uploaded). macOS asks the first time you start, or enable it manually and restart the app.',
    '凭证已加密保存': 'Credentials saved (encrypted)', '凭证已保存（此系统不支持钥匙串加密，已做本地编码保存）': 'Credentials saved (keychain encryption is unavailable on this system; stored with local encoding)',
    '请先粘贴 API Key': 'Paste the API key first', '请填写 API Key，或 App ID + Access Token': 'Enter an API key, or an App ID + Access Token',

    // ---- 设置 ----
    '翻译服务': 'Translation service', '服务': 'Service', 'API Key': 'API Key', 'App ID': 'App ID', 'Access Token': 'Access Token',
    '在 zoom.ai 控制台 Configure › API Keys 创建，需要开通 Scribe（实时识别）和 Translator（翻译）。先识别、再逐句翻译。': 'Create one in the zoom.ai console under Configure › API Keys; Scribe (live recognition) and Translator must be enabled. Speech is recognized first, then translated sentence by sentence.',
    '在火山引擎控制台开通“豆包语音 › 同声传译 2.0”（资源 volc.service_type.10053）。端到端边听边译，延迟更低。': 'Enable “Doubao Speech › Simultaneous Interpretation 2.0” in the Volcengine console (resource volc.service_type.10053). It translates end-to-end while listening, with lower latency.',
    '中英自动：服务端原生自动双向；手动方向（如 我方 中→日、对方 日→中）最省钱、最准；': 'Auto Chinese ⇄ English is natively bidirectional; manual directions (e.g. Our side ZH→JA, Other side JA→ZH) are cheapest and most accurate;',
    '中日 / 中韩自动：同时运行两个方向，按每句检测到的语种采用结果，费用约为 2 倍。': 'Auto Chinese ⇄ Japanese / Korean runs both directions at once and keeps the result matching each sentence’s detected language — about 2× cost.',
    '各服务的凭证均使用系统钥匙串加密保存，不会写入日志或导出文件。切换服务时字幕和历史记录保留。': 'All credentials are encrypted with the system keychain and never written to logs or exports. Captions and history are kept when you switch services.',
    '粘贴 Zoom AI Services API Key': 'Paste your Zoom AI Services API key', '新版控制台：豆包语音 API Key': 'New console: Doubao Speech API key',
    '旧版控制台：App ID（使用 API Key 时可不填）': 'Legacy console: App ID (not needed with an API key)', '旧版控制台：Access Token': 'Legacy console: Access Token',
    '自动生成纪要：会议中定时更新，点击“停止”后生成最终版': 'Generate minutes automatically: update periodically during the meeting, final version after “Stop”',
    '更新间隔': 'Update interval', '秒（默认 45，最少 30）': 'seconds (default 45, minimum 30)', '纪要服务': 'Minutes service',
    '火山方舟（豆包大模型）': 'Volcengine Ark (Doubao models)', '其他 OpenAI 兼容服务': 'Other OpenAI-compatible service',
    '接口地址': 'Base URL', '模型 ID': 'Model ID', '纪要语言': 'Minutes language', '火山方舟 API Key': 'Volcengine Ark API key',
    '如 doubao-seed-2-1-lite-260915，或推理接入点 ID ep-…': 'e.g. doubao-seed-2-1-lite-260915, or an endpoint ID ep-…',
    '火山方舟控制台 › API Key 管理 创建 Key，并在“开通管理”中开通所用模型。与同声传译的 Key 不是同一个。纪要只依据会议记录生成，金额、数量、日期、型号原样保留，仍请人工核对。': 'Create a key in Volcengine Ark console › API Keys and enable the model under “Model activation”. It is a different key from the interpretation service. Minutes are based only on the transcript; amounts, quantities, dates and model numbers are kept as spoken, but please review them.',
    '热词（提高识别准确率）': 'Hot words (improve recognition)', '术语表（纠错与固定译法）': 'Glossary (corrections & fixed translations)',
    '每行一个：商品名、品牌、人名、型号、专业术语…（最多 100 条，与术语表合计）': 'One per line: product names, brands, people, model numbers, technical terms… (max 100 including the glossary)',
    '每行一条：正确写法 | 常被听成（逗号分隔，可空） | 固定译法（可空）\n例：雪花秀 | 雪花袖,血花秀 | 雪花秀\n例：网关 | | ゲートウェイ': 'One per line: correct term | often misheard as (comma-separated, optional) | fixed translation (optional)\ne.g. 雪花秀 | 雪花袖,血花秀 | 雪花秀\ne.g. 网关 | | ゲートウェイ',
    '识别结果中“常被听成”的写法会自动改成正确写法；有固定译法的术语，翻译时按固定译法输出。': 'Misheard spellings are corrected automatically; terms with a fixed translation are always translated that way.',
    '显示': 'Display', '主窗口字号': 'Main window text size', '悬浮字幕字号': 'Floating caption size', '投屏字号': 'Projection text size',
    '投屏显示条数': 'Lines on projection', '深色': 'Dark', '浅色': 'Light', '留档与日志': 'Archive & logs',
    '自动留档（每场会议的双语记录保存在本机）': 'Archive automatically (each meeting’s bilingual record is saved on this computer)',
    '日志中记录会议文字（默认关闭，仅排查问题时开启）': 'Include meeting text in logs (off by default; only for troubleshooting)',
    '打开留档文件夹': 'Open archive folder', '打开日志文件夹': 'Open log folder', '打开日志': 'Open logs',
    '隐私说明': 'Privacy', '在本机完成：': 'Done on this computer:',
    '音频采集、格式转换（16 kHz 单声道）、音量与讲话检测、回声去重、术语纠错、字幕显示、留档和导出。': 'audio capture, conversion (16 kHz mono), level and speech detection, echo removal, term correction, caption display, archiving and export.',
    '发送给所选在线服务：': 'Sent to the selected online service:',
    '开始翻译后，已开启通道的实时音频流会发送给所选服务——Zoom AI Services（api.zoom.us：Scribe 识别，识别出的文字再发给 Translator 翻译），或火山引擎（openspeech.bytedance.com：豆包同声传译 2.0，直接返回原文与译文）。停止或暂停后不再发送。“省流”模式下静音时段不上传。': 'after you start, live audio from the enabled channels goes to the selected service — Zoom AI Services (api.zoom.us: Scribe recognition, then the text goes to Translator), or Volcengine (openspeech.bytedance.com: Doubao Simultaneous Interpretation 2.0, returning original and translation). Nothing is sent after Stop or Pause. In Data saver mode, silence is not uploaded.',
    '会议纪要：': 'Minutes:',
    '生成纪要时，本场会议的文字记录（不含录音）会发送给所选的纪要服务（默认火山方舟）。可在设置中关闭“自动生成”。': 'when minutes are generated, this meeting’s text transcript (no audio) is sent to the selected minutes service (Volcengine Ark by default). You can turn off automatic minutes in Settings.',
    '不会上传：': 'Never uploaded:',
    '会议录音文件、导出记录、日志、屏幕画面（采集系统声音时画面轨道会立即丢弃）。本软件不保存录音。': 'recordings, exports, logs, or screen images (the video track is discarded immediately when capturing system audio). The app does not save recordings.',
    'API Key 加密保存在本机；日志默认只记录状态和错误，不记录会议内容。': 'API keys are stored encrypted on this computer; by default logs contain only status and errors, not meeting content.',

    // ---- 自检 ----
    '依次检查界面、设备、网络和翻译服务，帮助判断问题出在哪一环。': 'Checks the interface, devices, network and translation service in turn to find where a problem is.',
    '开始自检': 'Run check', '各项检查正常。': 'All checks passed.', '建议：': 'Suggestion: ',
    '界面': 'Interface', '网络': 'Network', '延迟': 'Latency',
    '界面响应': 'UI response', '界面 3 秒内无响应': 'The interface did not respond within 3 seconds', '软件版本': 'App version',
    '界面较卡，可尝试减少历史记录（清空字幕）或关闭投屏窗口。': 'The interface is slow; try clearing captions or closing the projection window.',
    '请重启软件；若反复出现，请把日志文件发给技术支持。': 'Restart the app; if it keeps happening, send the log files to support.',
    '麦克风权限': 'Microphone permission', '系统声音录制权限': 'System audio recording permission',
    '打开“系统设置 › 隐私与安全性 › 麦克风”，勾选“会议同传”，然后重启软件。': 'Open “System Settings › Privacy & Security › Microphone”, enable the app, then restart it.',
    '采集“对方”系统声音需要：系统设置 › 隐私与安全性 › 屏幕与系统录音（或“屏幕录制”），勾选“会议同传”后重启软件。': 'System audio for “Other side” needs System Settings › Privacy & Security › Screen & System Audio Recording (or “Screen Recording”); enable the app and restart it.',
    '音频输入设备': 'Audio input devices', '未检测到任何音频输入设备': 'No audio input devices found',
    '请连接麦克风或会议室设备后点击“刷新设备”；若列表中没有设备名称，通常是麦克风权限未授予。': 'Connect a microphone or meeting-room device and click “Refresh devices”; if device names are missing, microphone permission is usually not granted.',
    '已关闭（不采集）': 'Off (not capturing)', '设备已打开，但没有收到音频数据': 'Device is open but no audio is arriving',
    '确认设备未被其他程序独占；信锐等会议室设备请确认会议客户端已把声音输出到虚拟麦克风。': 'Make sure no other program has exclusive use of the device; for Sangfor and similar room systems, check that the client sends audio to the virtual microphone.',
    '设备打开失败': 'Failed to open the device', '点击“刷新设备”或换一个设备；macOS 请检查权限。': 'Click “Refresh devices” or choose another device; on macOS, check permissions.',
    '未开始采集（点击“开始翻译”后才会打开设备）': 'Not capturing yet (devices open after you click “Start”)',
    '域名解析': 'DNS lookup', '请检查网络连接或 DNS 设置。': 'Check your network connection or DNS settings.', 'HTTPS 连接': 'HTTPS connection',
    '网络往返较慢，字幕延迟会增加；建议使用有线网络或更换网络。': 'Network round-trips are slow, which adds caption delay; use a wired or different network.',
    '请检查网络、代理或防火墙设置。': 'Check network, proxy or firewall settings.', '当前服务': 'Current service', '凭证': 'Credentials', '尚未配置': 'Not configured',
    '在火山引擎控制台开通“豆包语音 › 同声传译 2.0”，把 API Key（或旧版控制台的 App ID + Access Token）填入“设置 › 翻译服务”。': 'Enable “Doubao Speech › Simultaneous Interpretation 2.0” in the Volcengine console and enter the API key (or the legacy App ID + Access Token) under “Settings › Translation service”.',
    '在 zoom.ai 控制台 Configure › API Keys 创建后，填入“设置 › 翻译服务”。': 'Create a key in the zoom.ai console under Configure › API Keys and enter it under “Settings › Translation service”.',
    '已配置（加密保存）': 'Configured (encrypted)', '翻译服务': 'Translation service', '同声传译连接': 'Interpretation connection', '实时识别服务': 'Live recognition service',
    '说完 → 译文出现': 'Speech end → translation', '开口 → 首字出现': 'Speech start → first words', '实测延迟': 'Measured latency',
    '本次运行还没有足够的数据': 'Not enough data in this session yet',
    '开始翻译并说几句话后再运行自检，即可看到实测延迟。': 'Start translating and speak a few sentences, then run the check again to see measured latency.',
    '延迟偏高：检查网络往返；Zoom 模式可关闭“省流”以显示流式译文；或改用火山同传。': 'Latency is high: check network round-trips; in Zoom mode turn off Data saver for streaming translations, or switch to Volcengine.',
    '连接超时（15 秒）': 'Connection timed out (15 s)', '请检查网络；公司网络可能拦截了 WebSocket（wss）连接。': 'Check the network; a company network may be blocking WebSocket (wss) connections.',
    '请确认凭证正确，并已开通对应服务。': 'Make sure the credentials are correct and the service is enabled.', '连接被服务端关闭': 'The server closed the connection',
    '已授权': 'granted', '已拒绝': 'denied', '受限制': 'restricted', '尚未询问': 'not asked yet',

    // ---- 设备与采集 ----
    '没有“系统录音”权限：打开“系统设置 › 隐私与安全性 › 屏幕与系统录音”，在“仅系统录音”（或列表）中允许“会议同传”，然后完全退出并重新打开本软件。': 'No “System Audio Recording” permission: open “System Settings › Privacy & Security › Screen & System Audio Recording”, allow the app under “System Audio Recording Only” (or in the list), then quit and reopen the app.',
    '没有采集系统声音的权限：打开“系统设置 › 隐私与安全性 › 屏幕与系统录音”，允许“会议同传”（屏幕录制与系统录音都需要），然后完全退出并重新打开本软件。本软件只取声音，画面会立即丢弃。': 'No permission to capture system audio: open “System Settings › Privacy & Security › Screen & System Audio Recording”, allow the app (both screen and system audio recording), then quit and reopen it. Only audio is used; video is discarded immediately.',
    '系统拒绝了系统声音采集。': 'The system refused system audio capture.',
    '没有麦克风权限：请在“系统设置 › 隐私与安全性 › 麦克风”中允许“会议同传”。': 'No microphone permission: allow the app in “System Settings › Privacy & Security › Microphone”.',
    '没有麦克风权限：请在 Windows“设置 › 隐私和安全性 › 麦克风”中允许桌面应用访问麦克风。': 'No microphone permission: in Windows “Settings › Privacy & security › Microphone”, let desktop apps access the microphone.',
    '找不到所选设备，可能已拔出或改名，请点击“刷新设备”后重新选择。': 'The selected device was not found (unplugged or renamed). Click “Refresh devices” and choose again.',
    '设备无法打开：可能被其他程序独占，或驱动异常。请关闭占用该设备的程序后重试。': 'The device cannot be opened: another program may be using it exclusively, or the driver failed. Close that program and try again.',
    '当前系统不支持直接采集系统声音（macOS 需 13 或以上）。': 'This system cannot capture system audio directly (macOS 13 or later is required).',
    '设备不支持所需音频格式。': 'The device does not support the required audio format.',
    '正在打开系统声音采集…': 'Opening system audio capture…', '正在打开设备…': 'Opening device…',
    '设备已断开（被拔出、被禁用或被系统回收），正在尝试重新连接…': 'Device disconnected (unplugged, disabled or reclaimed by the system). Reconnecting…',
    '设备已打开，但未收到音频数据。请检查设备是否被拔出或被其他程序独占，可点击“刷新设备”。': 'The device is open but no audio is arriving. Check whether it was unplugged or is used exclusively by another program, or click “Refresh devices”.',
    '设备已打开，但一直没有音频数据输入。': 'The device is open but has never delivered audio.',
    '收到的音频全部是静音（数值为 0）：设备可能被静音，或会议软件未把声音送到该设备。': 'All received audio is silent (zero): the device may be muted, or the meeting app is not sending sound to it.',

    // ---- 识别与网络状态 ----
    '正在连接识别服务…': 'Connecting to the recognition service…', '正在识别': 'Recognizing', '连接已断开': 'Disconnected',
    '网络较慢，部分音频未能及时发送，字幕可能延迟或缺字': 'The network is slow; some audio could not be sent in time, so captions may lag or miss words',
    '静音中，暂停上传以节省流量；检测到讲话会自动恢复': 'Silent — uploading paused to save data; resumes automatically when someone speaks',
    '鉴权失败：API Key 无效或已过期，请在“设置”中重新填写 Zoom AI Services 的 API Key。': 'Authentication failed: the API key is invalid or expired. Re-enter the Zoom AI Services API key in Settings.',
    '无访问权限：该 API Key 未开通 Scribe 实时识别或 Translator 翻译服务，请在 zoom.ai 控制台确认已开通。': 'Access denied: this API key does not have Scribe live recognition or Translator enabled. Check the zoom.ai console.',
    '额度不足：Zoom AI Services 账户额度已用完或未购买套餐，请在 zoom.ai 查看用量。': 'Quota exceeded: the Zoom AI Services account is out of credit or has no plan. Check usage on zoom.ai.',
    '请求过于频繁（被限流），稍后会自动重试；可开启“省流模式”减少请求。': 'Too many requests (rate limited); retrying shortly. Data saver reduces requests.',
    '代理服务器需要认证或拒绝了连接，请检查系统代理设置。': 'The proxy server requires authentication or refused the connection. Check system proxy settings.',
    '连接超时：网络较慢或无法访问翻译服务，正在重试。': 'Connection timed out: the network is slow or the translation service is unreachable. Retrying.',
    '网络连接失败：请检查电脑是否联网，或是否能访问翻译服务。': 'Network connection failed: check that this computer is online and can reach the translation service.',
    '发生未知错误': 'An unknown error occurred',
    '尚未配置 API Key：请在“设置”中填写 Zoom AI Services 的 API Key。': 'API key not set: enter the Zoom AI Services API key in Settings.',
    '尚未配置火山引擎凭证：请在“设置”中填写 API Key（新版控制台），或 App ID + Access Token（旧版控制台）。': 'Volcengine credentials not set: enter an API key (new console) or App ID + Access Token (legacy console) in Settings.',
    '火山服务繁忙（限流），稍后自动重试。': 'Volcengine is busy (rate limited); retrying shortly.', '火山同传会话失败，正在重连': 'The Volcengine session failed; reconnecting',
    '翻译请求超时': 'Translation request timed out', '翻译服务返回了无法解析的结果': 'The translation service returned an unreadable result', '翻译结果为空': 'The translation was empty',
    '未收到同传译文（超时 10 秒）': 'No translation received (timed out after 10 s)', '同传服务未返回译文': 'The interpretation service returned no translation',
    '切换时中断，这句未翻译': 'Interrupted by a switch; this sentence was not translated',
    'Zoom AI Services（Scribe 实时识别 + Translator 翻译）': 'Zoom AI Services (Scribe recognition + Translator)', '火山引擎（豆包同声传译 2.0）': 'Volcengine (Doubao Simultaneous Interpretation 2.0)',

    // ---- 悬浮字幕 / 投屏 ----
    '字幕': 'Captions', '等待字幕…': 'Waiting for captions…', '缩小': 'Smaller', '放大': 'Larger', '全屏': 'Full screen',
    '全屏（双击也可）': 'Full screen (or double-click)', '关闭（Esc）': 'Close (Esc)', '字幕窗口初始化失败：': 'Caption window failed to start: ',
    '双语字幕投屏': 'Bilingual caption projection',

    // ---- 菜单与对话框（主进程） ----
    '编辑': 'Edit', '撤销': 'Undo', '重做': 'Redo', '剪切': 'Cut', '粘贴': 'Paste', '全选': 'Select All', '视图': 'View',
    '重新加载界面': 'Reload interface', '开发者工具': 'Developer Tools', '帮助': 'Help', '主屏幕': 'Main display',
    '导出双语记录': 'Export bilingual transcript', '导出会议纪要': 'Export minutes', 'Word 文档': 'Word document', '文本文件': 'Text file',
    '会议记录': 'Meeting-transcript',


    // ---- 1.3：托盘、开机自启、会议提醒、更新、申请入口 ----
    '开始翻译': 'Start', '暂停': 'Pause', '停止': 'Stop', '继续': 'Resume', '导出': 'Export', '投屏': 'Project',
    '暂停（设备保持打开）': 'Pause (devices stay open)', '停止翻译': 'Stop translating', '继续翻译': 'Resume translating',
    '继续翻译（Ctrl/⌘+Enter）': 'Resume translating (Ctrl/⌘+Enter)', '清空屏幕上的字幕（已留档的记录不受影响）': 'Clear captions on screen (archived records are kept)',
    '导出双语记录': 'Export bilingual transcript', '常规': 'General', '当前版本': 'Current version', '检查更新': 'Check for updates', '更新地址': 'Update source',
    '开机自动启动（启动后隐藏在托盘，不打扰）': 'Start automatically at login (stays hidden in the tray)',
    '关闭窗口时最小化到托盘（翻译和会议提醒在后台继续）': 'Minimize to the tray when the window is closed (translation and meeting alerts keep running)',
    '检测到正在开会时提醒接入同声传译': 'Suggest starting interpretation when a meeting is detected', '自动检查更新': 'Check for updates automatically',
    'GitHub 仓库，如 your-name/simultaneous-interpreter': 'GitHub repository, e.g. your-name/simultaneous-interpreter',
    '新版本发布在该 GitHub 仓库的 Releases 中（需为公开仓库）。发现新版本时会提示，确认后自动下载并重启。': 'New versions are published in this GitHub repository’s Releases (it must be public). You will be notified; after you confirm, the update downloads and the app restarts.',
    '申请豆包语音 API ↗': 'Get a Doubao Speech API key ↗', '打开火山引擎控制台，开通“同声传译 2.0”并获取 API Key': 'Opens the Volcengine console to enable “Simultaneous Interpretation 2.0” and get an API key',
    '开通方舟大模型 ↗': 'Enable Ark models ↗', '打开火山方舟“开通管理”，开通纪要所用的模型': 'Opens Volcengine Ark “Model activation” to enable the model used for minutes',
    '立即更新': 'Update now', '更新说明': 'Release notes', '跳过此版本': 'Skip this version', '稍后': 'Later',
    '正在检查…': 'Checking…', '已是最新版本': 'You are up to date', '尚未设置更新地址': 'Update source not set', '下载完成，正在重启…': 'Downloaded. Restarting…',
    '新版本已下载到“下载”文件夹，请解压后替换旧版本': 'The new version was saved to your Downloads folder. Unzip it and replace the old version.',
    '更新仓库不存在、不是公开仓库，或还没有发布版本': 'The update repository does not exist, is not public, or has no releases yet',
    '当前位置无法自动替换': 'The app cannot be replaced automatically in its current location', '解压失败': 'Unzipping failed',
    '打开翻译面板': 'Open interpreter panel', '开机自动启动': 'Start at login', '检测到会议时提醒': 'Meeting alerts', '退出': 'Quit', '翻译中': 'translating',
    '会议同传仍在后台运行': 'Meeting Interpreter is still running',
    '点击屏幕顶部菜单栏的图标可以重新打开或退出。': 'Use the menu bar icon at the top of the screen to reopen or quit.',
    '点击屏幕右下角的托盘图标可以重新打开；右键可以退出。': 'Click the tray icon at the bottom right to reopen it; right-click to quit.',
    '请在“设置 › 常规”中填写 GitHub 仓库。': 'Enter the GitHub repository in “Settings › General”.', '检查更新失败': 'Update check failed',
    '发现新版本': 'Update available', '检测到您正在开会': 'Meeting detected',
    '腾讯会议': 'Tencent Meeting', '钉钉': 'DingTalk', '飞书': 'Feishu (Lark)', '企业微信': 'WeCom', '信锐会议': 'Sangfor meeting', '微信': 'WeChat', '网页会议': 'web meeting',
    '设置': 'Settings', '双语字幕投屏': 'Bilingual caption projection',
    // ---- 导出文件 ----
    '发言方,日期,时间,原文语言,原文,译文语言,译文': 'Speaker,Date,Time,Source language,Original,Target language,Translation',
    '（未翻译）': '(not translated)',
  };

  /* 带变量的句子：正则 → 英文模板。{n} 会再次翻译捕获内容，{n!} 原样保留 */
  const EN_PATTERNS = [
    [/^(\d+)\/(\d+) 个模型可用：(.+)$/, (m, tr) => `${m[1]}/${m[2]} models available: ${m[3].split('；').map(tr).join('; ')}`],
    [/^(\S+) 正常（(\d+) ms）$/, '{1!} OK ({2!} ms)'],
    [/^(?:纪要模型 )?(\S+) 额度已用完$/, '{1!}: quota used up'],
    [/^(?:纪要模型 )?(\S+) 不存在或未开通$/, '{1!}: not found or not activated'],
    [/^(?:纪要模型 )?(\S+) 账户余额不足$/, '{1!}: insufficient account balance'],
    [/^(\S+) (额度已用完|账户余额不足|不可用)，已自动换用 (\S+)$/, (m) => `${m[1]} ${{ 额度已用完: 'is out of quota', 账户余额不足: 'has insufficient balance', 不可用: 'is unavailable' }[m[2]]}; switched to ${m[3]} automatically`],
    [/^模型：(.+)$/, 'Model: {1!}'],
    [/^(.+) · 模型：(\S+)$/, (m, tr) => `${tr(m[1])} · Model: ${m[2]}`],
    [/^纪要模型都不可用：(.+?)。请在火山方舟“开通管理”中开通其他模型，并把模型 ID 加到“设置 › 会议纪要 › 模型 ID”（每行一个，按顺序使用）。$/, (m, tr) => `No minutes model is available: ${m[1].split('；').map(tr).join('; ')}. Activate another model in Volcengine Ark “Model activation” and add its model ID in “Settings › Minutes › Model ID” (one per line, used in order).`],
    [/^读到 (\d+) 个模型，点击即可加入（按加入顺序使用）：$/, 'Found {1!} models. Click to add (used in the order added):'],
    [/^会议同传 v(.+)$/, 'Meeting Interpreter v{1!}'],
    [/^版本 v(.+)$/, 'Version v{1!}'],
    [/^(.+)已切换为：(.+)$/, '{1} switched to: {2}'],
    [/^已切换为：(.+?)(（已用新服务重新连接）)?$/, (m, tr) => `Switched to: ${tr(m[1])}${m[2] ? ' (reconnected with the new service)' : ''}`],
    [/^(我方|对方)：(.+)$/, '{1}: {2}'],
    [/^已刷新，检测到 (\d+) 个音频输入设备$/, 'Refreshed: {1!} audio input device(s) found'],
    [/^请先在“设置”中填写 (.+) 的凭证$/, 'Enter credentials for {1} in Settings first'],
    [/^尚未配置 (.+) 的凭证，配置后才能开始翻译。音频会发送给该在线服务进行识别和翻译，详见设置中的隐私说明。$/, 'Credentials for {1} are not set; you can start translating once they are. Audio is sent to this online service for recognition and translation — see Privacy in Settings.'],
    [/^识别：(.+)$/, 'Recognition: {1}'],
    [/^翻译：(.+)$/, 'Translation: {1}'],
    [/^共 (\d+) 条$/, '{1!} lines'],
    [/^✓ (.+)$/, '✓ {1}'],
    [/^延迟：首字 (.+?) · 说完→译文 (.+)$/, 'Latency: first words {1!} · translation {2!}'],
    [/^(\d{4}-\d\d-\d\d) (\S+)–(\S+) · 约 (\d+) 分钟 · (\d+) 句 · (.+)$/, '{1!} {2!}–{3!} · ~{4!} min · {5!} sentences · {6}'],
    [/^更新失败：(.+?)（已暂停自动更新，检查设置后点击“立即更新”）$/, 'Update failed: {1} (auto update paused — check Settings, then click “Update now”)'],
    [/^更新失败：(.+?)（下次将自动重试）$/, 'Update failed: {1} (will retry automatically)'],
    [/^(最终版|会议进行中版本) · 更新于 (\S+)(.*)$/, (m, tr) => `${tr(m[1])} · updated ${m[2]}${tr(m[3])}`],
    [/^ · 每 (\d+) 秒自动更新 · (\d+) 秒后检查$/, ' · auto-updates every {1!} s · next check in {2!} s'],
    [/^ · 每 (\d+) 秒自动更新$/, ' · auto-updates every {1!} s'],
    [/^每 (\d+) 秒自动更新 · (\d+) 秒后检查$/, 'Auto-updates every {1!} s · next check in {2!} s'],
    [/^每 (\d+) 秒自动更新$/, 'Auto-updates every {1!} s'],
    [/^ · (.+)$/, (m, tr) => ` · ${tr(m[1])}`],
    [/^纪要更新于 (\S+)$/, 'Minutes updated {1!}'],
    [/^会议开始后，纪要会每 (\d+) 秒自动更新。$/, 'Once the meeting starts, the minutes update every {1!} s.'],
    [/^纪要已清空，之后的发言会每 (\d+) 秒自动总结。$/, 'Minutes cleared. New speech will be summarized every {1!} s.'],
    [/^已导出：(.+)$/, 'Exported: {1!}'],
    [/^已在留档文件夹保存副本$/, 'A copy was saved in the archive folder'],
    [/^Zoom API Key：(.+)$/, 'Zoom API key: {1}'],
    [/^火山凭证：API Key (.+?)；App ID (.+?)；Access Token (.+)$/, 'Volcengine credentials: API key {1}; App ID {2}; Access Token {3}'],
    [/^纪要 API Key：(.+?)(；(.*))?$/, (m, tr) => `Minutes API key: ${tr(m[1])}${m[2] ? '; ' + tr(m[3]) : ''}`],
    [/^测试失败：(.+)$/, 'Test failed: {1}'],
    [/^已保存（••••(.+)）$/, 'saved (••••{1!})'], [/^已保存（(.+)）$/, 'saved ({1})'], [/^已保存$/, 'saved'],
    [/^已保存（App ID \+ Token）$/, 'saved (App ID + Token)'],
    [/^连接正常（(\d+) ms）：(.*)$/, 'Connected ({1!} ms): {2!}'],
    [/^连接正常（握手 (\d+) ms）$/, 'Connected (handshake {1!} ms)'],
    [/^发现 (\d+) 项问题，主要在：(.+)。$/, '{1!} problem(s) found, mainly in: {2}.'],
    [/^自检失败：(.+)$/, 'Self-check failed: {1}'],
    [/^建议：(.+)$/, 'Suggestion: {1}'],
    [/^界面初始化失败：([\s\S]*?)\n\n[\s\S]*$/, 'The interface failed to start: {1!}\n\nTry “View › Reload interface” or run the self-check. Logs: Help › Open log folder'],
    [/^［会议室虚拟麦克风］ (.+)$/, '[Room virtual mic] {1!}'], [/^［虚拟设备］ (.+)$/, '[Virtual device] {1!}'], [/^［麦克风］ (.+)$/, '[Mic] {1!}'],
    [/^(.+)（系统默认）$/, '{1!} (system default)'],
    [/^屏幕 (\d+)（(.+)）$/, 'Display {1!} ({2!})'], [/^主屏幕（(.+)）$/, 'Main display ({1!})'],
    [/^(.+)发言，译为(.+)$/, '{1} speech, translated to {2}'],
    [/^(中|日|英|韩)→(中|日|英|韩)$/, '{1}→{2}'],
    [/^当前 macOS (\S+)：系统声音采集需要 macOS 14\.2 及以上才稳定。若“对方”无声，请升级 macOS，或改用会议软件的音频输出到虚拟声卡。$/, 'macOS {1!}: system audio capture is reliable on macOS 14.2 or later. If “Other side” is silent, update macOS or route the meeting app’s audio to a virtual audio device.'],
    [/^设备打开失败：(.+)$/, 'Failed to open the device: {1!}'],
    [/^音频处理初始化失败：(.+)$/, 'Audio processing failed to start: {1!}'],
    [/^(.+)（(\d+) Hz，(.+) 声道 → 16 kHz 单声道）$/, '{1} ({2!} Hz, {3!} ch → 16 kHz mono)'],
    [/^正在第 (\d+) 次重新连接…$/, 'Reconnecting (attempt {1!})…'],
    [/^([\s\S]+)（(\d+) 秒后第 (\d+) 次重连，可点击“停止”）$/, '{1} (reconnect attempt {3!} in {2!} s; click “Stop” to cancel)'],
    [/^连续重连 (\d+) 次仍失败，已停止重试。(?:原因：(.+?))? 请检查网络后点击“重试”。$/, (m, tr) => `Reconnecting failed ${m[1]} times; stopped retrying.${m[2] ? ' Reason: ' + tr(m[2]) : ''} Check the network and click “Retry”.`],
    [/^网络证书错误（(.+?)）：.*$/, 'Network certificate error ({1!}): usually a company proxy or security software is intercepting encrypted connections, or the computer clock is wrong. Check the system time, or ask IT to allow the translation service’s servers.'],
    [/^翻译服务暂时不可用（HTTP (\d+)），正在重试。$/, 'The translation service is temporarily unavailable (HTTP {1!}); retrying.'],
    [/^服务拒绝了请求（HTTP (\d+)）：(.*)$/, 'The service rejected the request (HTTP {1!}): {2!}'],
    [/^发生错误：(.*)$/, 'Error: {1!}'],
    [/^火山同传参数错误：(.+?)。请检查语言方向是否受支持（源或目标须为中文\/英文）。$/, 'Volcengine parameter error: {1!}. Check that the language direction is supported (source or target must be Chinese/English).'],
    [/^音频等待超时：(.+)$/, 'Audio wait timeout: {1!}'], [/^音频格式不被接受：(.+)$/, 'Audio format not accepted: {1!}'],
    [/^火山服务内部错误：(.+)$/, 'Volcengine internal error: {1!}'],
    [/^火山鉴权失败：(.+?)。请检查 API Key 或 App ID \/ Access Token，并确认已开通“同声传译 2\.0”。$/, 'Volcengine authentication failed: {1!}. Check the API key or App ID / Access Token and make sure “Simultaneous Interpretation 2.0” is enabled.'],
    [/^火山鉴权失败（HTTP (\d+)）：.*$/, 'Volcengine authentication failed (HTTP {1!}): check the credentials and make sure “Simultaneous Interpretation 2.0” is enabled (resource volc.service_type.10053).'],
    [/^火山账户额度不足或欠费：(.+)$/, 'Volcengine account is out of credit: {1!}'], [/^火山同传错误：(.+)$/, 'Volcengine interpretation error: {1!}'],
    [/^火山返回：(.+)$/, 'Volcengine returned: {1!}'], [/^无法解析火山返回数据：(.+)$/, 'Could not parse Volcengine data: {1!}'],
    [/^(.+)（错误码 (\d+)）$/, '{1!} (code {2!})'],
    [/^请核对数字：(.+)$/, 'Please check numbers: {1!}'],
    [/^当前版本 v(.+)$/, 'Current version v{1!}'],
    [/^发现新版本 v(\S+)（当前 v(\S+)）(?:：(.*))?$/, (m) => `New version v${m[1]} available (current v${m[2]})${m[3] ? ': ' + m[3] : ''}`],
    [/^发现新版本 v(\S+)，但没有找到适合本机的安装包，请到发布页下载$/, 'New version v{1!} is available, but there is no package for this computer — please download it from the release page'],
    [/^发现新版本 v(\S+)$/, 'New version v{1!} available'],
    [/^正在下载更新 (\d+)%$/, 'Downloading update {1!}%'],
    [/^同声传译 v(\S+) 已发布，点击查看并更新。$/, 'Simultaneous Interpreter v{1!} is available. Click to view and update.'],
    [/^检测到您正在开会（(.+)），是否接入同声传译翻译？点击打开翻译面板。$/, 'A meeting is running ({1!}). Start simultaneous interpretation? Click to open the interpreter panel.'],
    [/^检查更新失败：(.+)$/, 'Update check failed: {1}'], [/^下载更新失败：(.+)$/, 'Update download failed: {1}'],
    [/^下载不完整（(.+)）$/, 'Incomplete download ({1!})'], [/^连接超时$/, 'connection timed out'],

    [/^界面加载失败（(.+)）。$/, 'The interface failed to load ({1!}).'],
    [/^界面进程异常退出（(.+)）。后台记录已保留。$/, 'The interface process exited unexpectedly ({1!}). Background records are kept.'],
    [/^日志位置：(.+)$/, 'Log location: {1!}'],
    [/^([\s\S]+)（重试中）$/, '{1} (retrying)'],
    [/^模型不存在或未开通：(.+?)。.*$/, 'Model not found or not enabled: {1!}. Enter an enabled model ID (or endpoint ID) in “Settings › Minutes”.'],
    // 自检
    [/^界面响应 (\d+) ms$/, 'UI responded in {1!} ms'],
    [/^v(\S+)（(macOS|Windows|\S+) (\S+)）$/, 'v{1!} ({2!} {3!})'],
    [/^macOS 麦克风权限：(.+)$/, 'macOS microphone permission: {1}'],
    [/^屏幕与系统录音权限：(.+)$/, 'Screen & system audio recording permission: {1}'],
    [/^检测到 (\d+) 个输入设备：(.+)$/, '{1!} input device(s): {2!}'],
    [/^(我方|对方)收音$/, '{1} capture'],
    [/^设备已打开并收到音频(，正在检测到讲话)?(；(.+))?$/, (m, tr) => `Device open and receiving audio${m[1] ? ', speech detected' : ''}${m[2] ? '; ' + tr(m[3]) : ''}`],
    [/^无法解析 (\S+)（(.+)）$/, 'Cannot resolve {1!} ({2!})'],
    [/^可以访问 (\S+)（HTTP (\d+)，往返 (\d+) ms）$/, '{1!} reachable (HTTP {2!}, round-trip {3!} ms)'],
    [/^公司网络可能进行了 HTTPS 拦截，请联系 IT 放行 (\S+)。$/, 'A company network may be intercepting HTTPS; ask IT to allow {1!}.'],
    [/^翻译正常（(\d+) ms）：(.*)$/, 'Translation OK ({1!} ms): {2!}'],
    [/^中位数 (.+?)，90% 在 (.+?) 以内（(\d+) 句）$/, 'Median {1}, 90% within {2} ({3!} sentences)'],
    [/^中位数 (.+?)，90% 在 (.+?) 以内$/, 'Median {1}, 90% within {2}'],
    [/^([\d.]+) 秒$/, '{1!} s'],
    [/^导出失败：(.+?)(（文件可能正在被 Word 打开）)?$/, (m) => `Export failed: ${m[1]}${m[2] ? ' (the file may be open in Word)' : ''}`],
  ];

  const DICTS = { en: { exact: EN_EXACT, patterns: EN_PATTERNS } };
  const LANGS = [{ id: 'zh', name: '中文' }, { id: 'en', name: 'English' }];
  let lang = 'zh';

  function trCore(s, dict, depth) {
    if (dict.exact[s] !== undefined) return dict.exact[s];
    if (depth > 4) return s;
    for (const [re, tpl] of dict.patterns) {
      const m = s.match(re);
      if (!m) continue;
      if (typeof tpl === 'function') return tpl(m, (x) => (x == null ? '' : trCore(x, dict, depth + 1)));
      return tpl.replace(/\{(\d+)(!?)\}/g, (_, n, raw) => {
        const v = m[+n] == null ? '' : m[+n];
        return raw ? v : trCore(v, dict, depth + 1);
      });
    }
    // 用顿号连接的列表：逐项翻译
    if (s.includes('、')) {
      const parts = s.split('、');
      const out = parts.map((p) => trCore(p, dict, depth + 1));
      if (out.some((o, i) => o !== parts[i])) return out.join(', ');
    }
    return s;
  }

  /** 翻译一段文字（保留首尾空白）；当前为中文或找不到译文时原样返回 */
  function tr(text) {
    if (lang === 'zh' || text == null) return text;
    const dict = DICTS[lang];
    if (!dict) return text;
    const s = String(text);
    const m = s.match(/^(\s*)([\s\S]*?)(\s*)$/);
    if (!m[2] || !/[㐀-鿿＀-￯“”…：，。（）【】［］]/.test(m[2])) return s;
    const out = trCore(m[2], dict, 0);
    return out === m[2] ? s : m[1] + out + m[3];
  }

  function setLang(l) { lang = DICTS[l] || l === 'zh' ? l : 'zh'; }
  function getLang() { return lang; }

  const api = { tr, setLang, getLang, LANGS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.I18N = api;
})(typeof window !== 'undefined' ? window : this);
