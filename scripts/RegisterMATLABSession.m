function RegisterMATLABSession
%REGISTERMATLABSESSION Publish connection metadata for an independent MATLAB session.

sessionDirectory = getenv('MATLAB_SESSION_DIRECTORY');
sessionId = getenv('MATLAB_SESSION_ID');
sessionName = getenv('MATLAB_SESSION_NAME');
launcherDirectory = getenv('MATLAB_SESSION_LAUNCHER_DIR');
languageServerDirectory = getenv('MATLAB_SESSION_LANGUAGE_SERVER_DIR');

if isempty(sessionId) || ~isfile(fullfile(sessionDirectory, 'apikey')) || ...
        isempty(getenv('MWAPIKEY')) || ~isfolder(languageServerDirectory)
    error('MATLABSession:MissingLaunchContext', ...
        'Start this session using LaunchMATLAB.ps1.');
end

rmpath(launcherDirectory);
addpath(languageServerDirectory);
if strcmp(getenv('MATLAB_SESSION_INITIALIZER'), 'official')
    % Use the official initialization in a diagnostic Desktop without transferring ownership.
    % Disarm its managed-process exit timer before publishing the independent session.
    clearExitTimer = onCleanup(@matlabls.utils.startupHelper);
    initmatlabls();
    clear clearExitTimer
    fprintf('Session diagnostics: official MATLAB initialization\n');
else
    matlabls.utils.preventSavingFolderToPath(genpath(languageServerDirectory));
    matlabls.setupShadows(languageServerDirectory);
    matlabls.internal.project.ProjectEventManager.setupListeners();
    matlabls.internal.CommunicationManager.initialize();
    matlabls.variableviewer.VariableViewerService.setupListeners();
end

port = double(matlabls.internal.CommunicationManager.getSecurePort());
validateattributes(port, {'double'}, {'scalar', 'integer', '>=', 1, '<=', 65535});
certificate = matlabls.internal.CommunicationManager.getCertificateLocation();
System.IO.File.WriteAllBytes(fullfile(sessionDirectory, 'certificate.pem'), ...
    System.IO.File.ReadAllBytes(certificate));

pid = feature('getpid');
process = System.Diagnostics.Process.GetProcessById(int32(pid));
release = ['R' version('-release')];
if isempty(sessionName)
    sessionName = ['MATLAB ' release];
end

session = struct( ...
    'schemaVersion', 1, ...
    'id', sessionId, ...
    'name', sessionName, ...
    'pid', pid, ...
    'release', release, ...
    'endpoint', sprintf('https://localhost:%d/messageservice/async', port), ...
    'desktop', ~strcmp(getenv('MATLAB_SESSION_DESKTOP'), '0'), ...
    'ownership', 'independent', ...
    'startedAt', char(process.StartTime.ToUniversalTime().ToString('o')));
process.Dispose();

temporaryFile = fullfile(sessionDirectory, 'session.json.tmp');
file = fopen(temporaryFile, 'w', 'n', 'UTF-8');
if file == -1
    error('MATLABSession:RegistryWriteFailed', 'Cannot open the session registry file.');
end
closeFile = onCleanup(@() fclose(file));
fprintf(file, '%s\n', jsonencode(session));
clear closeFile

[published, message] = movefile(temporaryFile, fullfile(sessionDirectory, 'session.json'));
if ~published
    error('MATLABSession:RegistryPublishFailed', '%s', message);
end
end
