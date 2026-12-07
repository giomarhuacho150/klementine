export type PowerModeId = "quiet" | "balanced" | "turbo";

export type FanModeId = "auto" | "breeze" | "turbo" | "manual";

export type CpuLimitMode = "eco" | "gaming" | "turbo" | "custom";

export type PowerProfile = "Silencio" | "Equilibrado" | "Turbo";

export type HardwareBackend = "linuwu-sense" | "asus" | "acpi" | "universal";

export interface BackendCapabilities {
  fanControl: boolean;
  fanSensors: boolean;
  batteryLimiter: boolean;
  cpuEpp: boolean;
  raplPower: boolean;
}

export interface DetectedGpu {
  pciAddress: string;
  vendor: string;
  name: string;
  kind: "integrated" | "dedicated" | string;
  driver: string;
}

export interface SystemProfile {
  appVersion: string;
  distroName: string;
  kernelVersion: string;
  vendor: string;
  modelName: string;
  boardName: string;
  cpuModel: string;
  cpuPhysicalCores: number;
  cpuLogicalThreads: number;
  gpus: DetectedGpu[];
  hardwareBackend: HardwareBackend;
  capabilities: BackendCapabilities;
}

export interface HardwareState {
  batteryLimiter: boolean;
  maxFan: boolean;
  fanMode: FanModeId;
  fanSpeedPct: [number, number];
  powerMode: PowerModeId;
  cpuEpp: string;
  cpuMaxPerfPct: number;
  cpuLimitMode: CpuLimitMode;
  nitroSenseAvailable: boolean;
  helperInstalled: boolean;
}

export interface TopProcess {
  pid: number;
  name: string;
  cpuPct: number;
  memMb: number;
}

export interface CoreTelemetry {
  index: number;
  usage: number;
  freqGhz: number;
  coreType: "P" | "E" | null;
}

export interface CpuTelemetry {
  modelName: string;
  physicalCores: number;
  logicalThreads: number;
  isHybrid: boolean;
  globalUsage: number;
  tempC: number;
  currentFreqGhz: number;
  maxFreqGhz: number;
  packagePowerW: number | null;
  epp: string;
  governor: string;
  turboEnabled: boolean;
  maxPerfPct: number;
  cpuLimitMode: CpuLimitMode;
  cores: CoreTelemetry[];
  topProcesses: TopProcess[];
}

export interface GpuAppProcess {
  pid: number;
  name: string;
  vramMb: number;
  kind: "graphics" | "compute" | "both" | string;
}

export interface DedicatedGpuTelemetry {
  name: string;
  vendor: string;
  pciAddress: string;
  driver: string;
  powerState: "active" | "suspended" | string;
  usagePct: number;
  tempC: number;
  powerW: number;
  powerLimitW: number;
  powerMaxLimitW: number;
  vramUsedMb: number;
  vramTotalMb: number;
  coreClockMhz: number;
  memClockMhz: number;
  maxCoreClockMhz: number;
  activeApps: GpuAppProcess[];
}

export interface IntegratedGpuTelemetry {
  name: string;
  vendor: string;
  pciAddress: string;
  driver: string;
  powerState: "active" | "suspended" | string;
  currentFreqMhz: number | null;
  maxFreqMhz: number | null;
}

export interface GpuTelemetry {
  dedicated: DedicatedGpuTelemetry | null;
  integrated: IntegratedGpuTelemetry | null;
}

export interface SystemMetrics {
  productName: string;
  boardName: string;
  cpuUsage: number;
  cpuTempC: number;
  cpuFreqGhz: number;
  gpuUsage: number;
  gpuTempC: number;
  gpuPowerW: number;
  totalPowerW: number;
  dgpuSuspended: boolean;
  ramUsedGb: number;
  ramTotalGb: number;
  ssdUsagePercent: number;
  batteryPercent: number;
  batteryHealthPct: number | null;
  batteryCycles: number | null;
  batteryStatus: string | null;
  batteryPowerW: number | null;
  uptimeSecs: number | null;
  fansRpm: number[];
  hardware: HardwareState;
  cpuDetail: CpuTelemetry;
  gpuDetail: GpuTelemetry;
}

export interface MetricsHistory {
  cpuTempC: number[];
  cpuUsage: number[];
  cpuFreqGhz: number[];
  fanCpuRpm: number[];
  fanGpuRpm: number[];
  gpuUsage: number[];
  gpuTempC: number[];
}

export interface SessionMetricsStats {
  cpuTempPeak: number;
  cpuFreqPeak: number;
  cpuUsageAvg: number;
  fanCpuMin: number | null;
  fanCpuMax: number | null;
  fanGpuMin: number | null;
  fanGpuMax: number | null;
}

export interface LocalWallpaper {
  name: string;
  path: string;
}

export interface WallpaperSlide {
  id: string;
  name: string;
  src: string;
  localPath?: string;
}

export interface DriverDiagnostic {
  moduleName: string;
  loaded: boolean;
  nitroV4: boolean | null;
  interfacePath: string | null;
  summary: string;
}

export interface PermissionsDiagnostic {
  helperPath: string;
  helperInstalled: boolean;
  helperExecutable: boolean;
  policyInstalled: boolean;
  polkitRuleStatus:
    | "authorized"
    | "installed"
    | "auth_required"
    | "protected"
    | "missing"
    | string;
  polkitSummary: string;
}

export interface SystemDiagnostics {
  appVersion: string;
  distroName: string;
  kernelVersion: string;
  modelName: string;
  boardName: string;
  hardwareBackend: HardwareBackend;
  driver: DriverDiagnostic;
  permissions: PermissionsDiagnostic;
}

export type TelemetryIntervalMs = 1000 | 2000 | 3000;

export type MotionPreference = "auto" | "reduced";

export type AppearanceMode = "dark" | "light" | "adaptive";

export type AdaptiveColorIntensity = "subtle" | "vivid";

export type WindowTransparency = "solid" | "ambient";

export type FeedbackCategory = "Sugerencia" | "Fallo" | "Comentario";

export interface AppSettings {
  telemetryIntervalMs: TelemetryIntervalMs;
  motionPreference: MotionPreference;
  appearanceMode: AppearanceMode;
  adaptiveColorIntensity: AdaptiveColorIntensity;
  windowTransparency: WindowTransparency;
  showWelcomeOnStart: boolean;
  minimizeToTrayOnClose: boolean;
  pauseWhenHidden: boolean;
  thermalAlertsEnabled: boolean;
}

export type SettingsSubTab = "Personalizar" | "Actualizaciones" | "Comunidad";

export type UpdateStatus =
  | "update_available"
  | "up_to_date"
  | "no_releases"
  | "offline"
  | "unavailable";

export interface UpdateCheckResult {
  currentVersion: string;
  latestVersion: string | null;
  updateAvailable: boolean;
  releaseUrl: string | null;
  notes: string | null;
  status: UpdateStatus;
  message: string;
}

export interface AutostartStatus {
  enabled: boolean;
  startMinimized: boolean;
  desktopFilePath: string;
}

export interface StartupState {
  startedMinimized: boolean;
  monitoringPaused: boolean;
  miniPillMode: boolean;
  windowVisible: boolean;
}

export type NavTab =
  | "Portada"
  | "Ventiladores"
  | "CPU"
  | "GPU"
  | "Consejos"
  | "Ajustes";

export type FindingSeverity = "critical" | "improvable" | "optimal";

export type DiagnosticActionId =
  | "enable_battery_80"
  | "apply_gaming_90"
  | "set_fans_auto"
  | "open_gpu_view"
  | "open_cpu_view"
  | "open_fans_view";

export interface AreaScore {
  id: string;
  label: string;
  score: number;
  status: string;
}

export interface DiagnosticFinding {
  id: string;
  area: string;
  title: string;
  severity: FindingSeverity;
  metricBadge: string;
  explanation: string;
  detailNote: string;
  actionId: DiagnosticActionId | null;
  actionLabel: string | null;
}

export interface DeepDiagnosticReport {
  overallScore: number;
  overallLabel: string;
  executiveSummary: string;
  areaScores: AreaScore[];
  findings: DiagnosticFinding[];
  exportText: string;
  sampleCount: number;
  durationMs: number;
  timestampEpochSecs: number;
}

export interface DiagnosticProgressEvent {
  phase: number;
  totalPhases: number;
  label: string;
  progress: number;
}

export interface UserPreset {
  id: string;
  name: string;
  cpuMode: CpuLimitMode;
  cpuCustomPct?: number;
  fanMode: FanModeId;
  fanSpeedPct: [number, number];
}
