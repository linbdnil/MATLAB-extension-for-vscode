%% Breakpoint probe
sectionProbeValue = 41;
sectionProbeValue = sectionProbeValue + 1;  % Set a breakpoint here.
fprintf('SECTION_DEBUG_DONE %d\n', sectionProbeValue);

%% Prompt probe
pause(0.1);
fprintf('SECTION_PROMPT_DONE\n');

%%
dbstop if error;
error('SECTION_ERROR_DONE');

%%
dbstop if error;
clear; close all; clc;
tdl = serialport("COM9", 9600);
% pause(0)
% drawnow;
% pause(0.01);
% pause(0.1);
% tProbe = tic;
% while toc(tProbe) < 0.1
% end
