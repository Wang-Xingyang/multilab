import { LocalRuntimeProvider } from './runtime/LocalRuntimeProvider.js';
import { SshRuntimeProvider } from './runtime/SshRuntimeProvider.js';
import { SimulatedSshRuntimeProvider } from './runtime/SimulatedSshRuntimeProvider.js';
import { RuntimeManager } from './runtime/RuntimeManager.js';
import { PackageService } from './services/PackageService.js';
import { GeneratedPreviewService } from './services/GeneratedPreviewService.js';
import { LivePreviewService } from './services/LivePreviewService.js';
import { SaveService } from './services/SaveService.js';
import { RuntimeAccess } from './services/RuntimeAccess.js';
import { WorkspaceService } from './services/WorkspaceService.js';
import { CommandService } from './services/CommandService.js';
import { LiveStateService } from './services/LiveStateService.js';
import { NotebookKernelService } from './services/NotebookKernelService.js';
import { PythonEnvironmentService } from './services/PythonEnvironmentService.js';
import { CommandScriptDeployment } from './services/CommandScriptDeployment.js';
import { SshConnectionStore } from './services/SshConnectionStore.js';
import { EnvironmentPreferenceStore } from './services/EnvironmentPreferenceStore.js';
import { MlabArchiveService } from './services/MlabArchiveService.js';
import { MlabSaveArchiveService } from './services/MlabSaveArchiveService.js';
import { PackageLibrary } from './services/PackageLibrary.js';
import { SecurityPolicyService } from './services/SecurityPolicyService.js';
import { DiagnosticsService } from './services/DiagnosticsService.js';
import { RuntimeCoordinator } from './services/RuntimeCoordinator.js';
import { RuntimeTrace } from './runtime/RuntimeTrace.js';
import { instrumentRuntimeSession } from './runtime/RuntimeInstrumentation.js';
import { DevRuntimeSettings } from './services/DevRuntimeSettings.js';
import { TutorialEventBus } from './services/TutorialEventBus.js';
import { ExclusiveRunner } from './services/ExclusiveRunner.js';
import { describePlayer, localLabSupported as defaultLocalLabSupported } from './platform.js';

export function createServices(config, { localLabSupported = defaultLocalLabSupported } = {}) {
  const devToolsEnabled = config.devTools !== false;
  const devState = {
    simulateSsh: Boolean(config.simulateSsh),
    simulatedSshLatencyMs: Math.max(0, Number(config.simulatedSshLatencyMs) || 0),
  };
  const runtimeTrace = new RuntimeTrace({
    enabled: devToolsEnabled,
    capacity: 400,
  });
  runtimeTrace.setSimulation({
    enabled: devState.simulateSsh,
    delayMs: devState.simulateSsh ? devState.simulatedSshLatencyMs : 0,
  });
  const nativeLocalProvider = new LocalRuntimeProvider({
    workspaceDir: config.workspaceDir,
    hostSavesDir: config.hostSavesDir,
    notebookPython: config.notebookPython,
  });
  const simulatedLocalProvider = new SimulatedSshRuntimeProvider({
    workspaceDir: config.workspaceDir,
    hostSavesDir: config.hostSavesDir,
    runtimeStateDir: config.runtimeStateDir,
    notebookPython: config.notebookPython,
  });
  const localRuntimeProvider = devState.simulateSsh ? simulatedLocalProvider : nativeLocalProvider;
  const sshConnectionStore = new SshConnectionStore({ runtimeStateDir: config.runtimeStateDir });
  const environmentStore = new EnvironmentPreferenceStore({ runtimeStateDir: config.runtimeStateDir });
  const sshRuntimeProvider = new SshRuntimeProvider({
    workspaceDir: config.workspaceDir,
    connectionStore: sshConnectionStore,
    wrapSession: session => instrumentRuntimeSession(session, {
      trace: runtimeTrace,
      provider: 'ssh',
    }),
  });
  nativeLocalProvider.session = instrumentRuntimeSession(nativeLocalProvider.session, {
    trace: runtimeTrace,
    provider: 'local',
  });
  const simulatedDelay = devToolsEnabled
    ? () => (devState.simulateSsh ? devState.simulatedSshLatencyMs : 0)
    : (devState.simulateSsh ? devState.simulatedSshLatencyMs : 0);
  simulatedLocalProvider.session = instrumentRuntimeSession(simulatedLocalProvider.session, {
    trace: runtimeTrace,
    provider: 'simulated-ssh',
    simulateDelayMs: simulatedDelay,
  });
  const archiveService = new MlabArchiveService();
  const packageLibrary = new PackageLibrary({
    libraryDir: config.packageLibraryDir,
    archiveService,
    runtimeStateDir: config.runtimeStateDir,
  });
  const packageService = new PackageService({
    tutorialsDir: config.tutorialsDir,
    packageLibrary,
  });
  const eventBus = new TutorialEventBus();
  const runtimeManager = new RuntimeManager({
    providers: {
      local: localRuntimeProvider,
      ssh: sshRuntimeProvider,
    },
    localLabSupported,
    onSessionChange: session => eventBus.setRuntimeSession(session),
  });
  const exclusiveRunner = new ExclusiveRunner();
  const workspaceService = new WorkspaceService({
    runtimeManager,
    workspaceDir: config.workspaceDir,
    eventBus,
    runExclusive: fn => exclusiveRunner.run(fn),
  });
  const runtimeAccess = new RuntimeAccess({ runtimeManager });
  const livePreviewService = new LivePreviewService();
  let notebookKernelService = null;
  const shutdownNotebookKernel = reason => (
    notebookKernelService ? notebookKernelService.shutdown({ reason }) : Promise.resolve()
  );
  const pythonEnvironmentService = new PythonEnvironmentService({
    packageService,
    runtimeManager,
    runtimeStateDir: config.runtimeStateDir,
    shutdownNotebookKernel,
  });
  const saveService = new SaveService({
    runtimeStateDir: config.runtimeStateDir,
    workspaceService,
    packageService,
    runtimeAccess,
    livePreview: livePreviewService,
    eventBus,
    exclusiveRunner,
    shutdownNotebookKernel,
  });
  const saveArchiveService = new MlabSaveArchiveService({ saveService });
  const securityPolicyService = new SecurityPolicyService({
    packageService,
  });
  const generatedPreviewService = new GeneratedPreviewService({
    packageService,
    runtimeManager,
    saveService,
  });
  const scriptDeployment = new CommandScriptDeployment({
    mode: config.scriptDeployMode || 'on-exec',
    trace: runtimeTrace,
  });
  const commandService = new CommandService({
    packageService,
    runtimeManager,
    securityPolicyService,
    saveService,
    scriptDeployment,
    generatedPreview: generatedPreviewService,
    livePreview: livePreviewService,
    pythonEnvironment: pythonEnvironmentService,
    eventBus,
  });
  const isSimulatedSshActive = () => {
    const provider = runtimeManager.getActiveProvider?.() || null;
    return provider?.kind === 'local' && provider?.simulatedSsh === true;
  };
  const getSimulatedLatencyMs = () => (
    isSimulatedSshActive()
      ? Math.max(0, Number(devState.simulatedSshLatencyMs) || 0)
      : 0
  );
  notebookKernelService = new NotebookKernelService({
    packageService,
    runtimeManager,
    saveService,
    notebookPython: nativeLocalProvider.session.python || config.notebookPython || 'python3',
    pythonEnvironment: pythonEnvironmentService,
    runtimeTrace,
    getSimulatedLatencyMs,
  });

  const getRuntimeSession = () => runtimeManager.getSession();
  const playerPayload = () => {
    const simulatedSsh = isSimulatedSshActive();
    return {
      ...describePlayer(),
      local_lab_supported: Boolean(localLabSupported()),
      local_lab_initialized: Boolean(nativeLocalProvider.isInitialized?.()),
      selected_environment: runtimeManager.getSelectedProviderKind(),
      dev_tools: devToolsEnabled,
      simulated_ssh: simulatedSsh,
      simulated_ssh_latency_ms: simulatedSsh
        ? Math.max(0, Number(devState.simulatedSshLatencyMs) || 0)
        : 0,
    };
  };

  const runtimeCoordinator = new RuntimeCoordinator({
    packageService,
    saveService,
    workspaceService,
    runtimeManager,
    sshRuntimeProvider,
    environmentStore,
    localLabSupported,
    livePreview: livePreviewService,
    notebookKernel: notebookKernelService,
    eventBus,
  });

  const diagnosticsService = new DiagnosticsService({
    packageService,
    runtimeManager,
    workspaceService,
    sshRuntimeProvider,
    playerPayload,
    simulatedSsh: Boolean(config.simulateSsh),
    simulatedSshLatencyMs: config.simulatedSshLatencyMs || 0,
    devTools: devToolsEnabled,
    pythonEnvironment: pythonEnvironmentService,
    getDevState: () => ({
      simulateSsh: devState.simulateSsh,
      simulatedSshLatencyMs: devState.simulatedSshLatencyMs,
    }),
  });
  const liveStateService = new LiveStateService({
    packageService,
    runtimeManager,
    securityPolicyService,
    saveService,
    workspaceService,
    scriptDeployment,
    pythonEnvironment: pythonEnvironmentService,
    diagnosticsService,
    eventBus,
  });
  const devSettings = new DevRuntimeSettings({
    devState,
    runtimeTrace,
    runtimeManager,
    runtimeCoordinator,
    workspaceService,
    scriptDeployment,
    nativeLocalProvider,
    simulatedLocalProvider,
    localLabSupported,
  });

  return {
    config,
    get localRuntimeProvider() {
      return runtimeManager.findProvider('local');
    },
    nativeLocalProvider,
    simulatedLocalProvider,
    sshConnectionStore,
    environmentStore,
    sshRuntimeProvider,
    archiveService,
    packageLibrary,
    packageService,
    generatedPreviewService,
    livePreviewService,
    runtimeManager,
    workspaceService,
    eventBus,
    saveService,
    saveArchiveService,
    securityPolicyService,
    commandService,
    liveStateService,
    notebookKernelService,
    pythonEnvironmentService,
    scriptDeployment,
    diagnosticsService,
    runtimeTrace,
    devSettings,
    getRuntimeSession,
    getSimulatedLatencyMs,
    playerPayload,
    runtimeCoordinator,
    localLabSupported,
  };
}
