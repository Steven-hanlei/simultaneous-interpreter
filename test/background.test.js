'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { cmpVersion, pickAsset } = require('../src/main/updater');
const { parseWindowsMicUsage, parseMacAssertions, appName } = require('../src/main/meeting-detect');

test('版本比较', () => {
  assert.strictEqual(cmpVersion('1.3.0', '1.2.4'), 1);
  assert.strictEqual(cmpVersion('v1.2.10', '1.2.9'), 1);
  assert.strictEqual(cmpVersion('1.2.4', '1.2.4'), 0);
  assert.strictEqual(cmpVersion('1.2', '1.2.1'), -1);
});

const assets = [
  { name: '同声传译-1.3.1.exe', browser_download_url: 'u1', size: 1 },
  { name: '同声传译-1.3.1-安装版.exe', browser_download_url: 'u2', size: 1 },
  { name: '同声传译-1.3.1-mac-arm64.zip', browser_download_url: 'u3', size: 1 },
  { name: '同声传译-1.3.1-mac-x64.zip', browser_download_url: 'u4', size: 1 },
  { name: '1.3.1-mac-x64.dmg', browser_download_url: 'u5', size: 1 },
];

test('按平台挑选安装包', () => {
  assert.strictEqual(pickAsset(assets, { platform: 'win32', arch: 'x64', portable: true, version: '1.3.1' }).browser_download_url, 'u1');
  assert.strictEqual(pickAsset(assets, { platform: 'win32', arch: 'x64', portable: false, version: '1.3.1' }).browser_download_url, 'u2');
  assert.strictEqual(pickAsset(assets, { platform: 'darwin', arch: 'arm64', version: '1.3.1' }).browser_download_url, 'u3');
  assert.strictEqual(pickAsset(assets, { platform: 'darwin', arch: 'x64', version: '1.3.1' }).browser_download_url, 'u4');
  // GitHub 把中文文件名改写后，仍能按版本号与平台关键字找到
  const renamed = [{ name: 'default.1.3.1.exe', browser_download_url: 'r1' }, { name: '-1.3.1-mac-arm64.zip', browser_download_url: 'r2' }];
  assert.strictEqual(pickAsset(renamed, { platform: 'win32', portable: true, version: '1.3.1' }).browser_download_url, 'r1');
  assert.strictEqual(pickAsset(renamed, { platform: 'darwin', arch: 'arm64', version: '1.3.1' }).browser_download_url, 'r2');
  assert.strictEqual(pickAsset(assets, { platform: 'darwin', arch: 'arm64', version: '9.9.9' }), null);
});

test('Windows 麦克风占用记录：只认正在使用（LastUsedTimeStop 为 0）的程序', () => {
  const out = [
    'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone\\NonPackaged\\C:#Program Files (x86)#Tencent#WeMeet#3.26#wemeetapp.exe',
    '    LastUsedTimeStart    REG_QWORD    0x1db4f5a1c2d3e4f',
    '    LastUsedTimeStop    REG_QWORD    0x0',
    '',
    'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone\\NonPackaged\\C:#Users#a#AppData#Roaming#Zoom#bin#Zoom.exe',
    '    LastUsedTimeStart    REG_QWORD    0x1db4f5a1c2d3e4f',
    '    LastUsedTimeStop    REG_QWORD    0x1db4f5a1c2d4000',
    '',
    'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone\\MSTeams_8wekyb3d8bbwe',
    '    LastUsedTimeStart    REG_QWORD    0x1db4f5a1c2d3e4f',
    '    LastUsedTimeStop    REG_QWORD    0x0',
    '',
    'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone\\NonPackaged\\C:#Users#a#AppData#Local#Temp#2abc#会议同传.exe',
    '    LastUsedTimeStart    REG_QWORD    0x1db4f5a1c2d3e4f',
    '    LastUsedTimeStop    REG_QWORD    0x0',
  ].join('\r\n');
  const ids = parseWindowsMicUsage(out);
  assert.strictEqual(ids.length, 3);
  const names = ids.map(appName).filter(Boolean);
  assert.deepStrictEqual(names, ['腾讯会议', 'Microsoft Teams']); // 本软件自己不算
});

test('macOS 电源断言：识别会议软件与网页会议', () => {
  const out = `Listed by owning process:
   pid 812(zoom.us): [0x0000a1b2] 00:12:31 PreventUserIdleDisplaySleep named: "Zoom is in a meeting"
   pid 433(Google Chrome): [0x0000a1b3] 00:05:02 PreventUserIdleDisplaySleep named: "WebRTC has active PeerConnections"
   pid 120(coreaudiod): [0x0000a1b4] 00:00:10 PreventUserIdleSystemSleep named: "com.apple.audio.context"`;
  const a = parseMacAssertions(out);
  assert.strictEqual(a.length, 3);
  assert.strictEqual(appName(`${a[0].proc} ${a[0].name}`), 'Zoom');
  assert.match(a[1].name, /WebRTC/);
  assert.strictEqual(appName(`${a[2].proc} ${a[2].name}`), null);
});

test('pickAsset：GitHub 删掉中文后的文件名，以及英文文件名 + 中文显示名', () => {
  const { pickAsset } = require('../src/main/updater');
  const mk = (name, label) => ({ name, label, browser_download_url: 'https://x/' + name });
  const stripped = [mk('-1.3.0-.exe'), mk('-1.3.0.exe'), mk('-1.3.0-mac-arm64.zip'), mk('-1.3.0-mac-x64.zip')];
  assert.equal(pickAsset(stripped, { platform: 'win32', portable: true, version: '1.3.0' }).name, '-1.3.0.exe');
  assert.equal(pickAsset(stripped, { platform: 'win32', portable: false, version: '1.3.0' }).name, '-1.3.0-.exe');
  const ascii = [mk('TongShengChuanYi-1.4.0-Windows-setup.exe', '同声传译-1.4.0-安装版.exe'), mk('TongShengChuanYi-1.4.0-Windows-portable.exe', '同声传译-1.4.0.exe'), mk('TongShengChuanYi-1.4.0-mac-arm64.zip')];
  assert.equal(pickAsset(ascii, { platform: 'win32', portable: true, version: '1.4.0' }).name, 'TongShengChuanYi-1.4.0-Windows-portable.exe');
  assert.equal(pickAsset(ascii, { platform: 'win32', portable: false, version: '1.4.0' }).name, 'TongShengChuanYi-1.4.0-Windows-setup.exe');
  assert.equal(pickAsset(ascii, { platform: 'darwin', arch: 'arm64', version: '1.4.0' }).name, 'TongShengChuanYi-1.4.0-mac-arm64.zip');
});
