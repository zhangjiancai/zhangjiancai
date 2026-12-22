// Metadata for the Windows services manager, based on the 2026-12-19 audit
// of this machine's Win32_Service inventory.
//
// critical: the small set where stopping / disabling can break Windows, remote
// access, security or the portal's own management channel. Those mutations need
// a typed service-name confirmation. Other services still get a normal UI
// confirmation; caution is an extra visual warning only.
export const CRITICAL_WINDOWS_SERVICES = Object.freeze({
  RpcSs: 'RPC 核心，停止后大量系统功能与任务计划程序会失效',
  RpcEptMapper: 'RPC 端点映射，停止后 WMI / 任务计划程序可能失效',
  DcomLaunch: 'DCOM 服务控制核心，停止后开始菜单、远程管理会异常',
  BrokerInfrastructure: '后台任务基础设施，停止后后台应用与系统任务异常',
  CoreMessagingRegistrar: '核心消息注册，停止后窗口与系统消息可能异常',
  LSM: '本地会话管理器，停止后登录会话与桌面功能会失效',
  Power: '电源策略管理，停止后睡眠、电源计划可能异常',
  SamSs: '安全账户管理器，停止后账户认证与登录会失败',
  PlugPlay: '即插即用，停止后设备检测与热插拔会失效',
  ProfSvc: '用户配置文件服务，停止后当前与后续登录会异常',
  UserManager: '用户管理器，停止后用户会话与账户功能会异常',
  SystemEventsBroker: '系统事件代理，停止后 WinRT 与后台任务会异常',
  EventLog: 'Windows 事件日志，停止后系统诊断与依赖它的服务会异常',
  Schedule: '任务计划程序，停止后桌面工具自启与看门狗都会失效',
  Winmgmt: 'WMI 管理服务，停止后导航站状态采集与大量管理功能会失效',
  TextInputManagementService: '文本输入管理，停止后输入法与触摸键盘可能失效',
  EventSystem: '事件系统，停止后被依赖的若干设备与网络服务会异常',
  StateRepository: '状态存储库，停止后开始菜单、RDP 等依赖它的功能会异常',
  BFE: '基础筛选引擎，停止后防火墙与网络隔离会失效',
  mpssvc: 'Windows 防火墙，停止后入站防护与网络规则失效',
  Dhcp: 'DHCP 客户端，停止后地址续租与网络配置会异常',
  Dnscache: 'DNS 客户端缓存，停止后域名解析可能失败',
  nsi: '网络存储接口，停止后网络连接与 Tailscale 会异常',
  netprofm: '网络列表服务，停止后网络位置与连接状态会异常',
  iphlpsvc: 'IP 助手，停止后 Tailscale 等隧道与网络功能会异常',
  WinHttpAutoProxySvc: 'WinHTTP 自动代理，停止后部分网络与 Tailscale 依赖会异常',
  Tailscale: 'Tailscale 网络，停止后远程打开本页和 RDP 会断开（局域网访问通常不受影响）',
  TermService: '远程桌面服务，停止后 RDP 会立即断开',
  UmRdpService: '远程桌面用户会话管理，停止后 RDP 连接会中断',
  SessionEnv: '远程桌面配置，停止后 RDP 会话配置失效',
  HipsDaemon: '火绒安全主动防护守护，停止后实时防护会失效',
});

// Secondary warning set from the audit: not typed-confirmation level, but
// still worth an explicit note in the detail sheet before stopping/setting.
const CAUTION_WINDOWS_SERVICES = new Set([
  'Appinfo', 'CryptSvc', 'gpsvc', 'KeyIso', 'VaultSvc', 'TokenBroker', 'NgcCtnrSvc', 'NgcSvc', 'wlidsvc',
  'wscsvc', 'WinDefend', 'WdNisSvc', 'MDCoreSvc', 'SecurityHealthService', 'Sense', 'webthreatdefsvc',
  'webthreatdefusersvc_9930a', 'HRWSCCtrl', 'AudioEndpointBuilder', 'Audiosrv', 'IntelAudioService',
  'RtkAudioUniversalService', 'WavesSysSvc', 'BTAGService', 'NVDisplay.ContainerLocalSystem',
  'NvContainerLocalSystem', 'igfxCUIService2.0.0.0', 'cplspcon', 'DispBrokerDesktopSvc', 'camsvc',
  'SessionSvc', 'Wbiosrvc', 'WlanSvc', 'QcomWlanSrv', 'AtherosSvc', 'PIEServiceNew', 'Wcmsvc', 'NlaSvc',
  'LanmanWorkstation', 'clash_verge_service', 'HvHost', 'vmcompute', 'WSLService', 'hns',
  'WeType Management Service',
]);

export function decorateWindowsServices(services) {
  return (services || []).map((service) => {
    const criticalReason = CRITICAL_WINDOWS_SERVICES[service.name] || '';
    return {
      ...service,
      critical: Boolean(criticalReason),
      criticalReason,
      caution: !criticalReason && CAUTION_WINDOWS_SERVICES.has(service.name),
    };
  });
}

export function isCriticalWindowsService(name) {
  return Object.hasOwn(CRITICAL_WINDOWS_SERVICES, String(name || ''));
}
